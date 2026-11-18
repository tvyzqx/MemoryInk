import {
  LIBRARY_MAX_BOOK_TEMPLATES,
  LIBRARY_MAX_PAGE_TEMPLATES,
  addMissingTemplates,
  emptyLibrary,
  sanitizeLibrary,
  type TemplateLibrary,
} from '@memoryink/core';
import { db } from '../db/schema.js';
import { validatePageTemplate } from './templates.js';

// ============================================
// Template library of an account (/sync/library)
// ============================================
// Own page templates and book templates as one document per user with a revision. The client
// merges per template id on a 409 (core: mergeLibraries).

export interface StoredLibrary {
  revision: number;
  library: TemplateLibrary;
  updatedAt: string | null;
}

interface Row {
  revision: number;
  document: string;
  updated_at: string;
}

/** The library of a user; revision 0 and an empty library if there is none yet */
export function getLibrary(ownerId: string): StoredLibrary {
  const row = db.prepare('SELECT revision, document, updated_at FROM template_libraries WHERE owner_id = ?').get(ownerId) as
    | Row
    | undefined;
  if (!row) return { revision: 0, library: emptyLibrary(), updatedAt: null };
  return { revision: row.revision, library: sanitizeLibrary(JSON.parse(row.document)).library, updatedAt: row.updated_at };
}

/** Number of templates of a user (account overview) */
export function libraryCounts(ownerId: string): { pageTemplates: number; bookTemplates: number } {
  const { library } = getLibrary(ownerId);
  return { pageTemplates: library.pageTemplates.length, bookTemplates: library.bookTemplates.length };
}

/**
 * Check a library sent by a client. Every entry must be valid (page templates also pass the
 * export validation); returns the error messages, empty if fine.
 */
export function validateLibrary(input: unknown): { library: TemplateLibrary | null; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { library: null, errors: ['library muss ein Objekt { pageTemplates, bookTemplates } sein.'] };
  }
  const raw = input as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of ['pageTemplates', 'bookTemplates'] as const) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) errors.push(`${key} muss eine Liste sein.`);
  }
  const pages = Array.isArray(raw.pageTemplates) ? raw.pageTemplates : [];
  const books = Array.isArray(raw.bookTemplates) ? raw.bookTemplates : [];
  if (pages.length > LIBRARY_MAX_PAGE_TEMPLATES) errors.push(`Höchstens ${LIBRARY_MAX_PAGE_TEMPLATES} Seitenvorlagen.`);
  if (books.length > LIBRARY_MAX_BOOK_TEMPLATES) errors.push(`Höchstens ${LIBRARY_MAX_BOOK_TEMPLATES} Buch-Templates.`);
  if (errors.length > 0) return { library: null, errors };
  pages.forEach((t, i) => {
    if (!validatePageTemplate(t)) errors.push(`pageTemplates[${i}] ist keine gültige Seitenvorlage.`);
  });
  const { library, dropped } = sanitizeLibrary({ pageTemplates: pages, bookTemplates: books });
  if (dropped > 0 && errors.length === 0) errors.push(`${dropped} Vorlage(n) ungültig oder mit doppelter ID.`);
  return errors.length > 0 ? { library: null, errors } : { library, errors };
}

export type PutLibraryResult =
  | { kind: 'ok'; revision: number }
  | { kind: 'conflict'; current: StoredLibrary };

/** Write a new revision if `baseRevision` is the current one (0 for a user without a library) */
export function putLibrary(ownerId: string, library: TemplateLibrary, baseRevision: number, deviceId?: string): PutLibraryResult {
  return db
    .transaction((): PutLibraryResult => {
      const current = getLibrary(ownerId);
      if (current.revision !== baseRevision) return { kind: 'conflict', current };
      const revision = baseRevision + 1;
      db.prepare(
        `INSERT INTO template_libraries (owner_id, revision, document, updated_at, updated_by_device) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET revision = excluded.revision, document = excluded.document,
           updated_at = excluded.updated_at, updated_by_device = excluded.updated_by_device`,
      ).run(ownerId, revision, JSON.stringify(library), new Date().toISOString(), deviceId ?? null);
      return { kind: 'ok', revision };
    })
    .immediate();
}

/**
 * Add the templates of an import (account ZIP, data of `local`) that the user does not have;
 * templates with a taken id stay as they are. Raises the revision only if something was added.
 */
export function mergeIntoLibrary(ownerId: string, incoming: TemplateLibrary): { pages: number; books: number; skipped: number } {
  return db
    .transaction(() => {
      const current = getLibrary(ownerId);
      const { library, added, skipped } = addMissingTemplates(current.library, incoming);
      if (added.pages + added.books > 0) {
        const result = putLibrary(ownerId, library, current.revision);
        if (result.kind !== 'ok') throw new Error('library changed during the import');
      }
      return { ...added, skipped };
    })
    .immediate();
}

/**
 * Empty the library of a user („Cloud-Daten löschen“). The revision keeps counting (an old ETag
 * never matches again); devices notice the reset by `resetAt` and merge without a base, so they
 * keep their templates (and upload them again on their next sync).
 */
export function clearLibrary(ownerId: string): void {
  db.prepare('UPDATE template_libraries SET revision = revision + 1, document = ?, updated_at = ?, updated_by_device = NULL WHERE owner_id = ?').run(
    JSON.stringify(emptyLibrary()),
    new Date().toISOString(),
    ownerId,
  );
}

/** Remove the library row of a user (user deleted, data of "local" adopted) */
export function dropLibrary(ownerId: string): void {
  db.prepare('DELETE FROM template_libraries WHERE owner_id = ?').run(ownerId);
}
