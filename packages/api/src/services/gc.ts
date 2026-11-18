import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { db, getMeta, setMeta } from '../db/schema.js';
import { SHA256_HEX, type BlobStore } from '../storage/blob-store.js';
import type { BlobLocks } from '../storage/blob-locks.js';
import * as blobs from './blob-service.js';
import { formatSize } from './ops-config.js';
import { pruneConflicts } from './document-service.js';

// ============================================
// Cleanup job (stage 6, section 18)
// ============================================
// Tombstones after their TTL, blob rows no project of the owner references (after a grace
// period), files no owner has any more, the preview cache (orphans + size limit) and expired
// sessions. Runs in the API process and via `memoryink gc`.

export interface GcOptions {
  blobStore: BlobStore;
  /** Cache directory of previews and converted HEIC files */
  previewDir: string;
  blobGraceMs: number;
  tombstoneTtlMs: number;
  /** 0: no limit */
  previewCacheMaxBytes: number;
  /** Only count, delete nothing */
  dryRun?: boolean;
  /** Shared with the upload route in the API process */
  locks?: BlobLocks;
  now?: () => number;
  log?: (message: string) => void;
}

export interface GcReport {
  startedAt: string;
  durationMs: number;
  dryRun: boolean;
  /** Tombstones removed for good */
  tombstones: number;
  /** Unreferenced blob rows (owner, hash) removed */
  blobRows: number;
  /** Original files removed */
  blobFiles: number;
  blobBytes: number;
  /** Preview cache files removed (orphans + size limit) */
  previewFiles: number;
  previewBytes: number;
  /** Rows whose file was missing (removed; clients upload again) */
  danglingRows: number;
  /** Files in the store without any row, and stale temp files */
  orphanFiles: number;
  sessions: number;
  /** Notices about overwritten units older than 30 days (may be missing in older reports) */
  conflicts?: number;
}

const GC_META_KEY = 'gc_last_report';
const TEMP_MAX_AGE_MS = 24 * 3600_000;

export function lastGcReport(): GcReport | null {
  const raw = getMeta(GC_META_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GcReport;
  } catch {
    return null;
  }
}

