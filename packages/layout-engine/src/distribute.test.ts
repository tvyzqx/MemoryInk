import { describe, it, expect } from 'vitest';
import type { ImageSlotContent, Page, PageTemplate, ProjectImage } from '@memoryink/core';
import {
  appendPagesFor,
  fillPageSlots,
  freeImageSlotCount,
  orderByTime,
  pageReferenceTime,
  reflowPages,
  relayoutPage,
} from './distribute.js';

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
const land = (id: string, date?: string) => img(id, 300, 200, date);
const port = (id: string, date?: string) => img(id, 200, 300, date);

const T = (id: string, slots: PageTemplate['slots']): PageTemplate => ({ id, name: id, category: 'x', slots });
const full = T('full', [{ id: 'm', type: 'image', x: 0, y: 0, width: 100, height: 100 }]);
const twoLand = T('two-land', [
  { id: 'a', type: 'image', x: 5, y: 5, width: 90, height: 43 },
  { id: 'b', type: 'image', x: 5, y: 52, width: 90, height: 43 },
]);
const twoPort = T('two-port', [
  { id: 'l', type: 'image', x: 5, y: 5, width: 43, height: 90 },
  { id: 'r', type: 'image', x: 52, y: 5, width: 43, height: 90 },
]);
const mixed = T('mixed', [
  { id: 'p', type: 'image', x: 5, y: 5, width: 40, height: 90 },
  { id: 'q', type: 'image', x: 50, y: 5, width: 45, height: 40 },
  { id: 's', type: 'image', x: 50, y: 50, width: 45, height: 40 },
  { id: 't', type: 'text', x: 50, y: 92, width: 45, height: 5 },
]);
const caption = T('caption', [
  { id: 'm', type: 'image', x: 0, y: 0, width: 100, height: 80 },
  { id: 'c', type: 'text', x: 0, y: 85, width: 100, height: 10 },
]);
const templates = new Map([full, twoLand, twoPort, mixed, caption].map((t) => [t.id, t]));
const size = { pageWidth: 200, pageHeight: 200 };

const pic = (slotId: string, imageId: string, extra: Partial<ImageSlotContent> = {}): ImageSlotContent => ({
  slotId,
  type: 'image',
  imageId,
  panX: 0.5,
  panY: 0.5,
  zoom: 1,
  ...extra,
});
const page = (id: string, templateId: string, content: Page['content']): Page => ({ id, templateId, content });
const ids = (content: Page['content']) =>
  Object.fromEntries(content.flatMap((c) => (c.type === 'image' ? [[c.slotId, c.imageId]] : [])));
const byId = (...images: ProjectImage[]) => new Map(images.map((i) => [i.id, i]));

