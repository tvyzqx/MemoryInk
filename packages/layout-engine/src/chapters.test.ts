import { describe, it, expect } from 'vitest';
import type { Page, PageTemplate, ProjectImage } from '@memoryink/core';
import { dateRangeTitle, dayTitle, distanceKm, groupIntoChapters, layoutChapterPages } from './chapters.js';
import { chapterRuns, insertPagesFor, reflowPages } from './distribute.js';
import { generateBookLayout } from './book-layout.js';

const img = (id: string, date?: string, gps?: [number, number], w = 300, h = 200): ProjectImage => ({
  id,
  used: false,
  metadata: {
    filename: `${id}.jpg`,
    path: `/x/${id}.jpg`,
    width: w,
    height: h,
    fileSize: 1,
    mimeType: 'image/jpeg',
    exif: {
      ...(date && { dateTaken: new Date(date) }),
      ...(gps && { gps: { latitude: gps[0], longitude: gps[1] } }),
    },
  },
});

const T = (id: string, slots: PageTemplate['slots']): PageTemplate => ({ id, name: id, category: 'x', slots });
const full = T('full', [{ id: 'm', type: 'image', x: 0, y: 0, width: 100, height: 100 }]);
const two = T('two', [
  { id: 'a', type: 'image', x: 5, y: 5, width: 90, height: 43 },
  { id: 'b', type: 'image', x: 5, y: 52, width: 90, height: 43 },
]);
const opener = T('image-with-caption', [
  { id: 'main', type: 'image', x: 8, y: 8, width: 84, height: 62 },
  { id: 'title', type: 'text', x: 8, y: 74, width: 84, height: 8 },
  { id: 'desc', type: 'text', x: 8, y: 83, width: 84, height: 10 },
]);
const templates = new Map([full, two, opener].map((t) => [t.id, t]));
const size = { pageWidth: 200, pageHeight: 200 };
const ids = (p: Page) => p.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : []));
const text = (p: Page) => p.content.flatMap((c) => (c.type === 'text' ? [c.text] : []));

const BERLIN: [number, number] = [52.52, 13.405];
const BRANDENBURG: [number, number] = [52.41, 12.55]; // Brandenburg an der Havel, ~60 km from Berlin
const SPANDAU: [number, number] = [52.535, 13.2]; // ~14 km from Berlin centre

describe('titles', () => {
  it('formats days and ranges in German', () => {
    expect(dayTitle(new Date(2025, 6, 12))).toBe('Samstag, 12. Juli 2025');
    expect(dateRangeTitle(new Date(2025, 6, 12, 9), new Date(2025, 6, 12, 18))).toBe('12. Juli 2025');
    expect(dateRangeTitle(new Date(2025, 6, 12), new Date(2025, 6, 14))).toBe('12.–14. Juli 2025');
    expect(dateRangeTitle(new Date(2025, 5, 30), new Date(2025, 6, 2))).toBe('30. Juni – 2. Juli 2025');
    expect(dateRangeTitle(new Date(2024, 11, 30), new Date(2025, 0, 2))).toBe('30. Dezember 2024 – 2. Januar 2025');
  });

  it('measures distances', () => {
    expect(distanceKm({ latitude: BERLIN[0], longitude: BERLIN[1] }, { latitude: BRANDENBURG[0], longitude: BRANDENBURG[1] })).toBeGreaterThan(25);
    expect(distanceKm({ latitude: BERLIN[0], longitude: BERLIN[1] }, { latitude: SPANDAU[0], longitude: SPANDAU[1] })).toBeLessThan(25);
  });
});

describe('groupIntoChapters', () => {
  it('groups by calendar day, chronologically, undated photos last', () => {
    const chapters = groupIntoChapters(
      [img('c', '2025-07-13T10:00:00'), img('x'), img('a', '2025-07-12T09:00:00'), img('b', '2025-07-12T23:30:00')],
      'day',
    );
    expect(chapters.map((c) => c.images.map((i) => i.id))).toEqual([['a', 'b'], ['c'], ['x']]);
    expect(chapters.map((c) => c.title)).toEqual(['Samstag, 12. Juli 2025', 'Sonntag, 13. Juli 2025', 'Weitere Fotos']);
    expect(new Set(chapters.map((c) => c.id)).size).toBe(3);
  });

  it('starts a new place chapter beyond the distance; photos without GPS stay in the current one', () => {
    const chapters = groupIntoChapters(
      [
        img('a', '2025-07-12T09:00:00', BERLIN),
        img('b', '2025-07-12T10:00:00'),
        img('c', '2025-07-13T10:00:00', SPANDAU),
        img('d', '2025-07-14T10:00:00', BRANDENBURG),
        img('e', '2025-07-15T10:00:00', BRANDENBURG),
        img('f', '2025-07-16T10:00:00', BERLIN),
      ],
      'place',
    );
    expect(chapters.map((c) => c.images.map((i) => i.id))).toEqual([['a', 'b', 'c'], ['d', 'e'], ['f']]);
    expect(chapters.map((c) => c.title)).toEqual(['12.–13. Juli 2025', '14.–15. Juli 2025', '16. Juli 2025']);
  });

  it('gives one chapter if no photo has GPS', () => {
    const chapters = groupIntoChapters([img('a', '2025-07-12T09:00:00'), img('b', '2025-08-12T09:00:00')], 'place');
    expect(chapters).toHaveLength(1);
  });
});

