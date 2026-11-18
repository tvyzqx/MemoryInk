import { describe, it, expect } from 'vitest';
import type { BookTemplate, PageTemplate } from './index.js';
import {
  LIBRARY_CONFLICT_SUFFIX,
  addMissingTemplates,
  conflictCopyBaseName,
  emptyLibrary,
  libraryConflicts,
  resolveLibraryConflict,
  libraryEquals,
  mergeLibraries,
  sanitizeLibrary,
  type TemplateLibrary,
} from './template-library.js';
import { sanitizePageTemplate } from './custom-templates.js';
import { bookTemplateFromProject, bookTemplatePageIds, sanitizeBookTemplate } from './custom-book-templates.js';

const page = (id: string, name = id, x = 0): PageTemplate => ({
  id,
  name,
  category: 'custom',
  slots: [{ id: 's', type: 'image', x, y: 0, width: 50, height: 50 }],
});
const book = (id: string, name = id): BookTemplate => ({
  id,
  name,
  category: 'custom',
  defaultSize: { width: 210, height: 210, unit: 'mm' },
  bleed: 3,
  coverTemplateId: 'cover',
  pageSequence: [],
});
const lib = (pages: PageTemplate[], books: BookTemplate[] = []): TemplateLibrary => ({ pageTemplates: pages, bookTemplates: books });
let n = 0;
const ids = { page: () => `custom-copy-${++n}`, book: () => `custom-book-copy-${++n}` };

describe('mergeLibraries', () => {
  it('takes one-sided additions, changes and deletions', () => {
    const base = lib([page('a'), page('b'), page('c')], [book('x')]);
    const local = lib([page('a', 'A neu'), page('b'), page('c'), page('d')], [book('x')]);
    const remote = lib([page('a'), page('c', 'C neu'), page('e')], []);
    const { library, copies } = mergeLibraries(base, local, remote, ids);
    expect(library.pageTemplates.map((t) => t.name)).toEqual(['A neu', 'C neu', 'e', 'd']);
    expect(library.bookTemplates).toEqual([]);
    expect(copies).toEqual([]);
  });

  it('keeps a template that one side deleted and the other changed', () => {
    const base = lib([page('a'), page('b')]);
    const local = lib([page('a', 'A neu')]); // b deleted here
    const remote = lib([page('b', 'B neu')]); // a deleted there
    const { library } = mergeLibraries(base, local, remote, ids);
    expect(library.pageTemplates.map((t) => t.name).sort()).toEqual(['A neu', 'B neu']);
  });

  it('keeps both versions when both sides changed a template differently', () => {
    n = 0;
    const base = lib([page('a')], [book('x')]);
    const local = lib([page('a', 'Mein A', 10)], [book('x', 'Mein X')]);
    const remote = lib([page('a', 'Ihr A', 20)], [book('x', 'Ihr X')]);
    const { library, copies } = mergeLibraries(base, local, remote, ids);
    expect(library.pageTemplates.map((t) => [t.id, t.name])).toEqual([
      ['a', 'Ihr A'],
      ['custom-copy-1', `Mein A${LIBRARY_CONFLICT_SUFFIX}`],
    ]);
    expect(library.pageTemplates[1]!.slots[0]!.x).toBe(10);
    expect(library.bookTemplates.map((t) => t.name)).toEqual(['Ihr X', `Mein X${LIBRARY_CONFLICT_SUFFIX}`]);
    expect(copies).toEqual([
      { kind: 'page', id: 'a', copyId: 'custom-copy-1', name: `Mein A${LIBRARY_CONFLICT_SUFFIX}` },
      { kind: 'book', id: 'x', copyId: 'custom-book-copy-2', name: `Mein X${LIBRARY_CONFLICT_SUFFIX}` },
    ]);
  });

  it('unites the libraries without a base (first sync); same content is no conflict', () => {
    const local = lib([page('a'), page('b', 'B hier')]);
    const remote = lib([page('a'), page('b', 'B dort'), page('c')]);
    const { library, copies } = mergeLibraries(null, local, remote, ids);
    expect(library.pageTemplates.map((t) => t.name)).toEqual(['a', 'B dort', expect.stringContaining('B hier'), 'c']);
    expect(copies).toHaveLength(1);
  });

  it('compares content independent of key order', () => {
    const a = page('a');
    const reordered = { slots: a.slots, category: a.category, name: a.name, id: a.id } as PageTemplate;
    expect(libraryEquals(lib([a]), lib([reordered]))).toBe(true);
    expect(mergeLibraries(lib([a]), lib([reordered]), lib([page('a', 'neu')])).library.pageTemplates[0]!.name).toBe('neu');
  });
});

describe('sanitizeLibrary / addMissingTemplates', () => {
  it('drops invalid and duplicate entries', () => {
    const { library, dropped } = sanitizeLibrary({
      pageTemplates: [page('a'), page('a'), { id: 'bad id', slots: [] }, null],
      bookTemplates: [book('x'), { id: 'y' }],
      other: 1,
    });
    expect(library.pageTemplates.map((t) => t.id)).toEqual(['a']);
    expect(library.bookTemplates.map((t) => t.id)).toEqual(['x']);
    expect(dropped).toBe(4);
    expect(sanitizeLibrary(null)).toEqual({ library: emptyLibrary(), dropped: 0 });
  });

  it('adds only templates with new ids', () => {
    const result = addMissingTemplates(lib([page('a', 'meins')]), lib([page('a', 'fremd'), page('b')], [book('x')]));
    expect(result.library.pageTemplates.map((t) => t.name)).toEqual(['meins', 'b']);
    expect(result.added).toEqual({ pages: 1, books: 1 });
    expect(result.skipped).toBe(1);
  });
});

