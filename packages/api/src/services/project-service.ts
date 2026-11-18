import { db } from '../db/schema.js';
import { nanoid } from 'nanoid';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BookProject, Page, ProjectImage, Size } from '@memoryink/core';

const EXPORT_DIR = process.env.EXPORT_DIR || './data/exports';

/** Values of `pages.is_cover`: content page, front cover, back cover */
export const PAGE_KIND = { content: 0, cover: 1, backCover: 2 } as const;

/** Template used for a newly created back cover (same as the web editor) */
export const DEFAULT_BACK_COVER_TEMPLATE = 'back-cover';
/** Template used for the front cover when none is given */
export const DEFAULT_COVER_TEMPLATE = 'full-bleed';

const TEMPLATE_ID_RE = /^[\w-]{1,80}$/;

/** Template IDs are stored and later resolved against the template files — keep them simple */
export function isValidTemplateId(value: unknown): value is string {
  return typeof value === 'string' && TEMPLATE_ID_RE.test(value);
}

// ============================================
// Project CRUD
// ============================================

export interface CreateProjectInput {
  name: string;
  bookTemplateId: string;
  size: Size;
  bleed: number;
  fonts?: string[];
  /** Template of the front cover (e.g. the book template's coverTemplateId) */
  coverTemplateId?: string;
  /** Create an (empty) back cover with this template */
  backCoverTemplateId?: string;
  /** Owning user (users.id); omitted only by legacy callers/tests */
  ownerId?: string;
}

export function createProject(input: CreateProjectInput): BookProject {
  const id = nanoid();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO projects (id, name, book_template_id, size_width, size_height, size_unit, bleed, fonts, created_at, updated_at, owner_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.name,
    input.bookTemplateId,
    input.size.width,
    input.size.height,
    input.size.unit,
    input.bleed,
    JSON.stringify(input.fonts || []),
    now,
    now,
    input.ownerId ?? null
  );

  // Create default cover page (and optional back cover)
  insertCoverPage(id, PAGE_KIND.cover, input.coverTemplateId || DEFAULT_COVER_TEMPLATE, []);
  if (input.backCoverTemplateId) {
    insertCoverPage(id, PAGE_KIND.backCover, input.backCoverTemplateId, []);
  }

  return getProject(id)!;
}

export function getProject(id: string): BookProject | null {
  const row = db.prepare(`
    SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL
  `).get(id) as ProjectRow | undefined;

  if (!row) return null;

  // Synced projects: the document is authoritative (decision 9)
  const doc = db.prepare('SELECT document FROM project_documents WHERE project_id = ?').get(id) as
    | { document: string }
    | undefined;
  if (doc) {
    const project = JSON.parse(doc.document) as BookProject;
    project.createdAt = new Date(project.createdAt ?? row.created_at);
    project.updatedAt = new Date(project.updatedAt ?? row.updated_at);
    return project;
  }

  const pages = getProjectPages(id);
  const images = getProjectImages(id);

  const cover = pages.find(p => p.is_cover === PAGE_KIND.cover);
  const backCover = pages.find(p => p.is_cover === PAGE_KIND.backCover);
  const contentPages = pages.filter(p => p.is_cover === PAGE_KIND.content);

  return {
    id: row.id,
    name: row.name,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    bookTemplateId: row.book_template_id,
    size: {
      width: row.size_width,
      height: row.size_height,
      unit: row.size_unit as Size['unit'],
    },
    bleed: row.bleed,
    cover: cover ? mapPage(cover) : { id: '', templateId: DEFAULT_COVER_TEMPLATE, content: [] },
    ...(backCover ? { backCover: mapPage(backCover) } : {}),
    pages: contentPages.map(mapPage),
    images: images.map(mapImage),
    fonts: JSON.parse(row.fonts),
  };
}

/** Owner (users.id) of a project; undefined if the project does not exist, null if it has none */
export function getProjectOwner(id: string): string | null | undefined {
  const row = db.prepare('SELECT owner_id FROM projects WHERE id = ? AND deleted_at IS NULL').get(id) as { owner_id: string | null } | undefined;
  return row ? row.owner_id : undefined;
}

