import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { BookProject, ImageSlotContent } from '@memoryink/core';
import { hasDesignedPages, useAppStore } from './index';

function project(): BookProject {
  const img = (id: string) => ({
    id,
    used: true,
    metadata: { filename: `${id}.jpg`, path: `blob:${id}`, width: 100, height: 100, fileSize: 1, mimeType: 'image/jpeg', exif: {} },
  });
  return {
    id: 'p',
    name: 'Test',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'b',
    size: { width: 200, height: 200, unit: 'mm' },
    bleed: 3,
    fonts: [],
    images: [img('i1'), img('i2'), img('i3')],
    cover: { id: 'cover', templateId: 't', content: [{ slotId: 'a', type: 'image', imageId: 'i3' }] },
    pages: [
      {
        id: 'p1',
        templateId: 't',
        content: [
          { slotId: 'a', type: 'image', imageId: 'i1', zoom: 2, panX: 0.1, panY: 0.9, fit: 'contain' },
          { slotId: 'b', type: 'image', imageId: 'i2', zoom: 1.5, panX: 0.3, panY: 0.3 },
          { slotId: 'text', type: 'text', text: 'Hallo' },
        ],
      },
      { id: 'p2', templateId: 't', content: [] },
    ],
  };
}

const state = () => useAppStore.getState();
const slot = (pageIndex: number, slotId: string) => {
  const p = state().project!;
  const page = pageIndex === -1 ? p.cover : p.pages[pageIndex]!;
  return page.content.find((c) => c.slotId === slotId) as ImageSlotContent | undefined;
};

beforeEach(() => {
  useAppStore.setState({ project: project(), selectedPageIndex: 1 });
  // drop undo history of earlier tests
  while (state().canUndo()) state().undo();
  useAppStore.setState({ project: project(), selectedPageIndex: 1 });
});

describe('moveSlotImage', () => {
  it('swaps two images on a page, resets the framing, keeps the image settings', () => {
    state().moveSlotImage({ pageIndex: 0, slotId: 'a' }, { pageIndex: 0, slotId: 'b' });
    expect(slot(0, 'b')).toEqual({ slotId: 'b', type: 'image', imageId: 'i1', zoom: 1, panX: 0.5, panY: 0.5, fit: 'contain' });
    expect(slot(0, 'a')).toEqual({ slotId: 'a', type: 'image', imageId: 'i2', zoom: 1, panX: 0.5, panY: 0.5 });
    expect(state().project!.pages[0]!.content).toHaveLength(3);
    state().undo();
    expect(slot(0, 'a')!.imageId).toBe('i1');
  });

  it('starts with a centred framing in the new slot', () => {
    state().setSlotZoomPan(0, 'b', 1, 0, 0.5);
    expect(slot(0, 'b')!.cropX).toBe(0);
    state().moveSlotImage({ pageIndex: 0, slotId: 'b' }, { pageIndex: 1, slotId: 'a' });
    expect(slot(1, 'a')).toEqual({ slotId: 'a', type: 'image', imageId: 'i2', zoom: 1, panX: 0.5, panY: 0.5 });
    expect(slot(1, 'a')).not.toHaveProperty('cropX');
  });

  it('moves to an empty slot on another page (the source becomes empty)', () => {
    state().moveSlotImage({ pageIndex: 0, slotId: 'b' }, { pageIndex: 1, slotId: 'a' });
    expect(slot(1, 'a')!.imageId).toBe('i2');
    expect(slot(0, 'b')).toBeUndefined();
  });

  it('swaps with the cover', () => {
    state().moveSlotImage({ pageIndex: 0, slotId: 'a' }, { pageIndex: -1, slotId: 'a' });
    expect(slot(-1, 'a')!.imageId).toBe('i1');
    expect(slot(0, 'a')!.imageId).toBe('i3');
  });

  it('ignores the same slot, empty sources and text targets', () => {
    const before = state().project;
    state().moveSlotImage({ pageIndex: 0, slotId: 'a' }, { pageIndex: 0, slotId: 'a' });
    state().moveSlotImage({ pageIndex: 1, slotId: 'x' }, { pageIndex: 0, slotId: 'a' });
    state().moveSlotImage({ pageIndex: 0, slotId: 'a' }, { pageIndex: 0, slotId: 'text' });
    expect(state().project).toBe(before);
  });
});

