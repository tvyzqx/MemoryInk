import * as fs from 'node:fs';
import * as path from 'node:path';
import { db } from '../db/schema.js';
import type { BookProject } from '@memoryink/core';

const EXPORT_DIR = process.env.EXPORT_DIR || './data/exports';

// Projects are written only through the sync API (`/sync/projects/:id`, document-service.ts).
// The `projects` table holds owner, revision and tombstone; the content is the stored document.

const TEMPLATE_ID_RE = /^[\w-]{1,80}$/;

/** Template IDs are stored and later resolved against the template files — keep them simple */
export function isValidTemplateId(value: unknown): value is string {
  return typeof value === 'string' && TEMPLATE_ID_RE.test(value);
}

/** The stored document of a (not deleted) project, with dates as Date; null if there is none */
export function getProject(id: string): BookProject | null {
  const row = db
    .prepare(
      `SELECT d.document, p.created_at, p.updated_at FROM projects p
       JOIN project_documents d ON d.project_id = p.id
       WHERE p.id = ? AND p.deleted_at IS NULL`,
    )
    .get(id) as { document: string; created_at: string; updated_at: string } | undefined;
  if (!row) return null;
  const project = JSON.parse(row.document) as BookProject;
  project.createdAt = new Date(project.createdAt ?? row.created_at);
  project.updatedAt = new Date(project.updatedAt ?? row.updated_at);
  return project;
}

/** Owner (users.id) of a project; undefined if the project does not exist, null if it has none */
export function getProjectOwner(id: string): string | null | undefined {
  const row = db.prepare('SELECT owner_id FROM projects WHERE id = ? AND deleted_at IS NULL').get(id) as
    | { owner_id: string | null }
    | undefined;
  return row ? row.owner_id : undefined;
}

/** Whether `ownerId` owns the project (unknown projects and projects of others: false) */
export function isProjectOwner(id: string, ownerId: string): boolean {
  return getProjectOwner(id) === ownerId;
}

/** Remove a project completely (row, document, stored exports) — account deletion */
export function deleteProject(id: string): boolean {
  db.prepare('DELETE FROM project_documents WHERE project_id = ?').run(id);
  db.prepare('DELETE FROM sync_conflicts WHERE project_id = ?').run(id);
  const result = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  if (result.changes === 0) return false;
  try {
    fs.rmSync(path.join(EXPORT_DIR, id), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  return true;
}
