import * as path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import yazl from 'yazl';
import { db } from '../db/schema.js';
import type { BlobStore } from '../storage/blob-store.js';
import type { BlobLocks } from '../storage/blob-locks.js';
import { deleteProject } from './project-service.js';
import { clearLibrary, dropLibrary, getLibrary, libraryCounts } from './library-service.js';
import { removeUnownedFiles, type RemovedFiles } from './gc.js';
import { destroyUserSessions } from '../plugins/session.js';
import { deleteImmichConnection } from './immich-connection.js';

// ============================================
// Accounts (stage 6): storage, quota, export, deletion
// ============================================

export interface StorageInfo {
  usedBytes: number;
  /** null: unlimited */
  quotaBytes: number | null;
  blobs: number;
  /** Live synced projects (no tombstones) */
  projects: number;
  /** Own page templates and book templates in the library */
  pageTemplates: number;
  bookTemplates: number;
}

export function usedBytes(ownerId: string): number {
  return (db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM blobs WHERE owner_id = ?').get(ownerId) as { n: number }).n;
}

/** The raw quota setting of a user: null = default, -1 = unlimited, else bytes */
export function quotaSetting(userId: string): number | null {
  const row = db.prepare('SELECT quota_bytes FROM users WHERE id = ?').get(userId) as { quota_bytes: number | null } | undefined;
  return row?.quota_bytes ?? null;
}

/** Effective quota in bytes (null: unlimited) */
export function effectiveQuota(userId: string, defaultQuota: number | null): number | null {
  const setting = quotaSetting(userId);
  if (setting === null) return defaultQuota;
  return setting < 0 ? null : setting;
}

/** Set the quota of a user: bytes, 'default' or 'unlimited'. Returns false for an unknown user. */
export function setQuota(userId: string, value: number | 'default' | 'unlimited'): boolean {
  const stored = value === 'default' ? null : value === 'unlimited' ? -1 : value;
  return db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(stored, userId).changes > 0;
}

export function storageInfo(userId: string, defaultQuota: number | null): StorageInfo {
  const blobs = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM blobs WHERE owner_id = ?')
    .get(userId) as { n: number; bytes: number };
  const projects = db
    .prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ? AND revision > 0 AND deleted_at IS NULL')
    .get(userId) as { n: number };
  return {
    usedBytes: blobs.bytes,
    quotaBytes: effectiveQuota(userId, defaultQuota),
    blobs: blobs.n,
    projects: projects.n,
    ...libraryCounts(userId),
  };
}

/** Latest project change or upload of the user (ISO), null if none */
export function lastActivity(userId: string): string | null {
  const row = db
    .prepare(
      `SELECT MAX(t) AS t FROM (
         SELECT MAX(updated_at) AS t FROM projects WHERE owner_id = ?
         UNION ALL SELECT MAX(created_at) FROM blobs WHERE owner_id = ?)`,
    )
    .get(userId, userId) as { t: string | null };
  return row.t;
}

/** Time of the last „Cloud-Daten löschen“ (ISO), null if never */
export function dataResetAt(userId: string): string | null {
  const row = db.prepare('SELECT data_reset_at FROM users WHERE id = ?').get(userId) as { data_reset_at: string | null } | undefined;
  return row?.data_reset_at ?? null;
}

export interface QuotaCheck {
  ok: boolean;
  usedBytes: number;
  quotaBytes: number | null;
}

/** Whether `additional` bytes still fit into the user's quota */
export function checkQuota(userId: string, additional: number, defaultQuota: number | null): QuotaCheck {
  const quotaBytes = effectiveQuota(userId, defaultQuota);
  const used = usedBytes(userId);
  return { ok: quotaBytes === null || used + additional <= quotaBytes, usedBytes: used, quotaBytes };
}

// ------------------------------------------
// Deletion
// ------------------------------------------

export interface DeletedData extends RemovedFiles {
  projects: number;
  blobs: number;
  /** Bytes of the removed blob rows (quota usage before) */
  bytes: number;
}

interface FileDeps {
  blobStore: BlobStore;
  previewDir: string;
  locks?: BlobLocks;
}

/**
 * Remove all server data of a user: projects (documents, tombstones, stored exports) and blob rows; then the files no other user has. `markReset` records the time,
 * so other devices detach their copies instead of uploading them again.
 */
export async function deleteAccountData(userId: string, deps: FileDeps, markReset = true): Promise<DeletedData> {
  const projectIds = (db.prepare('SELECT id FROM projects WHERE owner_id = ?').all(userId) as Array<{ id: string }>).map((r) => r.id);
  const { hashes, bytes } = db
    .transaction(() => {
      const rows = db.prepare('SELECT sha256, size FROM blobs WHERE owner_id = ?').all(userId) as Array<{ sha256: string; size: number }>;
      db.prepare('DELETE FROM blobs WHERE owner_id = ?').run(userId);
      if (markReset) db.prepare('UPDATE users SET data_reset_at = ? WHERE id = ?').run(new Date().toISOString(), userId);
      return { hashes: rows.map((r) => r.sha256), bytes: rows.reduce((sum, r) => sum + r.size, 0) };
    })
    .immediate();
  for (const id of projectIds) deleteProject(id);
  // The stored immich key goes with the cloud data (it is a secret of the account)
  deleteImmichConnection(userId);
  if (markReset) clearLibrary(userId);
  else dropLibrary(userId);
  const removed = await removeUnownedFiles(hashes, deps);
  return { ...removed, projects: projectIds.length, blobs: hashes.length, bytes };
}

/** Delete the user with all data and sessions */
export async function deleteUserCompletely(userId: string, deps: FileDeps): Promise<DeletedData> {
  const result = await deleteAccountData(userId, deps, false);
  destroyUserSessions(userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  return result;
}

// ------------------------------------------
// Export (ZIP)
// ------------------------------------------

const EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/tiff': '.tif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

/** A file or folder name that is safe in every ZIP tool and file system */
export function safeName(name: string, fallback: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100);
  return cleaned || fallback;
}

/** Make `name` unique in `used` by appending -2, -3 … before the extension */
function unique(name: string, used: Set<string>): string {
  const key = (n: string) => n.toLowerCase();
  if (!used.has(key(name))) {
    used.add(key(name));
    return name;
  }
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!used.has(key(candidate))) {
      used.add(key(candidate));
      return candidate;
    }
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * All data of a user as a ZIP stream: account.json, projects/<name>-<id>/project.json and
 * images/<filename> (originals), unassigned/<sha256>.<ext> for blobs without a project and
 * templates.json (template library, if not empty).
 * Originals are stored uncompressed (already compressed formats), ZIP64 for large exports.
 */
/** File and format marker of the template library in an account export */
export const TEMPLATE_LIBRARY_FILE = 'templates.json';
export const TEMPLATE_LIBRARY_FORMAT = 'memoryink-template-library';

export function accountZip(userId: string, blobStore: BlobStore, defaultQuota: number | null): Readable {
  const user = db.prepare('SELECT name, created_at FROM users WHERE id = ?').get(userId) as { name: string; created_at: string };
  const zip = new yazl.ZipFile();
  const out = new PassThrough();
  zip.outputStream.on('error', (err) => out.destroy(err));
  zip.outputStream.pipe(out);

  const blobRows = db.prepare('SELECT sha256, size, mime_type FROM blobs WHERE owner_id = ?').all(userId) as Array<{
    sha256: string;
    size: number;
    mime_type: string;
  }>;
  const blobBySha = new Map(blobRows.map((b) => [b.sha256, b]));
  const assigned = new Set<string>();

  const addBlob = (sha256: string, name: string) => {
    const blob = blobBySha.get(sha256)!;
    zip.addReadStreamLazy(name, { compress: false, size: blob.size }, (cb) => {
      blobStore
        .open(sha256)
        .then((file) => {
          if (!file) cb(new Error(`Bild ${sha256} fehlt im Speicher`), null as never);
          else cb(null, file.stream as Readable);
        })
        .catch((err: Error) => cb(err, null as never));
    });
  };

  const projects = db
    .prepare(
      `SELECT p.id, p.name, d.revision, d.document, d.updated_at FROM projects p
       JOIN project_documents d ON d.project_id = p.id
       WHERE p.owner_id = ? AND p.deleted_at IS NULL ORDER BY p.updated_at DESC`,
    )
    .all(userId) as Array<{ id: string; name: string; revision: number; document: string; updated_at: string }>;

  const folders = new Set<string>();
  const summary: Array<{ id: string; name: string; folder: string; images: number; missingImages: number }> = [];
  for (const p of projects) {
    const folder = unique(`${safeName(p.name, 'Projekt')}-${p.id}`, folders);
    const document = JSON.parse(p.document) as Record<string, unknown>;
    zip.addBuffer(
      Buffer.from(JSON.stringify({ id: p.id, revision: p.revision, updatedAt: p.updated_at, document }, null, 2)),
      `projects/${folder}/project.json`,
    );
    const names = new Set<string>();
    let images = 0;
    let missingImages = 0;
    const seen = new Set<string>();
    for (const img of Array.isArray(document.images) ? document.images : []) {
      const meta = isObject(img) && isObject(img.metadata) ? img.metadata : {};
      const sha256 = typeof meta.sha256 === 'string' ? meta.sha256 : null;
      if (!sha256 || seen.has(sha256)) continue;
      seen.add(sha256);
      if (!blobBySha.has(sha256)) {
        missingImages++;
        continue;
      }
      const blob = blobBySha.get(sha256)!;
      const ext = EXT[blob.mime_type] ?? '';
      const base = typeof meta.filename === 'string' ? safeName(meta.filename, sha256.slice(0, 12)) : sha256.slice(0, 12);
      const filename = unique(path.extname(base) ? base : `${base}${ext}`, names);
      addBlob(sha256, `projects/${folder}/images/${filename}`);
      assigned.add(sha256);
      images++;
    }
    summary.push({ id: p.id, name: p.name, folder, images, missingImages });
  }

  const unassigned = blobRows.filter((b) => !assigned.has(b.sha256));
  for (const b of unassigned) addBlob(b.sha256, `unassigned/${b.sha256}${EXT[b.mime_type] ?? ''}`);

  // Template library (own page templates and book templates); restored by the import
  const { library } = getLibrary(userId);
  if (library.pageTemplates.length + library.bookTemplates.length > 0) {
    zip.addBuffer(
      Buffer.from(JSON.stringify({ format: TEMPLATE_LIBRARY_FORMAT, version: 1, ...library }, null, 2)),
      TEMPLATE_LIBRARY_FILE,
    );
  }

  const storage = storageInfo(userId, defaultQuota);
  zip.addBuffer(
    Buffer.from(
      JSON.stringify(
        {
          format: 'memoryink-account-export',
          version: 1,
          exportedAt: new Date().toISOString(),
          user: { name: user.name, createdAt: user.created_at },
          storage,
          projects: summary,
          unassignedImages: unassigned.length,
        },
        null,
        2,
      ),
    ),
    'account.json',
  );
  zip.end();
  return out;
}