/** Whether `ownerId` owns the project (unknown projects and projects of others: false) */
export function isProjectOwner(id: string, ownerId: string): boolean {
  return getProjectOwner(id) === ownerId;
}

/** Owner of the project an uploaded file (stored file name) belongs to */
export function getUploadOwner(storedPath: string): string | null | undefined {
  const row = db.prepare(`
    SELECT p.owner_id FROM images i JOIN projects p ON p.id = i.project_id WHERE i.stored_path = ?
  `).get(storedPath) as { owner_id: string | null } | undefined;
  return row ? row.owner_id : undefined;
}

/** Projects of one owner (all projects if `ownerId` is undefined — legacy callers/tests) */
export function listProjects(ownerId?: string): Array<{ id: string; name: string; updatedAt: Date; pageCount: number; imageCount: number }> {
  const rows = db.prepare(`
    SELECT
      p.id,
      p.name,
      p.updated_at,
      COALESCE(json_array_length(d.document, '$.pages'),
               (SELECT COUNT(*) FROM pages WHERE project_id = p.id AND is_cover = 0)) as page_count,
      COALESCE(json_array_length(d.document, '$.images'),
               (SELECT COUNT(*) FROM images WHERE project_id = p.id)) as image_count
    FROM projects p
    LEFT JOIN project_documents d ON d.project_id = p.id
    WHERE p.deleted_at IS NULL ${ownerId === undefined ? '' : 'AND p.owner_id = ?'}
    ORDER BY p.updated_at DESC
  `).all(...(ownerId === undefined ? [] : [ownerId])) as Array<{ id: string; name: string; updated_at: string; page_count: number; image_count: number }>;

  return rows.map(row => ({
    id: row.id,
    name: row.name,
    updatedAt: new Date(row.updated_at),
    pageCount: row.page_count,
    imageCount: row.image_count,
  }));
}

