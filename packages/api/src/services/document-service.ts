import { isMasterPage, isPageColor, MAX_MASTERS } from '@memoryink/core';
import { db } from '../db/schema.js';
import { isValidTemplateId } from './project-service.js';
import { parsePageContent } from './page-content.js';
import { validatePageTemplate } from './templates.js';
import { SHA256_HEX } from '../storage/blob-store.js';
import * as blobs from './blob-service.js';

// ============================================
// Project documents (cloud sync stage 3)
// ============================================
// The whole BookProject JSON is stored per project with a revision (optimistic concurrency).
// Ownership is checked here (not in the auth hook): foreign projects look like unknown ones.

/** Client-generated IDs (project, pages, images) */
export const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_PAGES = 2000;
export const MAX_IMAGES = 10000;
/** Preflight issues a project may ignore (`ignoredIssues`) */
const MAX_IGNORED_ISSUES = 2000;

/** Own page templates a project may carry (`templates`) */
export const MAX_TEMPLATES = 500;
const MAX_NAME = 200;

export interface RemoteProjectInfo {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  deleted: boolean;
}

export interface StoredDocument {
  id: string;
  revision: number;
  document: Record<string, unknown>;
  updatedAt: string;
}

interface ProjectStateRow {
  id: string;
  owner_id: string | null;
  name: string;
  revision: number;
  deleted_at: string | null;
  updated_at: string;
}

function projectState(id: string): ProjectStateRow | undefined {
  return db
    .prepare('SELECT id, owner_id, name, revision, deleted_at, updated_at FROM projects WHERE id = ?')
    .get(id) as ProjectStateRow | undefined;
}

// ============================================
// Validation
// ============================================

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkPage(page: unknown, where: string, errors: string[], pageIds: Set<string>): void {
  if (!isObject(page)) {
    errors.push(`${where}: kein Objekt`);
    return;
  }
  if (typeof page.id !== 'string' || !CLIENT_ID.test(page.id)) errors.push(`${where}.id ungültig`);
  else if (pageIds.has(page.id)) errors.push(`${where}.id doppelt (${page.id})`);
  else pageIds.add(page.id);
  if (!isValidTemplateId(page.templateId)) errors.push(`${where}.templateId ungültig`);
  if (!parsePageContent(page.content)) errors.push(`${where}.content ungültig`);
  if (page.background !== undefined && !isPageColor(page.background)) errors.push(`${where}.background ungültig`);
  if (page.masterId !== undefined && page.masterId !== null && (typeof page.masterId !== 'string' || !CLIENT_ID.test(page.masterId))) {
    errors.push(`${where}.masterId ungültig`);
  }
  if (page.chapterId !== undefined && (typeof page.chapterId !== 'string' || !CLIENT_ID.test(page.chapterId))) {
    errors.push(`${where}.chapterId ungültig`);
  }
}

/**
 * Structural check of a BookProject document sent by a client.
 * Returns the list of problems (empty: valid). Unknown extra fields are kept as they are.
 */