describe('duplicatePage', () => {
  it('inserts a deep copy with a new id right after the original and selects it', () => {
    state().duplicatePage(0);
    const pages = state().project!.pages;
    expect(pages.map((p) => p.id)).toEqual(['p1', expect.any(String), 'p2']);
    expect(pages[1]!.id).not.toBe('p1');
    expect(pages[1]!.content).toEqual(pages[0]!.content);
    expect(pages[1]!.content).not.toBe(pages[0]!.content);
    expect(state().selectedPageIndex).toBe(2);
    state().undo();
    expect(state().project!.pages).toHaveLength(2);
  });
});

describe('setPageBackground', () => {
  it('sets, validates and clears the page colour', () => {
    state().setPageBackground(0, '#123456');
    expect(state().project!.pages[0]!.background).toBe('#123456');
    state().setPageBackground(0, 'url(x)');
    expect(state().project!.pages[0]!.background).toBe('#123456');
    state().setPageBackground(-1, '#abcdef');
    expect(state().project!.cover.background).toBe('#abcdef');
    state().setPageBackground(0, undefined);
    expect('background' in state().project!.pages[0]!).toBe(false);
  });

  it('picker events in quick succession form one undo step', () => {
    state().setPageBackground(1, '#111111');
    state().setPageBackground(1, '#222222');
    state().setPageBackground(1, '#333333');
    state().undo();
    expect(state().project!.pages[1]!.background).toBeUndefined();
  });
});

describe('setSlotImageEdits', () => {
  it('sets rotation, mirroring and filter; neutral values remove the fields', () => {
    state().setSlotImageEdits(0, 'b', { rotation: 90, flipX: true, filter: 'sepia' });
    expect(slot(0, 'b')).toMatchObject({ imageId: 'i2', rotation: 90, flipX: true, filter: 'sepia', zoom: 1.5 });
    state().setSlotImageEdits(0, 'b', { rotation: 0, flipX: false, filter: undefined });
    expect(Object.keys(slot(0, 'b')!).sort()).toEqual(['imageId', 'panX', 'panY', 'slotId', 'type', 'zoom']);
    state().undo();
    expect(slot(0, 'b')!.rotation).toBe(90);
  });

  it('ignores invalid values, text slots and no-ops', () => {
    const before = state().project;
    state().setSlotImageEdits(0, 'b', { rotation: 45 as never, filter: 'blur' as never });
    state().setSlotImageEdits(0, 'text', { rotation: 90 });
    state().setSlotImageEdits(0, 'a', { flipX: false });
    expect(state().project).toBe(before);
  });

  it('edits move with the image when it is dragged to another slot', () => {
    state().setSlotImageEdits(0, 'a', { rotation: 270, filter: 'grayscale' });
    state().moveSlotImage({ pageIndex: 0, slotId: 'a' }, { pageIndex: 1, slotId: 'x' });
    expect(slot(1, 'x')).toMatchObject({ imageId: 'i1', rotation: 270, filter: 'grayscale', zoom: 1 });
  });
});

describe('fit and multiple selection', () => {
  it('sets and removes the fit override', () => {
    state().setSlotImageEdits(0, 'b', { fit: 'contain' });
    expect(slot(0, 'b')!.fit).toBe('contain');
    state().setSlotImageEdits(0, 'b', { fit: undefined });
    expect(slot(0, 'b')).not.toHaveProperty('fit');
    state().setSlotImageEdits(0, 'b', { fit: 'stretch' as never });
    expect(slot(0, 'b')).not.toHaveProperty('fit');
  });

  it('edits several slots in one undo step', () => {
    state().setSlotsImageEdits(0, [
      { slotId: 'a', edits: { filter: 'sepia', rotation: 90 } },
      { slotId: 'b', edits: { filter: 'sepia', rotation: 180 } },
      { slotId: 'text', edits: { filter: 'sepia' } },
    ]);
    expect(slot(0, 'a')).toMatchObject({ filter: 'sepia', rotation: 90 });
    expect(slot(0, 'b')).toMatchObject({ filter: 'sepia', rotation: 180 });
    expect(state().project!.pages[0]!.content[2]).toEqual({ slotId: 'text', type: 'text', text: 'Hallo' });
    state().undo();
    expect(slot(0, 'a')).not.toHaveProperty('filter');
    expect(slot(0, 'b')).not.toHaveProperty('filter');
  });

  it('toggles slots in and out of the selection; a single selection or page change ends it', () => {
    useAppStore.setState({ activeSlotId: null, extraSlotIds: [] });
    state().toggleSlotSelection('a');
    expect([state().activeSlotId, state().extraSlotIds]).toEqual(['a', []]);
    state().toggleSlotSelection('b');
    state().toggleSlotSelection('c');
    expect([state().activeSlotId, state().extraSlotIds]).toEqual(['a', ['b', 'c']]);
    state().toggleSlotSelection('b');
    expect(state().extraSlotIds).toEqual(['c']);
    // removing the active slot hands over to the next one
    state().toggleSlotSelection('a');
    expect([state().activeSlotId, state().extraSlotIds]).toEqual(['c', []]);
    state().toggleSlotSelection('a');
    state().setActiveSlotId('b');
    expect([state().activeSlotId, state().extraSlotIds]).toEqual(['b', []]);
    state().toggleSlotSelection('a');
    state().setSelectedPageIndex(2);
    expect(state().extraSlotIds).toEqual([]);
  });
});