export function updateProject(id: string, updates: Partial<Pick<BookProject, 'name' | 'size' | 'bleed' | 'fonts'>>): BookProject | null {
  const existing = getProject(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const fields: string[] = ['updated_at = ?'];
  const values: unknown[] = [now];

  if (updates.name !== undefined) {
    fields.push('name = ?');
    values.push(updates.name);
  }
  if (updates.size !== undefined) {
    fields.push('size_width = ?', 'size_height = ?', 'size_unit = ?');
    values.push(updates.size.width, updates.size.height, updates.size.unit);
  }
  if (updates.bleed !== undefined) {
    fields.push('bleed = ?');
    values.push(updates.bleed);
  }
  if (updates.fonts !== undefined) {
    fields.push('fonts = ?');
    values.push(JSON.stringify(updates.fonts));
  }

  values.push(id);
  db.prepare(`UPDATE projects SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  return getProject(id);
}

export function deleteProject(id: string): boolean {
  // Collect file paths before deleting DB rows
  const images = db.prepare('SELECT stored_path, thumbnail_path FROM images WHERE project_id = ?').all(id) as Array<{ stored_path: string; thumbnail_path: string | null }>;

  // Delete DB rows (CASCADE deletes pages + images)
  const result = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  db.prepare('DELETE FROM project_documents WHERE project_id = ?').run(id);
  if (result.changes === 0) return false;

  // Delete image files from disk
  for (const img of images) {
    tryUnlink(img.stored_path);
    if (img.thumbnail_path) tryUnlink(img.thumbnail_path);
  }

  // Delete export directory
  const exportDir = path.join(EXPORT_DIR, id);
  try { fs.rmSync(exportDir, { recursive: true, force: true }); } catch { /* ignore */ }

  return true;
}

// ============================================
// Pages
// ============================================

function getProjectPages(projectId: string): PageRow[] {
  return db.prepare(`
    SELECT * FROM pages WHERE project_id = ? ORDER BY is_cover DESC, position ASC
  `).all(projectId) as PageRow[];
}

export function addPage(projectId: string, templateId: string, position: number): Page {
  const id = nanoid();

  // Shift existing pages
  db.prepare(`
    UPDATE pages SET position = position + 1
    WHERE project_id = ? AND is_cover = 0 AND position >= ?
  `).run(projectId, position);

  db.prepare(`
    INSERT INTO pages (id, project_id, template_id, position, is_cover, content)
    VALUES (?, ?, ?, ?, 0, '[]')
  `).run(id, projectId, templateId, position);

  touchProject(projectId);

  return { id, templateId, content: [] };
}

/** SET clauses for template, content and page colour (null removes the colour) */
function pageUpdateFields(updates: CoverUpdate): { fields: string[]; values: unknown[] } {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.templateId !== undefined) {
    fields.push('template_id = ?');
    values.push(updates.templateId);
  }
  if (updates.content !== undefined) {
    fields.push('content = ?');
    values.push(JSON.stringify(updates.content));
  }
  if (updates.background !== undefined) {
    fields.push('background = ?');
    values.push(updates.background);
  }
  return { fields, values };
}

export function updatePage(projectId: string, pageId: string, updates: CoverUpdate): Page | null {
  const { fields, values } = pageUpdateFields(updates);

  if (fields.length === 0) return null;

  values.push(pageId, projectId);
  const result = db.prepare(`UPDATE pages SET ${fields.join(', ')} WHERE id = ? AND project_id = ?`).run(...values);
  if (result.changes === 0) return null;

  touchProject(projectId);

  const row = db.prepare('SELECT * FROM pages WHERE id = ? AND project_id = ?').get(pageId, projectId) as PageRow | undefined;
  return row ? mapPage(row) : null;
}

// ============================================
// Cover and back cover
// ============================================

export type CoverSide = 'cover' | 'backCover';

export interface CoverUpdate {
  templateId?: string;
  content?: Page['content'];
  /** Page colour `#rrggbb`; null removes it (template colour again) */
  background?: string | null;
}

function insertCoverPage(projectId: string, kind: number, templateId: string, content: Page['content'], background: string | null = null): void {
  db.prepare(`
    INSERT INTO pages (id, project_id, template_id, position, is_cover, content, background)
    VALUES (?, ?, ?, 0, ?, ?, ?)
  `).run(nanoid(), projectId, templateId, kind, JSON.stringify(content), background);
}

function getCoverRow(projectId: string, kind: number): PageRow | undefined {
  return db.prepare('SELECT * FROM pages WHERE project_id = ? AND is_cover = ?').get(projectId, kind) as PageRow | undefined;
}

/**
 * Change template and/or content of the front or back cover.
 *
 * A missing cover page is created on the fly (back cover: with the default
 * back cover template unless `templateId` is given). Content of slots that the
 * new template does not know is kept — like in the editor, so switching back
 * restores it. Returns null if the project does not exist.
 */
export function updateCover(projectId: string, side: CoverSide, updates: CoverUpdate): Page | null {
  return updateCoverTx(projectId, side, updates);
}

const updateCoverTx = db.transaction((projectId: string, side: CoverSide, updates: CoverUpdate): Page | null => {
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;

  const kind = PAGE_KIND[side];
  const existing = getCoverRow(projectId, kind);
  if (!existing) {
    const fallback = side === 'cover' ? DEFAULT_COVER_TEMPLATE : DEFAULT_BACK_COVER_TEMPLATE;
    insertCoverPage(projectId, kind, updates.templateId ?? fallback, updates.content ?? [], updates.background ?? null);
  } else {
    const { fields, values } = pageUpdateFields(updates);
    if (fields.length > 0) {
      db.prepare(`UPDATE pages SET ${fields.join(', ')} WHERE id = ?`).run(...values, existing.id);
    }
  }

  touchProject(projectId);
  return mapPage(getCoverRow(projectId, kind)!);
});

/** Remove the back cover. Returns false if the project has none. */
export function deleteBackCover(projectId: string): boolean {
  const result = db.prepare('DELETE FROM pages WHERE project_id = ? AND is_cover = ?').run(projectId, PAGE_KIND.backCover);
  if (result.changes === 0) return false;
  touchProject(projectId);
  return true;
}

export function deletePage(projectId: string, pageId: string): boolean {
  const page = db.prepare('SELECT position FROM pages WHERE id = ? AND project_id = ? AND is_cover = 0').get(pageId, projectId) as { position: number } | undefined;
  if (!page) return false;

  db.prepare('DELETE FROM pages WHERE id = ?').run(pageId);

  // Shift remaining pages
  db.prepare(`
    UPDATE pages SET position = position - 1
    WHERE project_id = ? AND is_cover = 0 AND position > ?
  `).run(projectId, page.position);

  touchProject(projectId);
  return true;
}

// ============================================
// Images
// ============================================

function getProjectImages(projectId: string): ImageRow[] {
  return db.prepare(`
    SELECT * FROM images WHERE project_id = ? ORDER BY created_at ASC
  `).all(projectId) as ImageRow[];
}

export interface AddImageInput {
  projectId: string;
  filename: string;
  originalPath: string;
  storedPath: string;
  thumbnailPath?: string;
  width: number;
  height: number;
  fileSize: number;
  mimeType: string;
  exifData?: Record<string, unknown>;
}

export function addImage(input: AddImageInput): ProjectImage {
  const id = nanoid();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO images (id, project_id, filename, original_path, stored_path, thumbnail_path, width, height, file_size, mime_type, exif_data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.projectId,
    input.filename,
    input.originalPath,
    input.storedPath,
    input.thumbnailPath || null,
    input.width,
    input.height,
    input.fileSize,
    input.mimeType,
    JSON.stringify(input.exifData || {}),
    now
  );

  touchProject(input.projectId);

  return {
    id,
    metadata: {
      filename: input.filename,
      path: input.storedPath,
      width: input.width,
      height: input.height,
      fileSize: input.fileSize,
      mimeType: input.mimeType,
      exif: input.exifData as ProjectImage['metadata']['exif'] || {},
      thumbnailPath: input.thumbnailPath,
    },
    used: false,
  };
}

export function markImageUsed(projectId: string, imageId: string, used: boolean): void {
  db.prepare('UPDATE images SET used = ? WHERE id = ? AND project_id = ?').run(used ? 1 : 0, imageId, projectId);
  touchProject(projectId);
}

export function deleteImage(projectId: string, imageId: string): boolean {
  // Get file paths before deleting
  const img = db.prepare('SELECT stored_path, thumbnail_path FROM images WHERE id = ? AND project_id = ?').get(imageId, projectId) as { stored_path: string; thumbnail_path: string | null } | undefined;
  if (!img) return false;

  const result = db.prepare('DELETE FROM images WHERE id = ? AND project_id = ?').run(imageId, projectId);
  if (result.changes > 0) {
    tryUnlink(img.stored_path);
    if (img.thumbnail_path) tryUnlink(img.thumbnail_path);
    touchProject(projectId);
    return true;
  }
  return false;
}

// ============================================
// Helpers
// ============================================

function tryUnlink(filePath: string): void {
  try { fs.unlinkSync(filePath); } catch { /* file may already be gone */ }
}

function touchProject(projectId: string): void {
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), projectId);
}