export function validateDocument(doc: unknown, projectId: string): string[] {
  const errors: string[] = [];
  if (!isObject(doc)) return ['document: kein Objekt'];

  if (doc.id !== projectId) errors.push('document.id muss der Projekt-ID in der URL entsprechen');
  if (typeof doc.name !== 'string' || doc.name.trim() === '' || doc.name.length > MAX_NAME) {
    errors.push(`name: 1–${MAX_NAME} Zeichen`);
  }
  if (!isValidTemplateId(doc.bookTemplateId)) errors.push('bookTemplateId ungültig');
  const size = doc.size;
  if (
    !isObject(size) ||
    typeof size.width !== 'number' ||
    typeof size.height !== 'number' ||
    !(size.width > 0) ||
    !(size.height > 0) ||
    !['mm', 'in', 'px'].includes(size.unit as string)
  ) {
    errors.push('size ungültig');
  }
  if (typeof doc.bleed !== 'number' || !(doc.bleed >= 0)) errors.push('bleed ungültig');
  if (!Array.isArray(doc.fonts) || !doc.fonts.every((f) => typeof f === 'string')) errors.push('fonts ungültig');

  if (doc.coverSpread !== undefined && typeof doc.coverSpread !== 'boolean') errors.push('coverSpread ungültig');
  if (doc.bindingBleed !== undefined && doc.bindingBleed !== false) errors.push('bindingBleed ungültig');
  if (
    doc.pageSides !== undefined &&
    (!isObject(doc.pageSides) ||
      !Number.isInteger(doc.pageSides.page) ||
      !((doc.pageSides.page as number) >= 1) ||
      !['left', 'right'].includes(doc.pageSides.side as string))
  ) {
    errors.push('pageSides ungültig');
  }
  if (doc.masters !== undefined) {
    if (!Array.isArray(doc.masters) || doc.masters.length > MAX_MASTERS) errors.push(`masters: Liste mit höchstens ${MAX_MASTERS} Masterseiten`);
    else doc.masters.forEach((m, i) => !isMasterPage(m) && errors.push(`masters[${i}] ungültig`));
  }
  if (
    doc.ignoredIssues !== undefined &&
    (!Array.isArray(doc.ignoredIssues) ||
      doc.ignoredIssues.length > MAX_IGNORED_ISSUES ||
      !doc.ignoredIssues.every((k) => typeof k === 'string' && k.length <= 300))
  ) {
    errors.push(`ignoredIssues: Liste mit höchstens ${MAX_IGNORED_ISSUES} Einträgen`);
  }

  const pageIds = new Set<string>();
  checkPage(doc.cover, 'cover', errors, pageIds);
  if (doc.backCover !== undefined) checkPage(doc.backCover, 'backCover', errors, pageIds);
  if (!Array.isArray(doc.pages) || doc.pages.length > MAX_PAGES) {
    errors.push(`pages: Liste mit höchstens ${MAX_PAGES} Seiten`);
  } else {
    doc.pages.forEach((p, i) => checkPage(p, `pages[${i}]`, errors, pageIds));
  }

  if (!Array.isArray(doc.images) || doc.images.length > MAX_IMAGES) {
    errors.push(`images: Liste mit höchstens ${MAX_IMAGES} Bildern`);
  } else {
    const imageIds = new Set<string>();
    doc.images.forEach((img, i) => {
      if (!isObject(img) || !isObject(img.metadata)) {
        errors.push(`images[${i}] ungültig`);
        return;
      }
      if (typeof img.id !== 'string' || !CLIENT_ID.test(img.id)) errors.push(`images[${i}].id ungültig`);
      else if (imageIds.has(img.id)) errors.push(`images[${i}].id doppelt (${img.id})`);
      else imageIds.add(img.id);
      const sha = img.metadata.sha256;
      if (sha !== undefined && (typeof sha !== 'string' || !SHA256_HEX.test(sha))) {
        errors.push(`images[${i}].metadata.sha256 ungültig`);
      }
    });
  }
  if (doc.templates !== undefined) {
    if (!Array.isArray(doc.templates) || doc.templates.length > MAX_TEMPLATES) {
      errors.push(`templates: Liste mit höchstens ${MAX_TEMPLATES} Vorlagen`);
    } else {
      doc.templates.forEach((t, i) => {
        if (!validatePageTemplate(t)) errors.push(`templates[${i}] ungültig`);
      });
    }
  }
  return errors.slice(0, 50);
}

/** Hashes of all images in the document */
export function documentBlobHashes(doc: Record<string, unknown>): string[] {
  const images = Array.isArray(doc.images) ? doc.images : [];
  const hashes: string[] = [];
  for (const img of images) {
    const sha = isObject(img) && isObject(img.metadata) ? img.metadata.sha256 : undefined;
    if (typeof sha === 'string') hashes.push(sha);
  }
  return hashes;
}

// ============================================
// Read
// ============================================

/** Synced projects of the owner changed after `since` (ISO), including tombstones */
export function listDocuments(ownerId: string, since?: string): RemoteProjectInfo[] {
  const rows = db
    .prepare(
      `SELECT id, name, revision, updated_at, deleted_at FROM projects
       WHERE owner_id = ? AND revision > 0 ${since ? 'AND updated_at > ?' : ''}
       ORDER BY updated_at DESC`,
    )
    .all(...(since ? [ownerId, since] : [ownerId])) as Array<{
    id: string;
    name: string;
    revision: number;
    updated_at: string;
    deleted_at: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    revision: r.revision,
    updatedAt: r.updated_at,
    deleted: r.deleted_at !== null,
  }));
}

export type GetResult =
  | { kind: 'ok'; doc: StoredDocument }
  | { kind: 'deleted'; revision: number }
  | { kind: 'not_found' };

export function getDocument(ownerId: string, id: string): GetResult {
  const state = projectState(id);
  if (!state || state.owner_id !== ownerId || state.revision === 0) return { kind: 'not_found' };
  if (state.deleted_at) return { kind: 'deleted', revision: state.revision };
  const row = db
    .prepare('SELECT revision, document, updated_at FROM project_documents WHERE project_id = ?')
    .get(id) as { revision: number; document: string; updated_at: string } | undefined;
  if (!row) return { kind: 'not_found' };
  return {
    kind: 'ok',
    doc: { id, revision: row.revision, document: JSON.parse(row.document), updatedAt: row.updated_at },
  };
}