describe('setProjectBleed', () => {
  it('clamps to 0–10 mm, ignores invalid input and coalesces typing into one undo step', () => {
    state().setProjectBleed(2);
    state().setProjectBleed(2.5);
    expect(state().project!.bleed).toBe(2.5);
    state().setProjectBleed(NaN);
    expect(state().project!.bleed).toBe(2.5);
    state().setProjectBleed(25);
    expect(state().project!.bleed).toBe(10);
    state().undo();
    expect(state().project!.bleed).toBe(3);
  });
});

describe('own templates', () => {
  const own = (id: string, x = 10) => ({
    id,
    name: `Eigen ${id}`,
    category: 'custom',
    slots: [{ id: 'a', type: 'image' as const, x, y: 10, width: 50, height: 50 }],
  });

  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    // the test environment has no localStorage
    globalThis.localStorage ??= {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
    } as Storage;
    useAppStore.setState({ customTemplates: [], builtInPageTemplates: [{ id: 't', name: 'T', category: 'x', slots: [] }] });
  });

  it('lists library templates, copies them into the project when a page uses them and persists the library', () => {
    state().saveCustomTemplate(own('custom-1'));
    expect(state().pageTemplates.map((t) => t.id)).toEqual(['t', 'custom-1']);
    expect(JSON.parse(globalThis.localStorage.getItem('memoryink:templates')!)).toHaveLength(1);
    expect(state().project!.templates).toBeUndefined();

    state().changePageTemplate(1, 'custom-1');
    expect(state().project!.templates!.map((t) => t.id)).toEqual(['custom-1']);
    state().changePageTemplate(1, 't');
    expect(state().project!.templates).toBeUndefined();
    state().undo();
    expect(state().project!.templates!.map((t) => t.id)).toEqual(['custom-1']);
  });

  it('updates the project copy when the template is saved again, and applies it to a page on request', () => {
    state().saveCustomTemplate(own('custom-2'), { applyToPageIndex: 0 });
    expect(state().project!.pages[0]!.templateId).toBe('custom-2');
    state().saveCustomTemplate(own('custom-2', 30));
    expect(state().project!.templates![0]!.slots[0]!.x).toBe(30);
    expect(state().pageTemplates.find((t) => t.id === 'custom-2')!.slots[0]!.x).toBe(30);
    state().undo();
    expect(state().project!.templates![0]!.slots[0]!.x).toBe(10);
  });

  it('keeps the project copy when the template leaves the library', () => {
    state().saveCustomTemplate(own('custom-3'), { applyToPageIndex: 1 });
    state().deleteCustomTemplate('custom-3');
    expect(state().customTemplates).toEqual([]);
    expect(state().pageTemplates.map((t) => t.id)).toEqual(['t', 'custom-3']);
  });

  it('opens the template editor and returns to the previous step', () => {
    useAppStore.setState({ step: 'edit' });
    state().openTemplateEditor('custom-3');
    expect(state()).toMatchObject({ step: 'template-editor', templateEditor: { templateId: 'custom-3', returnStep: 'edit' } });
    state().closeTemplateEditor();
    expect(state()).toMatchObject({ step: 'edit', templateEditor: null });
  });
});