interface ProjectRow {
  id: string;
  name: string;
  book_template_id: string;
  size_width: number;
  size_height: number;
  size_unit: string;
  bleed: number;
  fonts: string;
  created_at: string;
  updated_at: string;
}

interface PageRow {
  id: string;
  project_id: string;
  template_id: string;
  position: number;
  is_cover: number;
  content: string;
  /** Column added later (NULL: template colour) */
  background?: string | null;
}

interface ImageRow {
  id: string;
  project_id: string;
  filename: string;
  original_path: string;
  stored_path: string;
  thumbnail_path: string | null;
  width: number;
  height: number;
  file_size: number;
  mime_type: string;
  exif_data: string;
  used: number;
  group_name: string | null;
  created_at: string;
}

function mapPage(row: PageRow): Page {
  return {
    id: row.id,
    templateId: row.template_id,
    content: JSON.parse(row.content),
    ...(row.background ? { background: row.background } : {}),
  };
}

function mapImage(row: ImageRow): ProjectImage {
  return {
    id: row.id,
    metadata: {
      filename: row.filename,
      path: row.stored_path,
      width: row.width,
      height: row.height,
      fileSize: row.file_size,
      mimeType: row.mime_type,
      exif: JSON.parse(row.exif_data),
      thumbnailPath: row.thumbnail_path || undefined,
    },
    used: row.used === 1,
    group: row.group_name || undefined,
  };
}
