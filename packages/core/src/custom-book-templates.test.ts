import { describe, it, expect } from 'vitest';
import type { BookProject, BookTemplate, PageTemplate } from './index.js';
import {
  BOOK_TEMPLATE_BUNDLE_FORMAT,
  availableBookTemplates,
  bookTemplateFromProject,
  bookTemplatePageIds,
  exportBookTemplateBundle,
  importBookTemplateBundle,
  newCustomBookTemplateId,
  sanitizeBookTemplate,
} from './index.js';

const book: BookTemplate = {
  id: 'custom-book-1',
  name: 'Urlaub',
  category: 'custom',
  defaultSize: { width: 210, height: 210, unit: 'mm' },
  bleed: 3,
  coverTemplateId: 'title-page',
  pageSequence: [
    { templateId: 'custom-a', repeat: 'once' },
    { templateId: 'full-bleed', repeat: 2 },
    { templateId: 'custom-a', repeat: 'auto' },
  ],
  fonts: ['Lora'],
};
const page = (id: string, x = 0): PageTemplate => ({
  id,
  name: id,
  category: 'custom',
  slots: [{ id: 's', type: 'image', x, y: 0, width: 50, height: 50 }],
});
const builtInPageIds = new Set(['title-page', 'full-bleed']);

describe('sanitizeBookTemplate', () => {
  it('keeps a valid template', () => {
    expect(sanitizeBookTemplate(book)).toEqual(book);
  });

  it('drops bad sequence entries and fields, falls back where possible', () => {
    const t = sanitizeBookTemplate({
      ...book,
      name: '  ',
      bleed: 99,
      fonts: ['Lora', 'x;}', 3],
      colorScheme: { primary: 'red' },
      pageSequence: [{ templateId: '../x', repeat: 'auto' }, { templateId: 'a', repeat: 0 }, { templateId: 'b', repeat: 2.5 }, { templateId: 'c', repeat: 9999 }],
    });
    expect(t).toMatchObject({ name: 'Eigenes Buch-Template', bleed: 3, fonts: ['Lora'], pageSequence: [{ templateId: 'c', repeat: 500 }] });
    expect(t).not.toHaveProperty('colorScheme');
  });

  it('rejects templates without id, cover or format', () => {
    expect(sanitizeBookTemplate({ ...book, id: 'a b' })).toBeNull();
    expect(sanitizeBookTemplate({ ...book, coverTemplateId: undefined })).toBeNull();
    expect(sanitizeBookTemplate({ ...book, defaultSize: { width: -1, height: 10 } })).toBeNull();
    expect(sanitizeBookTemplate('x')).toBeNull();
  });
});

describe('book template helpers', () => {
  it('new ids, used page ids, built-in templates win', () => {
    expect(newCustomBookTemplateId()).toMatch(/^custom-book-[\w-]+$/);
    expect(bookTemplatePageIds(book)).toEqual(['title-page', 'custom-a', 'full-bleed']);
    const builtIn = { ...book, id: 'travel', name: 'Reise' };
    expect(availableBookTemplates([builtIn], [{ ...builtIn, name: 'Fake' }, book]).map((b) => b.name)).toEqual(['Reise', 'Urlaub']);
  });

  it('takes format, cover and the used layouts from a project', () => {
    const project = {
      name: 'Sommer',
      size: { width: 297, height: 210, unit: 'mm' as const },
      bleed: 5,
      fonts: ['Lora'],
      cover: { id: 'c', templateId: 'title-page', content: [] },
      pages: ['text-page', 'grid', 'full', 'grid', 'text-page'].map((templateId, i) => ({ id: `p${i}`, templateId, content: [] })),
    } satisfies Pick<BookProject, 'name' | 'size' | 'bleed' | 'fonts' | 'cover' | 'pages'>;
    expect(bookTemplateFromProject(project)).toEqual({
      name: 'Sommer (Vorlage)',
      category: 'custom',
      defaultSize: { width: 297, height: 210, unit: 'mm' },
      bleed: 5,
      coverTemplateId: 'title-page',
      pageSequence: [
        { templateId: 'text-page', repeat: 'once' },
        { templateId: 'grid', repeat: 'auto' },
        { templateId: 'full', repeat: 'auto' },
        { templateId: 'text-page', repeat: 'auto' },
      ],
      fonts: ['Lora'],
    });
    expect(bookTemplateFromProject({ ...project, pages: project.pages.slice(0, 1) }).pageSequence).toEqual([
      { templateId: 'text-page', repeat: 'once' },
      { templateId: 'text-page', repeat: 'auto' },
    ]);
  });
});

describe('book template bundles', () => {
  const library = [page('custom-a'), page('custom-unused')];

  it('exports the own page templates the book uses', () => {
    const bundle = exportBookTemplateBundle(book, [...library, page('full-bleed')], builtInPageIds);
    expect(bundle.format).toBe(BOOK_TEMPLATE_BUNDLE_FORMAT);
    expect(bundle.pageTemplates.map((t) => t.id)).toEqual(['custom-a']);
  });

  it('imports into an empty library', () => {
    const bundle = JSON.parse(JSON.stringify(exportBookTemplateBundle(book, library, builtInPageIds)));
    const r = importBookTemplateBundle(bundle, { builtInPageIds, pageLibrary: [], bookIdsTaken: new Set() });
    expect(r.bookTemplate).toEqual(book);
    expect(r.pageTemplates.map((t) => t.id)).toEqual(['custom-a']);
    expect(r.missingPageTemplateIds).toEqual([]);
  });

  it('reuses identical page templates, renames clashing ones and the book', () => {
    const bundle = exportBookTemplateBundle(book, library, builtInPageIds);
    const same = importBookTemplateBundle(bundle, { builtInPageIds, pageLibrary: library, bookIdsTaken: new Set() });
    expect(same.pageTemplates).toEqual([]);
    expect(same.bookTemplate.pageSequence[0]!.templateId).toBe('custom-a');

    const clash = importBookTemplateBundle(bundle, {
      builtInPageIds,
      pageLibrary: [page('custom-a', 30)],
      bookIdsTaken: new Set([book.id]),
    });
    const newId = clash.pageTemplates[0]!.id;
    expect(newId).not.toBe('custom-a');
    expect(clash.bookTemplate.id).not.toBe(book.id);
    expect(clash.bookTemplate.pageSequence.map((s) => s.templateId)).toEqual([newId, 'full-bleed', newId]);
  });

  it('accepts a bare book template and reports missing page templates', () => {
    const r = importBookTemplateBundle(book, { builtInPageIds, pageLibrary: [], bookIdsTaken: new Set() });
    expect(r.missingPageTemplateIds).toEqual(['custom-a']);
  });

  it('rejects unusable input and newer versions', () => {
    const ctx = { builtInPageIds, pageLibrary: [], bookIdsTaken: new Set<string>() };
    expect(() => importBookTemplateBundle(null, ctx)).toThrow(/JSON-Objekt/);
    expect(() => importBookTemplateBundle({ format: BOOK_TEMPLATE_BUNDLE_FORMAT, version: 2, bookTemplate: book }, ctx)).toThrow(/neueren/);
    expect(() => importBookTemplateBundle({ id: 'x' }, ctx)).toThrow(/gültige/);
  });
});