describe('zoom and framing in the undo history', () => {
  it('makes a continuous gesture one undo step and ignores unchanged values', () => {
    state().setSlotZoomPan(0, 'b', 1.6, 0.3, 0.3);
    state().setSlotZoomPan(0, 'b', 1.7, 0.3, 0.3);
    state().setSlotZoomPan(0, 'b', 1.7, 0.4, 0.3);
    expect(slot(0, 'b')).toMatchObject({ zoom: 1.7, panX: 0.4 });
    state().undo();
    expect(slot(0, 'b')).toMatchObject({ zoom: 1.5, panX: 0.3, panY: 0.3 });
    expect(state().canUndo()).toBe(false);
    // the framing covers the whole image, also the part "cover" cuts off
    state().setSlotZoomPan(0, 'b', 1.5, 0.3, 0.5);
    expect(slot(0, 'b')).toMatchObject({ zoom: 1.5, panX: 0.3, cropX: 0.3, panY: 0.5 });
    expect(slot(0, 'b')).not.toHaveProperty('cropY');
    state().undo();
    // unchanged values: no undo step
    state().setSlotZoomPan(0, 'b', 1.5, 0.5, 0.5);
    state().undo();
    expect(state().canUndo()).toBe(false);
  });

  it('starts a new step after another edit', () => {
    state().setSlotZoomPan(0, 'b', 2, 0.5, 0.5);
    state().setSlotText(0, 'text', 'Neu');
    state().setSlotZoomPan(0, 'b', 2.5, 0.5, 0.5);
    state().undo();
    expect(slot(0, 'b')!.zoom).toBe(2);
  });
});

describe('tray „Zum Einsetzen“', () => {
  const tpl = (id: string, ...slots: [string, 'image' | 'text'][]) => ({
    id,
    name: id,
    category: 'test',
    slots: slots.map(([sid, type]) => ({ id: sid, type, x: 0, y: 0, width: 10, height: 10 })),
  });
  const pending = () => state().project!.images.filter((i) => i.pending).map((i) => i.id);
  const used = () => state().project!.images.filter((i) => i.used).map((i) => i.id);

  beforeEach(() => {
    useAppStore.setState({ builtInPageTemplates: [tpl('t', ['a', 'image'], ['b', 'image'], ['text', 'text']), tpl('one', ['main', 'image'])] });
  });

  it('takes an image that leaves its slot into the tray until it is placed again', () => {
    state().setSlotImage(0, 'a', '');
    expect(pending()).toEqual(['i1']);
    expect(used()).toEqual(['i2', 'i3']);
    state().setSlotImage(1, 'a', 'i1');
    expect(pending()).toEqual([]);
    expect(used()).toEqual(['i1', 'i2', 'i3']);
  });

  it('a replaced image goes to the tray; undo restores the state', () => {
    state().setSlotImage(0, 'a', 'i3');
    expect(pending()).toEqual(['i1']);
    state().undo();
    expect(pending()).toEqual([]);
  });

  it('deleting a page puts its photos into the tray', () => {
    state().removePage(0);
    expect(pending()).toEqual(['i1', 'i2']);
    expect(used()).toEqual(['i3']);
  });

  it('a layout with fewer slots keeps the photos in order and puts the rest into the tray', () => {
    state().changePageTemplate(0, 'one');
    const content = state().project!.pages[0]!.content;
    expect(content.find((c) => c.slotId === 'main')).toMatchObject({ type: 'image', imageId: 'i1', zoom: 1 });
    // text without a slot stays hidden on the page
    expect(content.find((c) => c.slotId === 'text')).toMatchObject({ text: 'Hallo' });
    expect(pending()).toEqual(['i2']);
    // back to more slots: the free slot takes the photo from the tray again
    state().changePageTemplate(0, 't');
    expect(state().project!.pages[0]!.content.find((c) => c.slotId === 'a')).toMatchObject({ imageId: 'i1' });
    expect(state().project!.pages[0]!.content.find((c) => c.slotId === 'b')).toMatchObject({ imageId: 'i2' });
    expect(pending()).toEqual([]);
  });

  it('a layout with more slots takes photos not in the book, the tray first', () => {
    useAppStore.setState({
      builtInPageTemplates: [
        ...state().builtInPageTemplates,
        tpl('three', ['x', 'image'], ['y', 'image'], ['z', 'image']),
        tpl('four', ['w', 'image'], ['x', 'image'], ['y', 'image'], ['z', 'image']),
      ],
    });
    const extra = (id: string) => ({ ...state().project!.images[0]!, id, used: false, metadata: { ...state().project!.images[0]!.metadata, filename: `${id}.jpg` } });
    useAppStore.setState({ project: { ...state().project!, images: [...state().project!.images, extra('i4'), { ...extra('i5'), pending: true }] } });
    state().changePageTemplate(0, 'three');
    const onPage = () => state().project!.pages[0]!.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : [])).sort();
    expect(onPage()).toEqual(['i1', 'i2', 'i5']);
    expect(pending()).toEqual([]);
    state().changePageTemplate(0, 'four');
    expect(onPage()).toEqual(['i1', 'i2', 'i4', 'i5']);
    state().undo();
    state().undo();
    expect(onPage()).toEqual(['i1', 'i2']);
    expect(pending()).toEqual(['i5']);
  });

  it('„Zurücklegen“ empties the tray, undoable', () => {
    state().removePage(0);
    state().clearPendingImages(['i2']);
    expect(pending()).toEqual(['i1']);
    state().clearPendingImages();
    expect(pending()).toEqual([]);
    expect(used()).toEqual(['i3']);
    state().undo();
    expect(pending()).toEqual(['i1']);
  });
});