describe('relayoutPage', () => {
  it('fills the new slots from the candidates, matching orientation', () => {
    const a = land('a', '2024-01-01');
    const p1 = port('p1', '2024-01-02');
    const l1 = land('l1', '2024-01-03');
    const src = page('x', 'full', [pic('m', 'a', { zoom: 2, filter: 'sepia' })]);
    const { content, usedCandidateIds } = relayoutPage(src, full, mixed, [p1, l1], byId(a, p1, l1), size);
    // portrait into the tall slot, the landscapes into the wide ones (earlier one first)
    expect(ids(content)).toEqual({ p: 'p1', q: 'a', s: 'l1' });
    expect(usedCandidateIds.sort()).toEqual(['l1', 'p1']);
    // the moved photo keeps its edits, the framing starts fresh
    const moved = content.find((c) => c.slotId === 'q') as ImageSlotContent;
    expect(moved.filter).toBe('sepia');
    expect(moved.zoom).toBe(1);
  });

  it('keeps the earliest photos when the new layout has fewer slots', () => {
    const a = land('a', '2024-01-01');
    const b = land('b', '2024-01-02');
    const c = land('c', '2024-01-03');
    const src = page('x', 'mixed', [pic('p', 'a'), pic('q', 'b'), pic('s', 'c')]);
    const { content } = relayoutPage(src, mixed, twoLand, [], byId(a, b, c), size);
    expect(ids(content)).toEqual({ a: 'a', b: 'b' });
  });

  it('prefers photos that fit the slots within a small window', () => {
    const p = port('p', '2024-01-01');
    const a = land('a', '2024-01-02');
    const b = land('b', '2024-01-03');
    const src = page('x', 'mixed', [pic('p', 'p'), pic('q', 'a'), pic('s', 'b')]);
    const { content } = relayoutPage(src, mixed, twoLand, [], byId(p, a, b), size);
    expect(ids(content)).toEqual({ a: 'a', b: 'b' });
  });

  it('keeps the framing of a photo that stays in its slot and the text', () => {
    const a = land('a');
    const src = page('x', 'caption', [pic('m', 'a', { zoom: 3 }), { slotId: 'c', type: 'text', text: 'Hallo' }]);
    const { content } = relayoutPage(src, caption, full, [], byId(a), size);
    expect((content.find((c) => c.slotId === 'm') as ImageSlotContent).zoom).toBe(3);
    // text without a slot stays hidden on the page, so switching back restores it
    expect(content.some((c) => c.type === 'text' && c.text === 'Hallo')).toBe(true);
  });

  it('treats a quarter-turned photo by its shown orientation', () => {
    const a = port('a', '2024-01-01');
    const p = port('p', '2024-01-02');
    const src = page('x', 'full', [pic('m', 'a', { rotation: 90 })]);
    const { content } = relayoutPage(src, full, mixed, [p], byId(a, p), size);
    expect(ids(content).p).toBe('p');
    expect(['q', 's']).toContain(Object.entries(ids(content)).find(([, v]) => v === 'a')![0]);
  });

  it('keeps the content as it is with an unknown old template', () => {
    const src = page('x', 'gone', [pic('m', 'a')]);
    expect(relayoutPage(src, undefined, twoLand, [land('b')], byId(land('a')), size).content).toEqual(src.content);
  });
});

describe('fillPageSlots', () => {
  it('fills only the free slots and leaves the photos in place', () => {
    const a = land('a', '2024-01-01');
    const b = land('b', '2024-01-02');
    const src = page('x', 'two-land', [pic('b', 'a', { zoom: 2 })]);
    expect(freeImageSlotCount(src, twoLand, byId(a, b))).toBe(1);
    const { content, usedCandidateIds } = fillPageSlots(src, twoLand, [b], byId(a, b), size);
    expect(ids(content)).toEqual({ a: 'b', b: 'a' });
    expect((content.find((c) => c.slotId === 'b') as ImageSlotContent).zoom).toBe(2);
    expect(usedCandidateIds).toEqual(['b']);
  });

  it('changes nothing without candidates', () => {
    const src = page('x', 'two-land', []);
    expect(fillPageSlots(src, twoLand, [], new Map(), size).content).toBe(src.content);
  });
});

describe('candidates', () => {
  it('orders photos by their distance in time to the page', () => {
    const images = [land('jan', '2024-01-01'), land('jun', '2024-06-01'), land('mar', '2024-03-01'), land('nodate')];
    const ref = new Date('2024-05-01').getTime();
    expect(orderByTime(images, ref).map((i) => i.id)).toEqual(['jun', 'mar', 'jan', 'nodate']);
    expect(orderByTime(images, undefined).map((i) => i.id)).toEqual(['jan', 'mar', 'jun', 'nodate']);
  });

  it('takes the time of the nearest page with dated photos', () => {
    const a = land('a', '2024-02-01');
    const pages = [page('1', 'full', [pic('m', 'a')]), page('2', 'two-land', [])];
    expect(pageReferenceTime(pages, 1, byId(a))).toBe(new Date('2024-02-01').getTime());
    expect(pageReferenceTime([page('1', 'full', [])], 0, byId(a))).toBeUndefined();
  });
});

