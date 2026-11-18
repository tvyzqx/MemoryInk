import { describe, it, expect } from 'vitest';
import { clearPending, placedImageIds, remapPageContent, updateImageState } from './image-tray.js';
import type { AnySlotContent, BookProject, Page, PageTemplate, ProjectImage, SlotType } from './index.js';

const tpl = (id: string, ...slots: [string, SlotType][]): PageTemplate => ({
  id,
  name: id,
  category: 'test',
  slots: slots.map(([sid, type]) => ({ id: sid, type, x: 0, y: 0, width: 10, height: 10 })),
});
const two = tpl('two', ['top', 'image'], ['bottom', 'image']);
const one = tpl('one', ['main', 'image'], ['caption', 'text']);
const caption = tpl('cap', ['main', 'image'], ['title', 'text']);
const templates = [two, one, caption];

const im = (slotId: string, imageId: string, extra: object = {}): AnySlotContent => ({ slotId, type: 'image', imageId, ...extra });
const tx = (slotId: string, text: string): AnySlotContent => ({ slotId, type: 'text', text });
const page = (templateId: string, ...content: AnySlotContent[]): Page => ({ id: `p-${templateId}`, templateId, content });
const img = (id: string, extra: Partial<ProjectImage> = {}): ProjectImage => ({
  id,
  used: false,
  metadata: { filename: id, path: id, width: 1, height: 1, fileSize: 1, mimeType: 'image/jpeg', exif: {} },
  ...extra,
});
type P = Pick<BookProject, 'cover' | 'backCover' | 'pages' | 'images'>;
const project = (pages: Page[], images = ['a', 'b', 'c'].map((id) => img(id))): P => ({ cover: page('one'), pages, images });
const state = (p: P) => Object.fromEntries(p.images.map((i) => [i.id, `${i.used ? 'used' : 'free'}${i.pending ? '+tray' : ''}`]));

describe('placedImageIds', () => {
  it('counts only slots the template has; unknown templates count everything', () => {
    const p = project([page('two', im('top', 'a'), im('main', 'b')), page('nope', im('x', 'c'))]);
    expect([...placedImageIds(p, templates)].sort()).toEqual(['a', 'c']);
  });
});

describe('updateImageState', () => {
  it('puts images that left the book into the tray and takes placed ones out', () => {
    const before = project([page('two', im('top', 'a'), im('bottom', 'b'))]);
    const after = project([page('two', im('top', 'c'), im('bottom', 'b'))], [img('a', { used: true }), img('b', { used: true }), img('c')]);
    const next = updateImageState(before, after, templates);
    expect(state(next)).toEqual({ a: 'free+tray', b: 'used', c: 'used' });

    // placing it again takes it out of the tray — the image it replaces goes in
    const again = updateImageState(next, { ...next, pages: [page('two', im('top', 'a'), im('bottom', 'b'))] }, templates);
    expect(state(again)).toEqual({ a: 'used', b: 'used', c: 'free+tray' });
  });

  it('keeps the tray across unrelated edits and empties it for a new layout', () => {
    const p = project([page('two', im('top', 'b'))], [img('a', { pending: true }), img('b', { used: true }), img('c')]);
    expect(state(updateImageState(p, p, templates))).toEqual({ a: 'free+tray', b: 'used', c: 'free' });
    expect(state(updateImageState(null, p, templates))).toEqual({ a: 'free', b: 'used', c: 'free' });
  });

  it('returns the same object when nothing changes', () => {
    const p = project([page('two', im('top', 'a'))], [img('a', { used: true })]);
    expect(updateImageState(p, p, templates)).toBe(p);
  });
});

describe('clearPending', () => {
  it('empties the whole tray or single images', () => {
    const p = project([], [img('a', { pending: true }), img('b', { pending: true })]);
    expect(state(clearPending(p, ['a']))).toEqual({ a: 'free', b: 'free+tray' });
    expect(state(clearPending(p))).toEqual({ a: 'free', b: 'free' });
    const none = project([]);
    expect(clearPending(none)).toBe(none);
  });
});

describe('remapPageContent', () => {
  it('fills the new slots in the order of the old template; extra images leave the page', () => {
    const p = page('two', im('bottom', 'b', { zoom: 2, rotation: 90 }), im('top', 'a', { zoom: 3 }));
    expect(remapPageContent(p, two, one)).toEqual([im('main', 'a', { zoom: 1, panX: 0.5, panY: 0.5 })]);
  });

  it('keeps content of slots with the same id and type', () => {
    const p = page('one', im('main', 'a', { zoom: 2 }), tx('caption', 'Hallo'));
    expect(remapPageContent(p, one, caption)).toEqual([im('main', 'a', { zoom: 2 }), tx('title', 'Hallo')]);
  });

  it('keeps text without a slot hidden and restores it when switching back', () => {
    const p = page('one', im('main', 'a'), tx('caption', 'Hallo'));
    const onTwo = remapPageContent(p, one, two);
    expect(onTwo).toEqual([im('top', 'a', { zoom: 1, panX: 0.5, panY: 0.5 }), tx('caption', 'Hallo')]);
    expect(remapPageContent({ ...p, templateId: 'two', content: onTwo }, two, one)).toEqual([
      tx('caption', 'Hallo'),
      im('main', 'a', { zoom: 1, panX: 0.5, panY: 0.5 }),
    ]);
  });

  it('leaves the content alone when the old template is unknown', () => {
    const p = page('nope', im('x', 'a'));
    expect(remapPageContent(p, undefined, one)).toBe(p.content);
  });
});
