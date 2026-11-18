// ============================================
// The template library of an account (own page templates and book templates)
// ============================================
//
// The library is synced as one document per account (`/sync/library`, revision as ETag).
// Devices merge per template id against the last synced state (`base`): a change on one side
// wins, a deletion only applies to unchanged templates, and when both sides changed the same
// template differently the other device's version keeps the id and this device's version is
// kept as a copy with a new id (nothing is lost, no notice system needed).

import type { BookTemplate, PageTemplate } from './index.js';
import { newCustomTemplateId, sanitizePageTemplate } from './custom-templates.js';
import { newCustomBookTemplateId, sanitizeBookTemplate } from './custom-book-templates.js';

export interface TemplateLibrary {
  pageTemplates: PageTemplate[];
  bookTemplates: BookTemplate[];
}

/** Upper bounds of a library (server and client) */
export const LIBRARY_MAX_PAGE_TEMPLATES = 500;
export const LIBRARY_MAX_BOOK_TEMPLATES = 200;

/** Suffix of the copy that keeps this device's version after a conflict */
export const LIBRARY_CONFLICT_SUFFIX = ' (dieses Gerät)';

export function emptyLibrary(): TemplateLibrary {
  return { pageTemplates: [], bookTemplates: [] };
}

/** JSON with sorted object keys — stable text for comparing templates */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}

export interface SanitizedLibrary {
  library: TemplateLibrary;
  /** Entries that were dropped (invalid, duplicate id, over the limit) */
  dropped: number;
}

/** A library as read from storage, the server or a file: invalid and duplicate entries are dropped */
export function sanitizeLibrary(input: unknown): SanitizedLibrary {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  let dropped = 0;
  const take = <T extends { id: string }>(list: unknown, sanitize: (v: unknown) => T | null, max: number): T[] => {
    const out: T[] = [];
    const ids = new Set<string>();
    for (const item of Array.isArray(list) ? list : []) {
      const t = sanitize(item);
      if (!t || ids.has(t.id) || out.length >= max) {
        dropped++;
        continue;
      }
      ids.add(t.id);
      out.push(t);
    }
    return out;
  };
  const pageTemplates = take(raw.pageTemplates, sanitizePageTemplate, LIBRARY_MAX_PAGE_TEMPLATES);
  const bookTemplates = take(raw.bookTemplates, sanitizeBookTemplate, LIBRARY_MAX_BOOK_TEMPLATES);
  return { library: { pageTemplates, bookTemplates }, dropped };
}

export function libraryEquals(a: TemplateLibrary, b: TemplateLibrary): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** A template of this device that was kept as a copy because the other device changed it too */
export interface LibraryConflictCopy {
  kind: 'page' | 'book';
  /** Id the other device's version keeps */
  id: string;
  /** Id of the copy with this device's version */
  copyId: string;
  name: string;
}

export interface LibraryMergeResult {
  library: TemplateLibrary;
  copies: LibraryConflictCopy[];
}

function mergeList<T extends { id: string; name: string }>(
  base: readonly T[],
  local: readonly T[],
  remote: readonly T[],
  newId: () => string,
): { list: T[]; copies: Array<{ id: string; copy: T }> } {
  const json = (t: T | undefined) => (t ? canonicalJson(t) : null);
  const baseById = new Map(base.map((t) => [t.id, t]));
  const localById = new Map(local.map((t) => [t.id, t]));
  const remoteById = new Map(remote.map((t) => [t.id, t]));
  // Order: the remote order, then templates only this device has (in its order)
  const ids = [...remote.map((t) => t.id), ...local.map((t) => t.id).filter((id) => !remoteById.has(id))];
  const list: T[] = [];
  const copies: Array<{ id: string; copy: T }> = [];
  for (const id of ids) {
    const b = json(baseById.get(id));
    const l = localById.get(id);
    const r = remoteById.get(id);
    const lj = json(l);
    const rj = json(r);
    if (lj === rj) {
      if (r) list.push(r);
    } else if (lj === b) {
      // only the other side changed (or deleted)
      if (r) list.push(r);
    } else if (rj === b) {
      // only this device changed (or deleted)
      if (l) list.push(l);
    } else if (!l) {
      // deleted here, changed there: the change wins
      list.push(r!);
    } else if (!r) {
      // deleted there, changed here: the change wins
      list.push(l);
    } else {
      // both changed differently: theirs keeps the id, ours becomes a copy
      list.push(r);
      const copy = { ...l, id: newId(), name: `${l.name}${LIBRARY_CONFLICT_SUFFIX}`.slice(0, 120), conflictOf: id };
      list.push(copy);
      copies.push({ id, copy });
    }
  }
  return { list, copies };
}

/**
 * Three-way merge of a library. Without `base` (first sync of a device) the libraries are
 * united; templates with the same id and different content become a copy. Book templates of
 * this device that refer to a page template kept as a copy are not rewritten (the id keeps the
 * other device's version, which is what that device's book templates use).
 */