describe('distributing photos', () => {
  const tpl = (id: string, n: number) => ({
    id,
    name: id,
    category: 'test',
    slots: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, type: 'image' as const, x: i * 10, y: 0, width: 10, height: 10 })),
  });
  const img = (id: string, date: string) => ({
    id,
    used: false,
    metadata: { filename: `${id}.jpg`, path: `blob:${id}`, width: 100, height: 100, fileSize: 1, mimeType: 'image/jpeg', exif: { dateTaken: new Date(date) } },
  });
  const onPage = (i: number) => state().project!.pages[i]!.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : []));

  beforeEach(() => {
    useAppStore.setState({
      builtInPageTemplates: [tpl('one', 1), tpl('two', 2)],
      bookTemplates: [{ id: 'b', name: 'b', category: 'x', defaultSize: { width: 200, height: 200, unit: 'mm' }, bleed: 3, coverTemplateId: 'one', pageSequence: [{ templateId: 'two', repeat: 'auto' }] }],
    });
    useAppStore.setState({
      project: {
        ...state().project!,
        cover: { id: 'cover', templateId: 'one', content: [] },
        images: [img('jan', '2024-01-01'), img('feb', '2024-02-01'), img('jun', '2024-06-01'), img('jul', '2024-07-01'), img('dec', '2024-12-01')],
        pages: [
          { id: 'p1', templateId: 'two', content: [{ slotId: 's0', type: 'image', imageId: 'jan' }] },
          { id: 'p2', templateId: 'two', content: [{ slotId: 's0', type: 'image', imageId: 'jun' }] },
        ],
      },
    });
  });

  it('fills the free slots of a page with the photo closest in time', () => {
    expect(state().fillEmptySlots({ pageIndex: 1 })).toBe(1);
    expect(onPage(1)).toEqual(['jun', 'jul']);
    expect(onPage(0)).toEqual(['jan']);
    expect(state().project!.images.find((i) => i.id === 'jul')!.used).toBe(true);
  });

  it('fills the free slots of the whole book', () => {
    expect(state().fillEmptySlots('book')).toBe(2);
    expect(onPage(0)).toEqual(['jan', 'feb']);
    expect(onPage(1)).toEqual(['jun', 'jul']);
    state().undo();
    expect(onPage(0)).toEqual(['jan']);
  });

  it('reflows the photos from a page on over the existing layouts', () => {
    state().setSlotImage(0, 's1', 'jun');
    state().reflowFromPage(0);
    expect(onPage(0)).toEqual(['jan', 'jun']);
    // the second page had photos and gets none any more
    expect(state().project!.pages).toHaveLength(1);
  });

  it('appends pages for the photos not in the book', () => {
    expect(state().appendUnusedImages()).toBe(2);
    expect(state().project!.pages.map((p) => p.templateId)).toEqual(['two', 'two', 'two', 'two']);
    expect(onPage(2)).toEqual(['feb', 'jul']);
    expect(onPage(3)).toEqual(['dec']);
    expect(state().selectedPageIndex).toBe(3);
    expect(state().appendUnusedImages()).toBe(0);
  });

  it('arranges the book in chapters, keeps photo edits, dissolves them again', () => {
    const caption = {
      id: 'image-with-caption',
      name: 'Bild + Beschriftung',
      category: 'mixed',
      slots: [
        { id: 'main', type: 'image' as const, x: 0, y: 0, width: 100, height: 80 },
        { id: 'title', type: 'text' as const, x: 0, y: 85, width: 100, height: 10 },
      ],
    };
    useAppStore.setState({ builtInPageTemplates: [tpl('one', 1), tpl('two', 2), caption] });
    state().setSlotImageEdits(0, 's0', { filter: 'sepia' });
    useAppStore.setState({
      project: {
        ...state().project!,
        images: state().project!.images.map((i) => (i.id === 'feb' ? { ...i, pending: true } : i)),
        // a photo on the cover still gets its chapter
        cover: { id: 'cover', templateId: 'one', content: [{ slotId: 's0', type: 'image', imageId: 'jun' }] },
      },
    });
    // jan + jun on pages, feb in the tray; jul and dec stay out of the book
    expect(state().applyChapters('day')).toBe(3);
    const pages = state().project!.pages;
    expect(pages.map((p) => p.templateId)).toEqual(['image-with-caption', 'image-with-caption', 'image-with-caption']);
    expect(pages.map((_, i) => onPage(i))).toEqual([['jan'], ['feb'], ['jun']]);
    expect(new Set(pages.map((p) => p.chapterId)).size).toBe(3);
    expect(pages[0]!.content.find((c) => c.type === 'text')).toMatchObject({ text: 'Montag, 1. Januar 2024' });
    expect(slot(0, 'main')!.filter).toBe('sepia');
    expect(state().project!.images.find((i) => i.id === 'jul')!.used).toBe(false);

    // unused photos go to the end of the chapter nearest in time
    expect(state().appendUnusedImages()).toBe(1);
    expect(state().project!.pages.map((_, i) => onPage(i))).toEqual([['jan'], ['feb'], ['jun'], ['jul', 'dec']]);
    expect(state().project!.pages[3]!.chapterId).toBe(pages[2]!.chapterId);

    // a page added after a chapter page belongs to that chapter
    state().addPage(1, 'two');
    expect(state().project!.pages[1]!.chapterId).toBe(pages[0]!.chapterId);

    state().applyChapters(null);
    expect(state().project!.pages.some((p) => p.chapterId)).toBe(false);
    state().undo();
    state().undo();
    state().undo();
    state().undo();
    expect(state().project!.pages.map((p) => p.id)).toEqual(['p1', 'p2']);
  });
});

