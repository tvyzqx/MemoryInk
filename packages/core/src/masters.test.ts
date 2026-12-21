import { describe, expect, it } from 'vitest';
import type { BookProject, Page, PageTemplate } from './index.js';
import { isMasterPage, masterFor, masterImageOpacity, masterTexts, type MasterPage } from './masters.js';
import { placedImageIds, updateImageState } from './image-tray.js';
import { applyMergeConflict, merge3 } from './merge.js';
import { pageBackground } from './pages.js';

const page = (id: string, extra: Partial<Page> = {}): Page => ({ id, templateId: 't', content: [], ...extra });
const all: MasterPage = { id: 'all', name: 'Alle', from: 1 };
const middle: MasterPage = { id: 'mid', name: 'Mitte', from: 2, to: 3 };
const extra: MasterPage = { id: 'extra', name: 'Extra' };

describe('masterFor', () => {
  const pages = [page('a'), page('b'), page('c', { masterId: null }), page('d', { masterId: 'extra' }), page('e', { masterId: 'gone' })];
  it('range, later master wins, own choice of the page, none', () => {
    const p = { masters: [all, middle, extra], pages };
    expect([1, 2, 3, 4, 5].map((n) => masterFor(p, n)?.id)).toEqual(['all', 'mid', undefined, 'extra', 'all']);
    expect(masterFor({ pages }, 1)).toBeUndefined();
    expect(masterFor(p, 0)).toBeUndefined();
    expect(masterFor(p, 6)).toBeUndefined();
  });
});

describe('masterTexts', () => {
  const project = { name: 'Quinns 1. Jahr' };
  const base = { project, widthMm: 210, heightMm: 297, margins: { edge: 5, gutter: 12 } };
  const number: MasterPage = { ...all, pageNumber: { position: 'bottom', align: 'outer' } };

  it('puts the number on the outer side, away from the binding', () => {
    const right = masterTexts({ ...base, master: number, pageNumber: 1 })[0]!;
    expect(right).toMatchObject({ kind: 'pageNumber', text: '1', style: { align: 'right' } });
    expect((right.x / 100) * 210).toBeCloseTo(12);
    expect(((right.x + right.width) / 100) * 210).toBeCloseTo(205);
    expect(((right.y + right.height) / 100) * 297).toBeCloseTo(292);
    expect(masterTexts({ ...base, master: number, pageNumber: 2 })[0]!.style.align).toBe('left');
    // page 1 on the left
    const left = { ...base, project: { ...project, pageSides: { page: 1, side: 'left' as const } } };
    expect(masterTexts({ ...left, master: number, pageNumber: 1 })[0]!.style.align).toBe('left');
  });

  it('title: project name or own text; same place as the number: one line', () => {
    const both: MasterPage = { ...number, bookTitle: { position: 'bottom', align: 'outer' } };
    expect(masterTexts({ ...base, master: both, pageNumber: 2 }).map((t) => t.text)).toEqual(['2  ·  Quinns 1. Jahr']);
    expect(masterTexts({ ...base, master: both, pageNumber: 3 }).map((t) => t.text)).toEqual(['Quinns 1. Jahr  ·  3']);
    const top: MasterPage = { ...number, bookTitle: { position: 'top', align: 'center', text: 'Unser Jahr' } };
    const title = masterTexts({ ...base, master: top, pageNumber: 3 })[1]!;
    expect(title).toMatchObject({ kind: 'bookTitle', text: 'Unser Jahr', style: { align: 'center' } });
    expect(title.x * 2 + title.width).toBeCloseTo(100);
  });

  it('is left out where a photo covers it, but not for empty slots', () => {
    const slots = [{ id: 'm', type: 'image' as const, x: 0, y: 0, width: 100, height: 100 }];
    const template: PageTemplate = { id: 't', name: 't', category: 'c', slots };
    const photo = page('a', { content: [{ slotId: 'm', type: 'image', imageId: 'i' }] });
    expect(masterTexts({ ...base, master: number, pageNumber: 1, page: photo, template })).toEqual([]);
    expect(masterTexts({ ...base, master: number, pageNumber: 1, page: page('a'), template })).toHaveLength(1);
    // layouts with the usual 5 % margin keep the number
    const margin = { ...template, slots: [{ ...slots[0]!, x: 5, y: 5, width: 90, height: 90 }] };
    expect(masterTexts({ ...base, master: number, pageNumber: 1, page: photo, template: margin })).toHaveLength(1);
  });
});

describe('colours, images and validation', () => {
  it('page colour > master > layout', () => {
    expect(pageBackground({ background: '#111111' }, { background: '#333333' }, { background: '#222222' })).toBe('#111111');
    expect(pageBackground({}, { background: '#333333' }, { background: '#222222' })).toBe('#222222');
    expect(pageBackground({}, { background: '#333333' }, {})).toBe('#333333');
  });

  it('the background image counts as used', () => {
    const image = { id: 'i', used: false, metadata: {} } as unknown as BookProject['images'][number];
    const p = { cover: page('cover'), pages: [page('a')], images: [image], masters: [{ ...all, backgroundImageId: 'i' }] };
    expect(placedImageIds(p, []).has('i')).toBe(true);
    const before = { ...p, masters: [all] };
    expect(updateImageState(before, p, []).images[0]!.used).toBe(true);
  });

  it('accepts complete masters and refuses broken ones', () => {
    const full = { ...all, to: 9, background: '#fff', backgroundImageId: 'i-1', backgroundFade: 70, pageNumber: { position: 'top', align: 'inner', fontSize: 9, color: '#000000' }, bookTitle: { position: 'bottom', align: 'center', text: 'x' } };
    expect(isMasterPage(full)).toBe(true);
    for (const bad of [{ from: 0 }, { background: 'red' }, { backgroundImageId: '/etc/passwd' }, { backgroundFade: 100 }, { pageNumber: { position: 'left', align: 'outer' } }, { id: '' }]) {
      expect(isMasterPage({ ...full, ...bad })).toBe(false);
    }
    expect(masterImageOpacity({ ...all, backgroundFade: 70 })).toBeCloseTo(0.3);
    expect(masterImageOpacity(all)).toBe(1);
  });
});

describe('merge', () => {
  const doc = (pages: Page[], masters: MasterPage[] = [all, extra]) =>
    ({ id: 'p', name: 'P', cover: page('cover'), pages, images: [], masters }) as unknown as BookProject;

  it('merges the choice of a page with changes of the other device', () => {
    const base = doc([page('a'), page('b')]);
    const { merged, conflicts } = merge3(base, doc([page('a', { masterId: null }), page('b')]), doc([page('a', { background: '#123456' }), page('b')]));
    expect(merged.pages[0]).toMatchObject({ masterId: null, background: '#123456' });
    expect(conflicts).toEqual([]);
    // removing the choice on the other device
    expect('masterId' in merge3(doc([page('a', { masterId: null })]), doc([page('a', { masterId: null })]), doc([page('a')])).merged.pages[0]!).toBe(false);
  });

  it('a conflict can be restored', () => {
    const { merged, conflicts } = merge3(doc([page('a')]), doc([page('a', { masterId: 'extra' })]), doc([page('a', { masterId: null })]));
    expect(merged.pages[0]!.masterId).toBe('extra');
    expect(conflicts).toMatchObject([{ unit: { kind: 'pageMaster', pageId: 'a' }, overwritten: null }]);
    expect(applyMergeConflict(merged, conflicts[0]!)!.pages[0]!.masterId).toBeNull();
  });
});