describe('reflowPages', () => {
  const a = land('a', '2024-01-01');
  const b = land('b', '2024-01-02');
  const c = land('c', '2024-01-03');
  const d = land('d', '2024-01-04');
  const e = land('e', '2024-01-05');
  const images = byId(a, b, c, d, e);

  it('redistributes the photos chronologically over the layouts from the start page on', () => {
    const pages = [
      page('0', 'full', [pic('m', 'e')]),
      page('1', 'two-land', [pic('a', 'c')]),
      page('2', 'full', [pic('m', 'a')]),
      page('3', 'two-land', [pic('a', 'b'), pic('b', 'd')]),
    ];
    const out = reflowPages({ pages, start: 1, templates, imagesById: images, autoTemplates: [twoLand], ...size });
    expect(out.map((p) => p.id)).toEqual(['0', '1', '2', '3']);
    expect(out[0]).toBe(pages[0]);
    expect(ids(out[1]!.content)).toEqual({ a: 'a', b: 'b' });
    expect(ids(out[2]!.content)).toEqual({ m: 'c' });
    expect(ids(out[3]!.content)).toEqual({ a: 'd' });
  });

  it('appends pages for photos left over, including the extra ones', () => {
    const pages = [page('1', 'full', [pic('m', 'a')])];
    const out = reflowPages({ pages, start: 0, templates, imagesById: images, extraImages: [b, c], autoTemplates: [twoLand], ...size });
    expect(out).toHaveLength(2);
    expect(ids(out[0]!.content)).toEqual({ m: 'a' });
    expect(ids(out[1]!.content)).toEqual({ a: 'b', b: 'c' });
  });

  it('removes pages that end up without photos unless they hold text', () => {
    const pages = [
      page('1', 'two-land', [pic('a', 'a')]),
      page('2', 'full', [pic('m', 'b')]),
      page('3', 'caption', [pic('m', 'c'), { slotId: 'c', type: 'text', text: 'Ende' }]),
      page('4', 'full', []),
    ];
    const out = reflowPages({ pages, start: 0, templates, imagesById: images, autoTemplates: [], ...size });
    expect(out.map((p) => p.id)).toEqual(['1', '2', '3', '4']);
    expect(ids(out[0]!.content)).toEqual({ a: 'a', b: 'b' });
    expect(ids(out[1]!.content)).toEqual({ m: 'c' });
    expect(ids(out[2]!.content)).toEqual({});
    expect(out[2]!.content).toEqual([{ slotId: 'c', type: 'text', text: 'Ende' }]);

    const noText = reflowPages({ pages: pages.slice(0, 2).concat(page('5', 'full', [pic('m', 'd')])), start: 0, templates, imagesById: images, autoTemplates: [], ...size });
    expect(noText.map((p) => p.id)).toEqual(['1', '2']);
  });

  it('places a photo shown twice only once', () => {
    const pages = [page('1', 'two-land', [pic('a', 'a'), pic('b', 'a')]), page('2', 'full', [pic('m', 'b')])];
    const out = reflowPages({ pages, start: 0, templates, imagesById: images, autoTemplates: [], ...size });
    expect(out.map((p) => ids(p.content))).toEqual([{ a: 'a', b: 'b' }]);
  });

  it('keeps a photo that stays in its slot unchanged', () => {
    const own = pic('a', 'a', { zoom: 2 });
    const pages = [page('1', 'two-land', [own, pic('b', 'b')])];
    const out = reflowPages({ pages, start: 0, templates, imagesById: images, autoTemplates: [], ...size });
    expect(out[0]!.content[0]).toBe(own);
  });
});

describe('appendPagesFor', () => {
  it('lays out the photos chronologically on fitting templates', () => {
    const out = appendPagesFor([land('b', '2024-01-02'), port('x', '2024-01-03'), port('y', '2024-01-04'), land('a', '2024-01-01')], [twoLand, twoPort], size);
    expect(out.map((p) => p.templateId)).toEqual(['two-land', 'two-port']);
    expect(ids(out[0]!.content)).toEqual({ a: 'a', b: 'b' });
    expect(ids(out[1]!.content)).toEqual({ l: 'x', r: 'y' });
  });
});