describe('tap to place (touch instead of drag & drop)', () => {
  const template = {
    id: 't',
    name: 'T',
    slots: [
      { id: 'a', type: 'image', x: 0, y: 0, width: 50, height: 50 },
      { id: 'b', type: 'image', x: 50, y: 0, width: 50, height: 50 },
      { id: 'text', type: 'text', x: 0, y: 50, width: 100, height: 50 },
    ],
  } as unknown as NonNullable<ReturnType<typeof state>['pageTemplates'][number]>;

  beforeEach(() => {
    useAppStore.setState({ pageTemplates: [template], activeSlotId: null, extraSlotIds: [], placing: null });
  });

  it('places a picked photo into the tapped slot of any page', () => {
    expect(state().pickImage('i3')).toBe(false);
    expect(state().placing).toEqual({ kind: 'image', imageId: 'i3' });
    state().placeInto(1, 'a');
    expect(slot(1, 'a')!.imageId).toBe('i3');
    expect(state().placing).toBeNull();
    // on to the next empty slot: the next photo must not replace this one
    expect(state().activeSlotId).toBe('b');
  });

  it('fills one empty slot after the other, then nothing is selected', () => {
    useAppStore.setState({ selectedPageIndex: 2, activeSlotId: 'b' });
    expect(state().pickImage('i1')).toBe(true);
    expect(state().activeSlotId).toBe('a');
    expect(state().pickImage('i2')).toBe(true);
    expect(state().activeSlotId).toBeNull();
    expect([slot(1, 'a')!.imageId, slot(1, 'b')!.imageId]).toEqual(['i2', 'i1']);
    expect(state().pickImage('i3')).toBe(false);
  });

  it('keeps the slot selected when its photo is replaced', () => {
    useAppStore.setState({ activeSlotId: 'a' });
    state().pickImage('i2');
    state().pickImage('i3');
    expect(state().activeSlotId).toBe('a');
    expect(slot(0, 'a')!.imageId).toBe('i3');
  });

  it('puts the photo straight into the selected image slot', () => {
    useAppStore.setState({ activeSlotId: 'b' });
    expect(state().pickImage('i3')).toBe(true);
    expect(slot(0, 'b')!.imageId).toBe('i3');
    expect(state().placing).toBeNull();
  });

  it('waits for a slot when a text slot or several slots are selected', () => {
    useAppStore.setState({ activeSlotId: 'text' });
    expect(state().pickImage('i3')).toBe(false);
    useAppStore.setState({ activeSlotId: 'a', extraSlotIds: ['b'] });
    expect(state().pickImage('i3')).toBe(false);
    expect(slot(0, 'a')!.imageId).toBe('i1');
  });

  it('moves or swaps the image of a slot', () => {
    state().setPlacing({ kind: 'slot', pageIndex: 0, slotId: 'a' });
    state().placeInto(1, 'a');
    expect(slot(1, 'a')!.imageId).toBe('i1');
    expect(slot(0, 'a')).toBeUndefined();
  });

  it('does nothing without a picked photo; leaving the editor cancels', () => {
    state().placeInto(0, 'a');
    expect(slot(0, 'a')!.imageId).toBe('i1');
    state().setPlacing({ kind: 'image', imageId: 'i3' });
    state().setStep('export');
    expect(state().placing).toBeNull();
    state().setStep('edit');
  });
});