describe('page background, margin and back cover', () => {
  it('keeps a valid page colour and margin of a page template', () => {
    const t = sanitizePageTemplate({ ...page('a'), background: '#AABBCC', margin: 7.25, description: ' Rand ' });
    expect(t).toMatchObject({ background: '#AABBCC', margin: 7.3, description: 'Rand' });
    const bad = sanitizePageTemplate({ ...page('a'), background: 'url(x)', margin: -2 })!;
    expect('background' in bad || 'margin' in bad).toBe(false);
    expect(sanitizePageTemplate({ ...page('a'), margin: 80 })!.margin).toBe(25);
  });

  it('keeps the back cover of a book template and takes it from a project', () => {
    const b = sanitizeBookTemplate({ ...book('x'), backCoverTemplateId: 'back-cover', pageSequence: [{ templateId: 'p', repeat: 'auto' }] })!;
    expect(b.backCoverTemplateId).toBe('back-cover');
    expect(bookTemplatePageIds(b)).toEqual(['cover', 'back-cover', 'p']);
    expect(sanitizeBookTemplate({ ...book('x'), backCoverTemplateId: 'bad id' })!.backCoverTemplateId).toBeUndefined();
    const fromProject = bookTemplateFromProject({
      name: 'P',
      size: { width: 200, height: 200, unit: 'mm' },
      bleed: 3,
      fonts: [],
      cover: { id: 'c', templateId: 'cover', content: [] },
      backCover: { id: 'b', templateId: 'back-cover', content: [] },
      pages: [],
    });
    expect(fromProject.backCoverTemplateId).toBe('back-cover');
  });
});

describe('conflict copies', () => {
  const merged = () => {
    n = 0;
    const base = lib([page('a')], [book('x')]);
    const local = lib([page('a', 'A', 10)], [{ ...book('x', 'X'), coverTemplateId: 'a' }]);
    const remote = lib([page('a', 'A', 20)], [book('x', 'X')]);
    const result = mergeLibraries(base, local, remote, ids).library;
    // a book template that uses the page copy
    result.bookTemplates.push({ ...book('y'), coverTemplateId: 'custom-copy-1', pageSequence: [{ templateId: 'custom-copy-1', repeat: 'auto' }] });
    return result;
  };

  it('marks the copy with the id of the other version and keeps the mark through sanitizing', () => {
    const library = merged();
    expect(library.pageTemplates[1]).toMatchObject({ id: 'custom-copy-1', conflictOf: 'a' });
    expect(sanitizeLibrary(library).library).toEqual(library);
    expect(sanitizePageTemplate({ ...page('q'), conflictOf: 'q' })?.conflictOf).toBeUndefined();
    const conflicts = libraryConflicts(library);
    expect(conflicts.map((c) => [c.kind, c.original?.id, c.copy.id])).toEqual([
      ['page', 'a', 'custom-copy-1'],
      ['book', 'x', 'custom-book-copy-2'],
    ]);
    expect(conflictCopyBaseName(`A${LIBRARY_CONFLICT_SUFFIX}`)).toBe('A');
  });

  it('keeping the other version removes the copy and moves references to the original id', () => {
    const library = resolveLibraryConflict(merged(), 'page', 'custom-copy-1', 'original');
    expect(library.pageTemplates.map((t) => t.id)).toEqual(['a']);
    expect(library.pageTemplates[0]!.slots[0]!.x).toBe(20);
    const y = library.bookTemplates.find((b) => b.id === 'y')!;
    expect(bookTemplatePageIds(y)).toEqual(['a']);
  });

  it('keeping this version puts it under the original id without the suffix', () => {
    const library = resolveLibraryConflict(merged(), 'page', 'custom-copy-1', 'copy');
    expect(library.pageTemplates).toEqual([{ ...page('a', 'A', 10) }]);
    const books = resolveLibraryConflict(library, 'book', 'custom-book-copy-2', 'copy').bookTemplates;
    expect(books.map((b) => [b.id, b.name, b.coverTemplateId, b.conflictOf])).toEqual([
      ['x', 'X', 'a', undefined],
      ['y', 'y', 'a', undefined],
    ]);
    expect(libraryConflicts({ pageTemplates: library.pageTemplates, bookTemplates: books })).toEqual([]);
  });

  it('a copy whose original is gone becomes a normal template', () => {
    const library = merged();
    library.pageTemplates = library.pageTemplates.filter((t) => t.id !== 'a');
    expect(libraryConflicts(library)[0]).toMatchObject({ kind: 'page', copy: { id: 'custom-copy-1' } });
    expect(libraryConflicts(library)[0]!.original).toBeUndefined();
    const resolved = resolveLibraryConflict(library, 'page', 'custom-copy-1', 'copy');
    expect(resolved.pageTemplates).toEqual([{ ...page('custom-copy-1', 'A', 10) }]);
    expect(resolveLibraryConflict(resolved, 'page', 'custom-copy-1', 'copy')).toBe(resolved);
  });
});