export function mergeLibraries(
  base: TemplateLibrary | null,
  local: TemplateLibrary,
  remote: TemplateLibrary,
  ids: { page?: () => string; book?: () => string } = {},
): LibraryMergeResult {
  const b = base ?? emptyLibrary();
  const pages = mergeList(b.pageTemplates, local.pageTemplates, remote.pageTemplates, ids.page ?? newCustomTemplateId);
  const books = mergeList(b.bookTemplates, local.bookTemplates, remote.bookTemplates, ids.book ?? newCustomBookTemplateId);
  return {
    library: {
      pageTemplates: pages.list.slice(0, LIBRARY_MAX_PAGE_TEMPLATES),
      bookTemplates: books.list.slice(0, LIBRARY_MAX_BOOK_TEMPLATES),
    },
    copies: [
      ...pages.copies.map(({ id, copy }) => ({ kind: 'page' as const, id, copyId: copy.id, name: copy.name })),
      ...books.copies.map(({ id, copy }) => ({ kind: 'book' as const, id, copyId: copy.id, name: copy.name })),
    ],
  };
}

/**
 * Add the templates of `incoming` that `target` does not have (by id); templates with an id
 * that is taken are skipped (account import: existing data stays unchanged).
 */
export function addMissingTemplates(
  target: TemplateLibrary,
  incoming: TemplateLibrary,
): { library: TemplateLibrary; added: { pages: number; books: number }; skipped: number } {
  const pageIds = new Set(target.pageTemplates.map((t) => t.id));
  const bookIds = new Set(target.bookTemplates.map((t) => t.id));
  const newPages = incoming.pageTemplates.filter((t) => !pageIds.has(t.id));
  const newBooks = incoming.bookTemplates.filter((t) => !bookIds.has(t.id));
  const pageTemplates = [...target.pageTemplates, ...newPages].slice(0, LIBRARY_MAX_PAGE_TEMPLATES);
  const bookTemplates = [...target.bookTemplates, ...newBooks].slice(0, LIBRARY_MAX_BOOK_TEMPLATES);
  const added = {
    pages: pageTemplates.length - target.pageTemplates.length,
    books: bookTemplates.length - target.bookTemplates.length,
  };
  const skipped = incoming.pageTemplates.length + incoming.bookTemplates.length - added.pages - added.books;
  return { library: { pageTemplates, bookTemplates }, added, skipped };
}

/** A conflict copy in the library together with the version that kept the id */
export interface LibraryConflict<T> {
  kind: 'page' | 'book';
  /** The other device's version (absent: it was deleted in the meantime) */
  original?: T;
  /** This device's version, kept as a copy */
  copy: T;
}

/** Conflict copies of a library (templates with `conflictOf`), page templates first */
export function libraryConflicts(
  library: TemplateLibrary,
): Array<LibraryConflict<PageTemplate> | LibraryConflict<BookTemplate>> {
  const find = <T extends { id: string; conflictOf?: string }>(list: readonly T[], kind: 'page' | 'book') =>
    list
      .filter((t) => t.conflictOf)
      .map((copy) => {
        const original = list.find((t) => t.id === copy.conflictOf);
        return { kind, copy, ...(original && { original }) };
      });
  return [...find(library.pageTemplates, 'page'), ...find(library.bookTemplates, 'book')];
}

/** Name of a conflict copy without the suffix the merge added */
export function conflictCopyBaseName(name: string): string {
  return name.endsWith(LIBRARY_CONFLICT_SUFFIX) ? name.slice(0, -LIBRARY_CONFLICT_SUFFIX.length).trim() || name : name;
}

/**
 * Resolve a conflict copy by choosing one version. The chosen version always ends up under the
 * original id (projects and book templates refer to it), the copy disappears and references of
 * book templates to the copy are moved to the original id. Without an original the copy simply
 * becomes a normal template under its own id again.
 */
export function resolveLibraryConflict(
  library: TemplateLibrary,
  kind: 'page' | 'book',
  copyId: string,
  keep: 'original' | 'copy',
): TemplateLibrary {
  const list: Array<PageTemplate | BookTemplate> = kind === 'page' ? library.pageTemplates : library.bookTemplates;
  const copy = list.find((t) => t.id === copyId);
  if (!copy?.conflictOf) return library;
  const originalId = copy.conflictOf;
  const hasOriginal = list.some((t) => t.id === originalId);
  const { conflictOf: _drop, ...plain } = copy;
  const renamed = { ...plain, name: conflictCopyBaseName(copy.name) };

  const resolve = <T extends { id: string }>(items: readonly T[]): T[] => {
    if (!hasOriginal) return items.map((t) => (t.id === copyId ? (renamed as unknown as T) : t));
    return items
      .filter((t) => t.id !== copyId)
      .map((t) => (t.id === originalId && keep === 'copy' ? ({ ...renamed, id: originalId } as unknown as T) : t));
  };

  if (kind === 'book') return { pageTemplates: library.pageTemplates, bookTemplates: resolve(library.bookTemplates) };
  const pageTemplates = resolve(library.pageTemplates);
  if (!hasOriginal) return { pageTemplates, bookTemplates: library.bookTemplates };
  const mapId = (id: string) => (id === copyId ? originalId : id);
  const bookTemplates = library.bookTemplates.map((b) =>
    [b.coverTemplateId, b.backCoverTemplateId, ...b.pageSequence.map((s) => s.templateId)].includes(copyId)
      ? {
          ...b,
          coverTemplateId: mapId(b.coverTemplateId),
          ...(b.backCoverTemplateId && { backCoverTemplateId: mapId(b.backCoverTemplateId) }),
          pageSequence: b.pageSequence.map((s) => ({ ...s, templateId: mapId(s.templateId) })),
        }
      : b,
  );
  return { pageTemplates, bookTemplates };
}