describe('navigatePage', () => {
  it('walks cover → back cover → pages and stops at the ends', () => {
    useAppStore.setState({ selectedPageIndex: 0, activeSlotId: 'a' });
    expect(state().navigatePage(-1)).toBe(false);
    expect(state().navigatePage(1)).toBe(true);
    // the back cover is created on the way
    expect(state().selectedPageIndex).toBe(-1);
    expect(state().project!.backCover).toBeDefined();
    expect(state().activeSlotId).toBeNull();
    state().navigatePage(1);
    state().navigatePage(1);
    expect(state().selectedPageIndex).toBe(2);
    expect(state().navigatePage(1)).toBe(false);
  });
});

describe('placing photos on cover, back cover and texts', () => {
  const slots = [
    { id: 'a', type: 'image', x: 0, y: 0, width: 100, height: 100 },
    { id: 'text', type: 'text', x: 10, y: 10, width: 50, height: 10 },
  ];
  beforeEach(() => {
    const templates = ['t', 'back-cover'].map((id) => ({ id, name: id, category: 'c', slots })) as never;
    useAppStore.setState({ pageTemplates: templates, builtInPageTemplates: templates, activeSlotId: null, extraSlotIds: [], placing: null });
  });

  it('a photo dropped on a text goes into the image below and keeps the text', () => {
    expect(state().dropPhoto({ kind: 'image', imageId: 'i2' }, 0, 'text')).toBe(true);
    expect(slot(0, 'a')!.imageId).toBe('i2');
    expect(state().project!.pages[0]!.content.find((c) => c.slotId === 'text')).toMatchObject({ text: 'Hallo' });
    // never as an invisible photo in the text slot
    state().setSlotImage(0, 'text', 'i1');
    expect(state().project!.pages[0]!.content.find((c) => c.slotId === 'text')).toMatchObject({ type: 'text' });
  });

  it('creates the back cover for a photo', () => {
    state().setPlacing({ kind: 'image', imageId: 'i2' });
    state().placeInto(-2, null);
    expect(state().project!.backCover!.content).toMatchObject([{ slotId: 'a', imageId: 'i2' }]);
    expect(state().placing).toBeNull();
  });

  it('the cover photo goes to the tray even if a page shows it too', () => {
    state().setSlotImage(1, 'a', 'i3');
    state().setSlotImage(-1, 'a', '');
    expect(state().project!.images.find((i) => i.id === 'i3')).toMatchObject({ used: true, pending: true });
    state().setSlotImage(-1, 'a', 'i3');
    expect(state().project!.images.find((i) => i.id === 'i3')!.pending).toBeUndefined();
  });
});

describe('selection and chapters when pages move', () => {
  const setPages = (...pages: [string, string?][]) =>
    useAppStore.setState({
      project: { ...project(), pages: pages.map(([id, chapterId]) => ({ id, templateId: 't', content: [], ...(chapterId && { chapterId }) })) },
    });
  const order = () => state().project!.pages.map((p) => `${p.id}${p.chapterId ? `:${p.chapterId}` : ''}`);

  it('deleting keeps the selected page selected, or selects the one that moved up', () => {
    setPages(['a'], ['b'], ['c']);
    useAppStore.setState({ selectedPageIndex: 3 });
    state().removePage(0);
    expect(state().selectedPageIndex).toBe(2); // still c
    state().removePage(1);
    expect(state().selectedPageIndex).toBe(1); // last page: b
    state().removePage(0);
    expect(state().selectedPageIndex).toBe(0); // no page left: cover
  });

  it('a moved page is selected and joins the chapter it lands in', () => {
    setPages(['a'], ['b', 'x'], ['c', 'x'], ['d', 'y'], ['e', 'y']);
    state().movePage(0, 2);
    expect(order()).toEqual(['b:x', 'c:x', 'a:x', 'd:y', 'e:y']);
    expect(state().selectedPageIndex).toBe(3);
    state().movePage(4, 3);
    expect(order()).toEqual(['b:x', 'c:x', 'a:x', 'e:y', 'd:y']);
    state().movePage(1, 0);
    expect(order()).toEqual(['c:x', 'b:x', 'a:x', 'e:y', 'd:y']);
  });
});

