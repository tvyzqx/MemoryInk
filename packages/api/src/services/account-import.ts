import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { nanoid } from 'nanoid';
import type { BlobStore } from '../storage/blob-store.js';
import { BlobLocks } from '../storage/blob-locks.js';
import * as blobs from './blob-service.js';
import * as documents from './document-service.js';
import { effectiveQuota, TEMPLATE_LIBRARY_FILE, TEMPLATE_LIBRARY_FORMAT, usedBytes } from './account-service.js';
import { mergeIntoLibrary } from './library-service.js';
import { sanitizeLibrary } from '@memoryink/core';
import { detectImage, InvalidImageError } from './image-inspect.js';
import { formatSize } from './ops-config.js';

// ============================================
// Account import: restore a ZIP from GET /account/export (section 19)
// ============================================
// Reads the ZIP twice: first hashing every image (for the quota and to know which originals the
// account lacks), then storing the new originals and the project documents. Nothing is taken from
// file names: originals are matched to the documents by their SHA-256 only.

export const ACCOUNT_EXPORT_FORMAT = 'memoryink-account-export';
export const ACCOUNT_EXPORT_VERSION = 1;

export type ImportErrorCode = 'invalid_zip' | 'not_an_export' | 'unsupported_version' | 'quota_exceeded';

export class ImportError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface ImportedProject {
  /** ID in the ZIP */
  id: string;
  name: string;
  /** created: new; revived: was deleted (tombstone); exists: left alone; renamed: new ID (taken by another account); invalid: skipped */
  result: 'created' | 'revived' | 'exists' | 'renamed' | 'invalid';
  /** ID on this server (differs for `renamed`) */
  newId?: string;
  /** Images of the document without an original on the server */
  missingImages?: number;
  error?: string;
}

export interface ImportReport {
  /** Name of the account in the ZIP */
  sourceUser: string | null;
  exportedAt: string | null;
  projects: ImportedProject[];
  images: {
    /** Originals stored for the account */
    imported: number;
    /** Originals the account already had */
    existing: number;
    /** Not a readable image, hash mismatch or too large */
    invalid: number;
    /** Bytes of the imported originals (quota usage added) */
    bytes: number;
  };
  /** Template library: added templates and ones skipped because the id exists (or invalid) */
  templates: { pageTemplates: number; bookTemplates: number; skipped: number };
  /** Free-text problems (shown in the CLI and the web app) */
  warnings: string[];
  /** Quota exceeded (only possible with `enforceQuota: false`, i.e. the admin CLI) */
  overQuota: boolean;
}

export interface ImportOptions {
  blobStore: BlobStore;
  locks?: BlobLocks;
  /** Default quota (null: unlimited) */
  defaultQuotaBytes: number | null;
  /** Refuse the import when the new originals do not fit (web); the CLI imports anyway */
  enforceQuota: boolean;
  /** Max. size of one original (like BLOB_MAX_BYTES) */
  maxBlobBytes: number;
  /** Max. size of a project document (like SYNC_DOC_MAX_BYTES) */
  maxDocumentBytes: number;
}

const MAX_JSON_BYTES = 1024 * 1024;
const PROJECT_JSON = /^projects\/([^/]+)\/project\.json$/;
const IMAGE_ENTRY = /^(?:projects\/[^/]+\/images|unassigned)\/[^/]+$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function openZip(file: string): Promise<{ zip: yauzl.ZipFile; entries: yauzl.Entry[] }> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(file, { lazyEntries: true, autoClose: false, strictFileNames: false });
  } catch (err) {
    throw new ImportError('invalid_zip', `Keine lesbare ZIP-Datei (${err instanceof Error ? err.message : String(err)}).`);
  }
  const entries: yauzl.Entry[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: yauzl.Entry) => {
        entries.push(entry);
        zip.readEntry();
      });
      zip.on('end', () => resolve());
      zip.on('error', reject);
      zip.readEntry();
    });
  } catch (err) {
    zip.close();
    throw new ImportError('invalid_zip', `ZIP-Datei beschädigt (${err instanceof Error ? err.message : String(err)}).`);
  }
  return { zip, entries };
}