/** The stored document of a synced project, regardless of the owner (for GET /projects/:id) */
export function getDocumentJson(id: string): Record<string, unknown> | null {
  const row = db
    .prepare(
      `SELECT d.document FROM project_documents d JOIN projects p ON p.id = d.project_id
       WHERE d.project_id = ? AND p.deleted_at IS NULL`,
    )
    .get(id) as { document: string } | undefined;
  return row ? JSON.parse(row.document) : null;
}

// ============================================
// Write
// ============================================

export type PutResult =
  | { kind: 'created' | 'updated'; revision: number; updatedAt: string }
  | { kind: 'conflict'; current: StoredDocument | null; revision: number; deleted: boolean }
  | { kind: 'id_taken' }
  | { kind: 'missing_blobs'; missing: string[] };

export interface PutInput {
  ownerId: string;
  id: string;
  document: Record<string, unknown>;
  /** JSON text of the document (stored as is) */
  json: string;
  baseRevision: number;
  deviceId?: string;
  /** Units this device's merge overwrote (shown on the other devices), already checked */
  overwritten?: string[];
}

/** Insert or update the project row and its document (inside a transaction) */
function writeDocument(
  state: ProjectStateRow | undefined,
  ownerId: string,
  id: string,
  document: Record<string, unknown>,
  json: string,
  revision: number,
  deviceId: string | null,
): string {
  const now = new Date().toISOString();
  const size = document.size as { width: number; height: number; unit: string };
  const columns = [
    document.name as string,
    document.bookTemplateId as string,
    size.width,
    size.height,
    size.unit,
    document.bleed as number,
    JSON.stringify(document.fonts),
  ];

  if (!state) {
    db.prepare(
      `INSERT INTO projects (id, name, book_template_id, size_width, size_height, size_unit, bleed, fonts,
                             created_at, updated_at, owner_id, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, ...columns, now, now, ownerId, revision);
  } else {
    // Also revives a tombstone (the client knew its revision)
    db.prepare(
      `UPDATE projects SET name = ?, book_template_id = ?, size_width = ?, size_height = ?, size_unit = ?,
              bleed = ?, fonts = ?, updated_at = ?, revision = ?, deleted_at = NULL
       WHERE id = ?`,
    ).run(...columns, now, revision, id);
  }
  db.prepare(
    `INSERT INTO project_documents (project_id, revision, document, updated_at, updated_by_device)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET revision = excluded.revision, document = excluded.document,
       updated_at = excluded.updated_at, updated_by_device = excluded.updated_by_device`,
  ).run(id, revision, json, now, deviceId);
  return now;
}

/** Store a new revision if `baseRevision` matches the current one (one transaction) */
const putDocumentTx = db.transaction((input: PutInput): PutResult => {
  const { ownerId, id, document, json, baseRevision } = input;
  const state = projectState(id);
  if (state && state.owner_id !== ownerId) return { kind: 'id_taken' };

  const current = state?.revision ?? 0;
  if (baseRevision !== current) {
    const got = getDocument(ownerId, id);
    return {
      kind: 'conflict',
      current: got.kind === 'ok' ? got.doc : null,
      revision: current,
      deleted: got.kind === 'deleted',
    };
  }

  const missing = blobs.findMissing(ownerId, documentBlobHashes(document));
  if (missing.length > 0) return { kind: 'missing_blobs', missing };

  const revision = current + 1;
  const now = writeDocument(state, ownerId, id, document, json, revision, input.deviceId ?? null);
  if (input.overwritten?.length) addConflicts(id, revision, input.deviceId ?? null, input.overwritten, now);
  return { kind: state ? 'updated' : 'created', revision, updatedAt: now };
});

export function putDocument(input: PutInput): PutResult {
  return putDocumentTx(input);
}

export type DeleteResult =
  | { kind: 'deleted'; revision: number }
  | { kind: 'conflict'; revision: number }
  | { kind: 'not_found' };

/** Replace the project by a tombstone (kept for other devices; the document is removed) */
const deleteDocumentTx = db.transaction((ownerId: string, id: string, baseRevision: number): DeleteResult => {
  const state = projectState(id);
  if (!state || state.owner_id !== ownerId || state.revision === 0) return { kind: 'not_found' };
  if (state.deleted_at) return { kind: 'deleted', revision: state.revision };
  if (state.revision !== baseRevision) return { kind: 'conflict', revision: state.revision };
  const revision = state.revision + 1;
  db.prepare('UPDATE projects SET deleted_at = ?, updated_at = ?, revision = ? WHERE id = ?').run(
    new Date().toISOString(),
    new Date().toISOString(),
    revision,
    id,
  );
  db.prepare('DELETE FROM project_documents WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM sync_conflicts WHERE project_id = ?').run(id);
  return { kind: 'deleted', revision };
});

export function deleteDocument(ownerId: string, id: string, baseRevision: number): DeleteResult {
  return deleteDocumentTx(ownerId, id, baseRevision);
}

// ============================================
// Overwritten units (merge conflicts) for the other devices
// ============================================

/** Kept per project (the oldest go first) and at most this long */
export const CONFLICTS_PER_PROJECT = 50;
export const CONFLICT_TTL_MS = 30 * 24 * 3600_000;
/** Size limit of one entry (JSON) */
export const MAX_CONFLICT_BYTES = 64 * 1024;

export interface StoredConflict {
  id: number;
  revision: number;
  deviceId: string | null;
  at: string;
  /** The MergeConflict of @memoryink/core, as sent by the client */
  conflict: unknown;
}

/**
 * Check the `overwritten` field of a PUT: objects only, each at most MAX_CONFLICT_BYTES, at most
 * CONFLICTS_PER_PROJECT. Invalid entries are dropped (the notice is a convenience, the write is not
 * refused for it). Returns the JSON texts.
 */
export function sanitizeConflicts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value.slice(-CONFLICTS_PER_PROJECT)) {
    if (!isObject(entry) || !isObject(entry.unit)) continue;
    const json = JSON.stringify(entry);
    if (Buffer.byteLength(json) <= MAX_CONFLICT_BYTES) result.push(json);
  }
  return result;
}

function addConflicts(projectId: string, revision: number, deviceId: string | null, entries: string[], at: string): void {
  const insert = db.prepare(
    'INSERT INTO sync_conflicts (project_id, revision, device_id, created_at, conflict) VALUES (?, ?, ?, ?, ?)',
  );
  for (const entry of entries) insert.run(projectId, revision, deviceId, at, entry);
  db.prepare(
    `DELETE FROM sync_conflicts WHERE project_id = ? AND id NOT IN
       (SELECT id FROM sync_conflicts WHERE project_id = ? ORDER BY id DESC LIMIT ?)`,
  ).run(projectId, projectId, CONFLICTS_PER_PROJECT);
}

/** Overwritten units of the project newer than `afterId` and younger than CONFLICT_TTL_MS, oldest first */
export function listConflicts(projectId: string, afterId = 0, now = Date.now()): StoredConflict[] {
  const rows = db
    .prepare(
      `SELECT id, revision, device_id, created_at, conflict FROM sync_conflicts
       WHERE project_id = ? AND id > ? AND created_at > ? ORDER BY id`,
    )
    .all(projectId, afterId, new Date(now - CONFLICT_TTL_MS).toISOString()) as Array<{
    id: number;
    revision: number;
    device_id: string | null;
    created_at: string;
    conflict: string;
  }>;
  return rows.map((r) => ({ id: r.id, revision: r.revision, deviceId: r.device_id, at: r.created_at, conflict: JSON.parse(r.conflict) }));
}

/** Cleanup job: remove entries older than CONFLICT_TTL_MS (count only with dryRun) */
export function pruneConflicts(now = Date.now(), dryRun = false): number {
  const cutoff = new Date(now - CONFLICT_TTL_MS).toISOString();
  if (dryRun) return (db.prepare('SELECT COUNT(*) AS n FROM sync_conflicts WHERE created_at <= ?').get(cutoff) as { n: number }).n;
  return db.prepare('DELETE FROM sync_conflicts WHERE created_at <= ?').run(cutoff).changes;
}

export type ImportResult =
  | { kind: 'created' | 'revived'; revision: number }
  | { kind: 'exists' }
  | { kind: 'id_taken' };

/**
 * Store a document from an account export (ZIP import). A project the owner already has is left
 * alone; a tombstone of the owner is revived above its revision. The exported revision is kept,
 * so devices that synced the exported state continue without merging. Missing images are allowed
 * (the export may lack originals; devices that have them upload them on their next sync).
 */
const importDocumentTx = db.transaction(
  (ownerId: string, id: string, document: Record<string, unknown>, json: string, revision: number): ImportResult => {
    const state = projectState(id);
    if (state && state.owner_id !== ownerId) return { kind: 'id_taken' };
    if (state && !state.deleted_at) return { kind: 'exists' };
    const target = Math.max(1, revision, state ? state.revision + 1 : 0);
    writeDocument(state, ownerId, id, document, json, target, null);
    return { kind: state ? 'revived' : 'created', revision: target };
  },
);

export function importDocument(
  ownerId: string,
  id: string,
  document: Record<string, unknown>,
  revision: number,
): ImportResult {
  return importDocumentTx(ownerId, id, document, JSON.stringify(document), revision);
}