describe('master pages', () => {
  it('first master for all pages, further ones only where chosen; delete and undo', () => {
    const first = state().addMaster()!;
    const second = state().addMaster()!;
    expect(state().project!.masters!.map((m) => m.from)).toEqual([1, undefined]);
    state().setPageMaster(1, second);
    state().setPageMaster(0, null);
    expect(state().project!.pages.map((p) => p.masterId)).toEqual([null, second]);
    state().deleteMaster(second);
    expect('masterId' in state().project!.pages[1]!).toBe(false);
    state().deleteMaster(first);
    expect('masters' in state().project!).toBe(false);
    state().undo();
    expect(state().project!.masters!.map((m) => m.id)).toEqual([first]);
  });

  it('removed fields are gone, a removed photo leaves the background', () => {
    const id = state().addMaster()!;
    state().updateMaster(id, { backgroundImageId: 'i1', pageNumber: undefined });
    expect(state().project!.masters![0]).toEqual({ id, name: 'Master 1', from: 1, backgroundImageId: 'i1' });
    state().removeImages(['i1']);
    expect(state().project!.masters![0]).toEqual({ id, name: 'Master 1', from: 1 });
  });
});

describe('undo shows the page it changed', () => {
  it('goes to the changed page, stays when the current one changed', () => {
    state().setSlotImage(1, 'a', 'i1');
    useAppStore.setState({ selectedPageIndex: 0, activeSlotId: 'a' });
    state().undo();
    expect(state().selectedPageIndex).toBe(2);
    expect(state().activeSlotId).toBeNull();
    state().redo();
    expect(state().selectedPageIndex).toBe(2);
    useAppStore.setState({ activeSlotId: 'a' });
    state().undo();
    expect(state().activeSlotId).toBe('a');
  });

  it('never leaves a page selected that is gone', () => {
    state().addPage(2, 't');
    useAppStore.setState({ selectedPageIndex: 3 });
    state().undo();
    expect(state().selectedPageIndex).toBe(2);
    state().ensureBackCover();
    useAppStore.setState({ selectedPageIndex: -1 });
    state().undo();
    expect(state().selectedPageIndex).toBe(0);
  });

  it('stays on the page when only book settings changed', () => {
    state().setProjectBleed(5);
    state().undo();
    expect(state().selectedPageIndex).toBe(1);
  });
});

describe('applyGeneratedLayout', () => {
  const layout = () => ({
    bookTemplateId: 'other',
    size: { width: 300, height: 200, unit: 'mm' as const },
    bleed: 3,
    fonts: [],
    cover: { id: 'c2', templateId: 't', content: [] },
    backCover: undefined,
    pages: [{ id: 'n1', templateId: 't', content: [{ slotId: 'a', type: 'image' as const, imageId: 'i2' }] }],
    usedImageIds: ['i2'],
  });

  it('is one undo step that brings the whole designed book back', () => {
    const before = structuredClone(state().project!);
    expect(hasDesignedPages(state().project!)).toBe(true);
    state().applyGeneratedLayout(layout());
    expect(state().project!.pages.map((p) => p.id)).toEqual(['n1']);
    expect(state().project!.images.map((i) => i.used)).toEqual([false, true, false]);
    state().undo();
    expect(state().project!.pages).toEqual(before.pages);
    expect(state().project!.cover).toEqual(before.cover);
    expect(state().project!.size).toEqual(before.size);
  });

  it('counts as designed only after an edit', () => {
    state().applyGeneratedLayout(layout());
    expect(hasDesignedPages(state().project!)).toBe(false);
    state().setSlotImage(0, 'a', 'i1');
    expect(hasDesignedPages(state().project!)).toBe(true);
  });
});