/** Hashes referenced by the owner's live (not deleted) project documents */
export function referencedHashes(ownerId: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT json_extract(i.value, '$.metadata.sha256') AS sha256
       FROM projects p
       JOIN project_documents d ON d.project_id = p.id
       JOIN json_each(d.document, '$.images') i
       WHERE p.owner_id = ? AND p.deleted_at IS NULL`,
    )
    .all(ownerId) as Array<{ sha256: unknown }>;
  const set = new Set<string>();
  for (const r of rows) if (typeof r.sha256 === 'string') set.add(r.sha256);
  return set;
}

/** Owner rows that no live project references and that are older than `cutoff` (ISO) */
function unreferencedRows(cutoff: string): Array<{ owner_id: string; sha256: string; size: number }> {
  const owners = db.prepare('SELECT DISTINCT owner_id FROM blobs').all() as Array<{ owner_id: string }>;
  const result: Array<{ owner_id: string; sha256: string; size: number }> = [];
  const stmt = db.prepare('SELECT owner_id, sha256, size FROM blobs WHERE owner_id = ? AND created_at < ?');
  for (const { owner_id } of owners) {
    const referenced = referencedHashes(owner_id);
    for (const row of stmt.all(owner_id, cutoff) as Array<{ owner_id: string; sha256: string; size: number }>) {
      if (!referenced.has(row.sha256)) result.push(row);
    }
  }
  return result;
}

/** Files of one hash in the preview cache (`<dir>/<ab>/<sha256>…`) */
async function derivativeFiles(previewDir: string, sha256: string): Promise<string[]> {
  const dir = path.join(previewDir, sha256.slice(0, 2));
  try {
    return (await fsp.readdir(dir)).filter((name) => name.startsWith(sha256)).map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fsp.stat(file)).size;
  } catch {
    return 0;
  }
}

export interface RemovedFiles {
  blobFiles: number;
  blobBytes: number;
  previewFiles: number;
  previewBytes: number;
}

/**
 * Delete the original and the cached derivatives of every hash that no owner has any more
 * (checked again under the per-hash lock).
 */
export async function removeUnownedFiles(
  hashes: Iterable<string>,
  deps: { blobStore: BlobStore; previewDir: string; locks?: BlobLocks; dryRun?: boolean },
): Promise<RemovedFiles> {
  const removed: RemovedFiles = { blobFiles: 0, blobBytes: 0, previewFiles: 0, previewBytes: 0 };
  for (const sha256 of new Set(hashes)) {
    const work = async () => {
      if (!deps.dryRun && blobs.isReferenced(sha256)) return;
      const original = await deps.blobStore.localPath(sha256);
      if (original) {
        removed.blobFiles++;
        removed.blobBytes += await fileSize(original);
        if (!deps.dryRun) await deps.blobStore.remove(sha256);
      }
      for (const file of await derivativeFiles(deps.previewDir, sha256)) {
        removed.previewFiles++;
        removed.previewBytes += await fileSize(file);
        if (!deps.dryRun) await fsp.rm(file, { force: true });
      }
    };
    if (deps.locks) await deps.locks.with(sha256, work);
    else await work();
  }
  return removed;
}

/** All files below `dir` (recursive) with size and mtime */
async function walk(dir: string, skip?: (name: string) => boolean): Promise<Array<{ file: string; size: number; mtimeMs: number }>> {
  const out: Array<{ file: string; size: number; mtimeMs: number }> = [];
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (skip?.(e.name)) continue;
      out.push(...(await walk(full, skip)));
    } else if (e.isFile()) {
      try {
        const st = await fsp.stat(full);
        out.push({ file: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // removed meanwhile
      }
    }
  }
  return out;
}

/** Hash of a cache file name (`<sha256>-w1024.webp`, `<sha256>.full.jpg`, temp files) */
function cacheFileHash(file: string): string | null {
  const name = path.basename(file).slice(0, 64);
  return SHA256_HEX.test(name) ? name : null;
}

/** Total size and number of files in the preview cache */
export async function previewCacheSize(previewDir: string): Promise<{ bytes: number; files: number }> {
  const files = await walk(previewDir);
  return { bytes: files.reduce((sum, f) => sum + f.size, 0), files: files.length };
}

export async function runGc(options: GcOptions): Promise<GcReport> {
  const now = options.now?.() ?? Date.now();
  const dryRun = options.dryRun === true;
  const log = options.log ?? (() => {});
  const report: GcReport = {
    startedAt: new Date(now).toISOString(),
    durationMs: 0,
    dryRun,
    tombstones: 0,
    blobRows: 0,
    blobFiles: 0,
    blobBytes: 0,
    previewFiles: 0,
    previewBytes: 0,
    danglingRows: 0,
    orphanFiles: 0,
    sessions: 0,
    conflicts: 0,
  };
  const started = Date.now();

  // 1. Tombstones after their TTL (pages/images/documents follow via ON DELETE CASCADE)
  const tombstoneCutoff = new Date(now - options.tombstoneTtlMs).toISOString();
  const expired = db
    .prepare('SELECT id FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < ?')
    .all(tombstoneCutoff) as Array<{ id: string }>;
  report.tombstones = expired.length;
  if (!dryRun && expired.length > 0) {
    const del = db.prepare('DELETE FROM projects WHERE id = ? AND deleted_at IS NOT NULL');
    db.transaction(() => expired.forEach((p) => del.run(p.id)))();
  }

  // 2. Unreferenced blob rows (references are re-read inside one IMMEDIATE transaction)
  const blobCutoff = new Date(now - options.blobGraceMs).toISOString();
  const candidates: string[] = [];
  if (dryRun) {
    const rows = unreferencedRows(blobCutoff);
    report.blobRows = rows.length;
    // A file goes only if every owner's row for its hash goes
    const going = new Map<string, number>();
    for (const r of rows) going.set(r.sha256, (going.get(r.sha256) ?? 0) + 1);
    for (const [sha256, n] of going) if (n >= ownerCount(sha256)) candidates.push(sha256);
  } else {
    const del = db.prepare('DELETE FROM blobs WHERE owner_id = ? AND sha256 = ?');
    const rows = db
      .transaction(() => {
        const found = unreferencedRows(blobCutoff);
        for (const r of found) del.run(r.owner_id, r.sha256);
        return found;
      })
      .immediate();
    report.blobRows = rows.length;
    candidates.push(...rows.map((r) => r.sha256));
  }

  // 3. Files of hashes no owner has any more
  const removed = await removeUnownedFiles(candidates, { ...options, dryRun });
  report.blobFiles += removed.blobFiles;
  report.blobBytes += removed.blobBytes;
  report.previewFiles += removed.previewFiles;
  report.previewBytes += removed.previewBytes;

  // 4. Integrity: rows without file, files without row, stale temp files
  const allHashes = (db.prepare('SELECT DISTINCT sha256 FROM blobs').all() as Array<{ sha256: string }>).map((r) => r.sha256);
  const dangling: string[] = [];
  for (const sha256 of allHashes) {
    if (!(await options.blobStore.has(sha256))) dangling.push(sha256);
  }
  if (dangling.length > 0) {
    log(`Aufräumen: ${dangling.length} Bild(er) in der Datenbank ohne Datei – Einträge werden entfernt.`);
    const count = db.prepare('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?');
    for (const sha256 of dangling) report.danglingRows += (count.get(sha256) as { n: number }).n;
    if (!dryRun) {
      const del = db.prepare('DELETE FROM blobs WHERE sha256 = ?');
      // Re-check under the lock: an upload may have stored the file meanwhile
      for (const sha256 of dangling) {
        const work = async () => {
          if (!(await options.blobStore.has(sha256))) del.run(sha256);
        };
        if (options.locks) await options.locks.with(sha256, work);
        else await work();
      }
    }
  }

  const root = (options.blobStore as { root?: string }).root;
  if (root) {
    const known = new Set(allHashes);
    for (const f of await walk(root, (name) => name === 'tmp')) {
      const name = path.basename(f.file);
      if (!SHA256_HEX.test(name) || known.has(name) || f.mtimeMs > now - options.blobGraceMs) continue;
      const work = async () => {
        if (!dryRun && blobs.isReferenced(name)) return;
        report.orphanFiles++;
        if (!dryRun) await fsp.rm(f.file, { force: true });
      };
      if (options.locks) await options.locks.with(name, work);
      else await work();
    }
    for (const f of await walk(path.join(root, 'tmp'))) {
      if (f.mtimeMs > now - TEMP_MAX_AGE_MS) continue;
      report.orphanFiles++;
      if (!dryRun) await fsp.rm(f.file, { force: true });
    }
  }

  // 5. Preview cache: orphans, then the least recently used above the limit
  const owned = new Set((db.prepare('SELECT DISTINCT sha256 FROM blobs').all() as Array<{ sha256: string }>).map((r) => r.sha256));
  const candidateSet = new Set(candidates);
  const cache = await walk(options.previewDir);
  const kept: typeof cache = [];
  for (const f of cache) {
    const sha256 = cacheFileHash(f.file);
    const staleTemp = f.file.includes('.part') && f.mtimeMs < now - TEMP_MAX_AGE_MS;
    if (sha256 && candidateSet.has(sha256)) continue; // handled in step 3
    if ((sha256 && !owned.has(sha256)) || staleTemp) {
      report.previewFiles++;
      report.previewBytes += f.size;
      if (!dryRun) await fsp.rm(f.file, { force: true });
    } else {
      kept.push(f);
    }
  }
  if (options.previewCacheMaxBytes > 0) {
    let total = kept.reduce((sum, f) => sum + f.size, 0);
    kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const f of kept) {
      if (total <= options.previewCacheMaxBytes) break;
      if (f.file.includes('.part')) continue;
      total -= f.size;
      report.previewFiles++;
      report.previewBytes += f.size;
      if (!dryRun) await fsp.rm(f.file, { force: true });
    }
  }

  // 6. Expired sessions
  if (dryRun) {
    report.sessions = (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at <= ?').get(now) as { n: number }).n;
  } else {
    report.sessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
  }

  // 7. Notices about overwritten units after 30 days
  report.conflicts = pruneConflicts(now, dryRun);

  report.durationMs = Date.now() - started;
  if (!dryRun) setMeta(GC_META_KEY, JSON.stringify(report));
  return report;
}

function ownerCount(sha256: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?').get(sha256) as { n: number }).n;
}

export function describeGcReport(r: GcReport): string {
  return [
    `${r.dryRun ? 'Probelauf – würde entfernen' : 'Entfernt'}:`,
    `  Gelöschte Projekte (Tombstones): ${r.tombstones}`,
    `  Bild-Zuordnungen ohne Projekt:   ${r.blobRows}`,
    `  Originale:                       ${r.blobFiles} (${formatSize(r.blobBytes)})`,
    `  Vorschauen/Umwandlungen:         ${r.previewFiles} (${formatSize(r.previewBytes)})`,
    `  Einträge ohne Datei:             ${r.danglingRows}`,
    `  Verwaiste/temporäre Dateien:     ${r.orphanFiles}`,
    `  Abgelaufene Sitzungen:           ${r.sessions}`,
    `  Alte Überschrieben-Hinweise:     ${r.conflicts ?? 0}`,
  ].join('\n');
}