describe('layoutChapterPages', () => {
  it('opens each chapter with the title page and never mixes chapters', () => {
    const chapters = groupIntoChapters(
      [
        img('a', '2025-07-12T09:00:00'),
        img('b', '2025-07-12T10:00:00'),
        img('c', '2025-07-12T11:00:00'),
        img('d', '2025-07-13T09:00:00'),
      ],
      'day',
    );
    const pages = layoutChapterPages(chapters, opener, [two], 200, 200);
    expect(pages.map((p) => p.templateId)).toEqual(['image-with-caption', 'two', 'image-with-caption']);
    expect(pages.map(ids)).toEqual([['a'], ['b', 'c'], ['d']]);
    expect(text(pages[0]!)).toEqual(['Samstag, 12. Juli 2025']);
    expect(pages.map((p) => p.chapterId)).toEqual([chapters[0]!.id, chapters[0]!.id, chapters[1]!.id]);
  });

  it('prefers a photo fitting the opening slot', () => {
    const [chapter] = groupIntoChapters(
      [img('p', '2025-07-12T09:00:00', undefined, 200, 300), img('l', '2025-07-12T10:00:00')],
      'day',
    );
    const pages = layoutChapterPages([chapter!], opener, [full], 200, 200);
    expect(ids(pages[0]!)).toEqual(['l']);
    expect(ids(pages[1]!)).toEqual(['p']);
  });

  it('only starts a new page without an opening template', () => {
    const chapters = groupIntoChapters([img('a', '2025-07-12T09:00:00'), img('b', '2025-07-13T09:00:00')], 'day');
    const pages = layoutChapterPages(chapters, undefined, [two], 200, 200);
    expect(pages.map(ids)).toEqual([['a'], ['b']]);
  });
});

describe('generateBookLayout with chapters', () => {
  it('lays out the auto part in chapters', () => {
    const out = generateBookLayout({
      images: [img('a', '2025-07-12T09:00:00'), img('b', '2025-07-12T10:00:00'), img('c', '2025-07-13T09:00:00')],
      bookTemplate: {
        id: 'b',
        name: 'b',
        category: 'x',
        defaultSize: { width: 200, height: 200, unit: 'mm' },
        bleed: 3,
        coverTemplateId: 'full',
        pageSequence: [{ templateId: 'two', repeat: 'auto' }],
      },
      pageTemplates: templates,
      pageWidth: 200,
      pageHeight: 200,
      title: 'Urlaub',
      chapters: 'day',
    });
    expect(out.pages.map((p) => p.templateId)).toEqual(['image-with-caption', 'two', 'image-with-caption']);
    expect(out.pages.map(ids)).toEqual([['a'], ['b'], ['c']]);
    expect(text(out.pages[0]!)).toEqual(['Samstag, 12. Juli 2025']);
    expect(out.usedImageIds.sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('distributing with chapters', () => {
  const images = [
    img('a', '2025-07-12T09:00:00'),
    img('b', '2025-07-12T10:00:00'),
    img('c', '2025-07-12T11:00:00'),
    img('d', '2025-07-13T09:00:00'),
    img('e', '2025-07-13T10:00:00'),
  ];
  const imagesById = new Map(images.map((i) => [i.id, i]));
  const p = (id: string, templateId: string, chapterId: string | undefined, content: Page['content']): Page => ({
    id,
    templateId,
    content,
    ...(chapterId && { chapterId }),
  });
  const pic = (slotId: string, imageId: string) => ({ slotId, type: 'image' as const, imageId, panX: 0.5, panY: 0.5, zoom: 1 });

  it('splits pages into runs', () => {
    const pages = [p('t', 'full', undefined, []), p('1', 'full', 'x', []), p('2', 'full', 'x', []), p('3', 'full', 'y', [])];
    expect(chapterRuns(pages).map((r) => r.map((pg) => pg.id))).toEqual([['t'], ['1', '2'], ['3']]);
  });

  it('reflows each chapter on its own and adds pages at the end of the chapter', () => {
    const pages = [
      p('1', 'full', 'x', [pic('m', 'a')]),
      p('2', 'full', 'x', [pic('m', 'c')]),
      p('3', 'full', 'y', [pic('m', 'd')]),
    ];
    const out = reflowPages({
      pages,
      start: 0,
      templates,
      imagesById,
      extraImages: [imagesById.get('b')!, imagesById.get('e')!],
      autoTemplates: [full],
      ...size,
    });
    expect(out.map(ids)).toEqual([['a'], ['b'], ['c'], ['d'], ['e']]);
    expect(out.map((pg) => pg.chapterId)).toEqual(['x', 'x', 'x', 'y', 'y']);
  });

  it('inserts pages for unused photos into the nearest chapter', () => {
    const pages = [
      p('t', 'full', undefined, []),
      p('1', 'full', 'x', [pic('m', 'a')]),
      p('3', 'full', 'y', [pic('m', 'd')]),
    ];
    const { pages: out, firstNew } = insertPagesFor(pages, [imagesById.get('b')!, imagesById.get('e')!], templates, imagesById, [full], size);
    expect(out.map(ids)).toEqual([[], ['a'], ['b'], ['d'], ['e']]);
    expect(out.map((pg) => pg.chapterId)).toEqual([undefined, 'x', 'x', 'y', 'y']);
    expect(firstNew).toBe(2);
  });

  it('appends at the end without chapters', () => {
    const pages = [p('1', 'full', undefined, [pic('m', 'a')])];
    const { pages: out, firstNew } = insertPagesFor(pages, [imagesById.get('b')!], templates, imagesById, [full], size);
    expect(out.map(ids)).toEqual([['a'], ['b']]);
    expect(firstNew).toBe(1);
  });
});
