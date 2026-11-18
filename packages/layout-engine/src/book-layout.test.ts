import { describe, it, expect } from 'vitest';
import type { BookTemplate, PageTemplate, ProjectImage } from '@memoryink/core';
import { generateBookLayout, slotOrientation, sortChronologically } from './book-layout.js';

const img = (id: string, w: number, h: number, date?: string): ProjectImage => ({
  id,
  used: false,
  metadata: {
    filename: `${id}.jpg`,
    path: `/x/${id}.jpg`,
    width: w,
    height: h,
    fileSize: 1,
    mimeType: 'image/jpeg',
    exif: date ? { dateTaken: new Date(date) } : {},
  },
});

const T = (id: string, slots: PageTemplate['slots']): PageTemplate => ({ id, name: id, category: 'x', slots });
const templates = new Map<string, PageTemplate>(
  [
    T('full', [{ id: 'm', type: 'image', x: 0, y: 0, width: 100, height: 100 }]),
    T('title', [
      { id: 'i', type: 'image', x: 10, y: 10, width: 80, height: 50 },
      { id: 't', type: 'text', x: 10, y: 70, width: 80, height: 10 },
    ]),
    T('two-land', [
      { id: 'a', type: 'image', x: 5, y: 5, width: 90, height: 43 },
      { id: 'b', type: 'image', x: 5, y: 52, width: 90, height: 43 },
    ]),
    T('two-port', [
      { id: 'l', type: 'image', x: 5, y: 5, width: 43, height: 90 },
      { id: 'r', type: 'image', x: 52, y: 5, width: 43, height: 90 },
    ]),
  ].map((t) => [t.id, t]),
);

const book: BookTemplate = {
  id: 'b',
  name: 'b',
  category: 'x',
  defaultSize: { width: 210, height: 210, unit: 'mm' },
  bleed: 3,
  coverTemplateId: 'title',
  pageSequence: [
    { templateId: 'title', repeat: 'once' },
    { templateId: 'two-land', repeat: 'auto' },
    { templateId: 'two-port', repeat: 'auto' },
  ],
};

describe('slotOrientation', () => {
  it('takes the page aspect ratio into account', () => {
    const slot = { id: 's', type: 'image' as const, x: 0, y: 0, width: 50, height: 50 };
    expect(slotOrientation(slot, 200, 200)).toBe('square');
    expect(slotOrientation(slot, 297, 210)).toBe('landscape');
    expect(slotOrientation(slot, 210, 297)).toBe('portrait');
  });
});

describe('sortChronologically', () => {
  it('sorts by EXIF date, then file name (numeric)', () => {
    const sorted = sortChronologically([
      img('img10', 1, 1),
      img('b', 1, 1, '2026-07-02'),
      img('img2', 1, 1),
      img('a', 1, 1, '2026-07-01'),
    ]);
    expect(sorted.map((i) => i.id)).toEqual(['a', 'b', 'img2', 'img10']);
  });
});

describe('generateBookLayout', () => {
  const images = [
    img('l1', 3000, 2000, '2026-07-01T10:00'),
    img('l2', 3000, 2000, '2026-07-01T11:00'),
    img('p1', 2000, 3000, '2026-07-01T12:00'),
    img('p2', 2000, 3000, '2026-07-01T13:00'),
    img('l3', 4000, 3000, '2026-07-01T14:00'),
    img('l4', 3000, 2000, '2026-07-01T15:00'),
    img('p3', 2000, 3000, '2026-07-01T16:00'),
  ];

  const result = generateBookLayout({
    images,
    bookTemplate: book,
    pageTemplates: templates,
    pageWidth: 210,
    pageHeight: 210,
    title: 'Sommer 2026',
  });

  it('fills the cover with a landscape image and the title', () => {
    const img = result.cover.content.find((c) => c.type === 'image');
    const text = result.cover.content.find((c) => c.type === 'text');
    expect(img && 'imageId' in img && img.imageId).toBe('l3'); // landscape, highest resolution
    expect(text && 'text' in text && text.text).toBe('Sommer 2026');
  });

  it('places every image exactly once inside the book', () => {
    const ids = result.pages.flatMap((p) => p.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : [])));
    expect(ids.sort()).toEqual(images.map((i) => i.id).sort());
  });

  it('uses the title page first, with the title', () => {
    expect(result.pages[0]!.templateId).toBe('title');
    expect(result.pages[0]!.content.some((c) => c.type === 'text')).toBe(true);
  });

  it('matches orientations: at most one image ends up in a mismatching slot', () => {
    let mismatches = 0;
    for (const page of result.pages) {
      const isPortraitLayout = page.templateId === 'two-port';
      for (const c of page.content) {
        if (c.type !== 'image' || page.templateId === 'title') continue;
        if (c.imageId.startsWith('p') !== isPortraitLayout) mismatches++;
      }
    }
    expect(mismatches).toBeLessThanOrEqual(1);
    expect(result.pages.some((p) => p.templateId === 'two-port')).toBe(true);
    expect(result.pages.some((p) => p.templateId === 'two-land')).toBe(true);
  });

  it('handles an empty image list', () => {
    const empty = generateBookLayout({ images: [], bookTemplate: book, pageTemplates: templates, pageWidth: 1, pageHeight: 1 });
    expect(empty.pages).toEqual([]);
    expect(empty.cover.templateId).toBe('title');
  });
});