/** Read a small entry completely (JSON files); refuses entries above `limit` bytes */
async function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, limit: number): Promise<Buffer> {
  if (entry.uncompressedSize > limit) throw new Error(`${entry.fileName} ist zu groß`);
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      stream.destroy();
      throw new Error(`${entry.fileName} ist zu groß`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Stream an entry through SHA-256 (optionally into a file); the size check guards against ZIP bombs */
async function hashEntry(
  zip: yauzl.ZipFile,
  entry: yauzl.Entry,
  limit: number,
  target?: string,
): Promise<{ sha256: string; size: number }> {
  const stream: Readable = await zip.openReadStreamPromise(entry);
  const hash = crypto.createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > limit) {
        cb(new Error('zu groß'));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  if (target) await pipeline(stream, meter, fs.createWriteStream(target));
  else {
    meter.resume();
    await pipeline(stream, meter);
  }
  return { sha256: hash.digest('hex'), size };
}

interface ZipProject {
  id: string;
  revision: number;
  document: Record<string, unknown>;
}

/** Restore the projects and originals of an account export into the account `ownerId` */
export async function importAccountZip(ownerId: string, file: string, options: ImportOptions): Promise<ImportReport> {
  const locks = options.locks ?? new BlobLocks();
  const { zip, entries } = await openZip(file);
  try {
    // --- account.json: is this an export of ours? ---
    const manifestEntry = entries.find((e) => e.fileName === 'account.json');
    if (!manifestEntry) {
      throw new ImportError('not_an_export', 'Die ZIP-Datei enthält keine account.json — ist das ein MemoryInk-Konto-Export?');
    }
    let manifest: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse((await readEntry(zip, manifestEntry, MAX_JSON_BYTES)).toString('utf8'));
      if (!isObject(parsed)) throw new Error('kein Objekt');
      manifest = parsed;
    } catch (err) {
      throw new ImportError('not_an_export', `account.json ist nicht lesbar (${err instanceof Error ? err.message : String(err)}).`);
    }
    if (manifest.format !== ACCOUNT_EXPORT_FORMAT) {
      throw new ImportError('not_an_export', 'Die ZIP-Datei ist kein MemoryInk-Konto-Export.');
    }
    if (typeof manifest.version !== 'number' || manifest.version > ACCOUNT_EXPORT_VERSION) {
      throw new ImportError(
        'unsupported_version',
        `Export-Version ${String(manifest.version)} wird nicht unterstützt (höchstens ${ACCOUNT_EXPORT_VERSION}). Bitte den Server aktualisieren.`,
      );
    }
    const report: ImportReport = {
      sourceUser: isObject(manifest.user) && typeof manifest.user.name === 'string' ? manifest.user.name : null,
      exportedAt: typeof manifest.exportedAt === 'string' ? manifest.exportedAt : null,
      projects: [],
      images: { imported: 0, existing: 0, invalid: 0, bytes: 0 },
      templates: { pageTemplates: 0, bookTemplates: 0, skipped: 0 },
      warnings: [],
      overQuota: false,
    };

    // --- Project documents ---
    const projects: ZipProject[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!PROJECT_JSON.test(entry.fileName)) continue;
      const folder = PROJECT_JSON.exec(entry.fileName)![1]!;
      let data: unknown;
      try {
        data = JSON.parse((await readEntry(zip, entry, options.maxDocumentBytes * 2)).toString('utf8'));
      } catch (err) {
        report.projects.push({ id: folder, name: folder, result: 'invalid', error: `nicht lesbar (${err instanceof Error ? err.message : String(err)})` });
        continue;
      }
      const id = isObject(data) && typeof data.id === 'string' ? data.id : '';
      const document = isObject(data) && isObject(data.document) ? data.document : null;
      const name = document && typeof document.name === 'string' ? document.name : folder;
      const errors = document ? documents.validateDocument(document, id) : ['document fehlt'];
      if (errors.length === 0 && Buffer.byteLength(JSON.stringify(document)) > options.maxDocumentBytes) {
        errors.push(`größer als ${options.maxDocumentBytes} Bytes`);
      }
      if (errors.length === 0 && seenIds.has(id)) errors.push('Projekt-ID doppelt im Export');
      if (errors.length > 0 || !document) {
        report.projects.push({ id: id || folder, name, result: 'invalid', error: errors[0] });
        continue;
      }
      seenIds.add(id);
      const revision = isObject(data) && typeof data.revision === 'number' && Number.isSafeInteger(data.revision) ? data.revision : 1;
      projects.push({ id, revision: Math.max(1, revision), document });
    }

    // --- Pass 1: hash all originals ---
    const imageEntries = entries.filter((e) => IMAGE_ENTRY.test(e.fileName) && !e.fileName.endsWith('/'));
    const bySha = new Map<string, { entry: yauzl.Entry; size: number }>();
    for (const entry of imageEntries) {
      if (entry.uncompressedSize > options.maxBlobBytes) {
        report.images.invalid++;
        report.warnings.push(`${entry.fileName}: größer als ${options.maxBlobBytes} Bytes, übersprungen`);
        continue;
      }
      try {
        const { sha256, size } = await hashEntry(zip, entry, options.maxBlobBytes);
        if (!bySha.has(sha256)) bySha.set(sha256, { entry, size });
      } catch (err) {
        report.images.invalid++;
        report.warnings.push(`${entry.fileName}: nicht lesbar (${err instanceof Error ? err.message : String(err)})`);
      }
    }

    // --- Quota: only originals the account does not have yet count ---
    const missing = blobs.findMissing(ownerId, [...bySha.keys()]);
    const neededBytes = missing.reduce((sum, sha) => sum + bySha.get(sha)!.size, 0);
    const quotaBytes = effectiveQuota(ownerId, options.defaultQuotaBytes);
    const used = usedBytes(ownerId);
    if (quotaBytes !== null && used + neededBytes > quotaBytes) {
      if (options.enforceQuota) {
        throw new ImportError(
          'quota_exceeded',
          `Der Import braucht ${neededBytes} Bytes, frei sind ${Math.max(0, quotaBytes - used)} Bytes.`,
          { neededBytes, usedBytes: used, quotaBytes },
        );
      }
      report.overQuota = true;
    }
    report.images.existing = bySha.size - missing.length;

    // --- Pass 2: store the new originals (hash verified again while writing) ---
    for (const sha256 of missing) {
      const { entry } = bySha.get(sha256)!;
      const temp = await options.blobStore.tempPath();
      try {
        const written = await hashEntry(zip, entry, options.maxBlobBytes, temp);
        if (written.sha256 !== sha256) throw new InvalidImageError('Inhalt hat sich beim zweiten Lesen geändert');
        const info = await detectImage(temp, path.extname(entry.fileName));
        await locks.with(sha256, async () => {
          await options.blobStore.put(sha256, temp);
          blobs.addBlob({ ownerId, sha256, size: written.size, mimeType: info.mimeType, width: info.width, height: info.height });
        });
        report.images.imported++;
        report.images.bytes += written.size;
      } catch (err) {
        await fsp.rm(temp, { force: true });
        // Disk full or store broken: stop; anything else concerns only this entry
        if (!(err instanceof Error) || ['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        report.images.invalid++;
        report.warnings.push(`${entry.fileName}: ${err.message}`);
      }
    }

    // --- Documents (after the originals, so that devices find them right away) ---
    for (const p of projects) {
      const name = String(p.document.name);
      let id = p.id;
      let result = documents.importDocument(ownerId, id, p.document, p.revision);
      let renamed = false;
      if (result.kind === 'id_taken') {
        // The ID belongs to another account on this server: import under a new one
        id = nanoid();
        result = documents.importDocument(ownerId, id, { ...p.document, id }, 1);
        renamed = true;
      }
      if (result.kind === 'exists') {
        report.projects.push({ id: p.id, name, result: 'exists' });
        continue;
      }
      const hashes = documents.documentBlobHashes(p.document);
      const missingImages = blobs.findMissing(ownerId, hashes).length;
      report.projects.push({
        id: p.id,
        name,
        result: renamed ? 'renamed' : result.kind === 'revived' ? 'revived' : 'created',
        ...(renamed ? { newId: id } : {}),
        ...(missingImages > 0 ? { missingImages } : {}),
      });
    }

    // --- Template library: add what the account does not have (existing templates stay) ---
    const libraryEntry = entries.find((e) => e.fileName === TEMPLATE_LIBRARY_FILE);
    if (libraryEntry) {
      try {
        const data: unknown = JSON.parse((await readEntry(zip, libraryEntry, options.maxDocumentBytes * 2)).toString('utf8'));
        if (!isObject(data) || data.format !== TEMPLATE_LIBRARY_FORMAT) throw new Error('unbekanntes Format');
        const { library, dropped } = sanitizeLibrary(data);
        const added = mergeIntoLibrary(ownerId, library);
        report.templates = { pageTemplates: added.pages, bookTemplates: added.books, skipped: added.skipped + dropped };
      } catch (err) {
        report.warnings.push(`${TEMPLATE_LIBRARY_FILE}: nicht lesbar (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    return report;
  } finally {
    zip.close();
  }
}

/** Short German summary of an import report (CLI and log) */
export function describeImportReport(report: ImportReport): string {
  const count = (r: ImportedProject['result']) => report.projects.filter((p) => p.result === r).length;
  const lines = [
    `Projekte: ${count('created') + count('revived') + count('renamed')} importiert` +
      (count('revived') ? ` (davon ${count('revived')} wiederhergestellt)` : '') +
      (count('renamed') ? ` (davon ${count('renamed')} mit neuer ID)` : '') +
      `, ${count('exists')} schon vorhanden, ${count('invalid')} fehlerhaft`,
    `Originale: ${report.images.imported} importiert (${formatSize(report.images.bytes)}), ${report.images.existing} schon vorhanden, ${report.images.invalid} fehlerhaft`,
  ];
  const t = report.templates;
  if (t.pageTemplates + t.bookTemplates + t.skipped > 0) {
    lines.push(
      `Vorlagen: ${t.pageTemplates} Seitenvorlage(n) und ${t.bookTemplates} Buch-Template(s) importiert, ${t.skipped} schon vorhanden oder fehlerhaft`,
    );
  }
  const missing = report.projects.reduce((sum, p) => sum + (p.missingImages ?? 0), 0);
  if (missing > 0) lines.push(`Ohne Original: ${missing} Bild(er) — Geräte, die sie haben, laden sie beim nächsten Abgleich hoch.`);
  for (const p of report.projects) {
    if (p.result === 'renamed') lines.push(`  „${p.name}“: ID ${p.id} gehört einem anderen Konto, neue ID ${p.newId}`);
    if (p.result === 'invalid') lines.push(`  „${p.name}“ übersprungen: ${p.error}`);
  }
  for (const w of report.warnings.slice(0, 20)) lines.push(`  ${w}`);
  if (report.warnings.length > 20) lines.push(`  … ${report.warnings.length - 20} weitere Hinweise`);
  if (report.overQuota) lines.push('Achtung: Das Kontingent des Kontos ist jetzt überschritten.');
  return lines.join('\n');
}
