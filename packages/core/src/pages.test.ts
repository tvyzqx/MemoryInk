import { describe, expect, it } from 'vitest';
import { allSpreads, contentBleedEdges, firstPageSide, gutterSide, pageSide, spreadFor } from './pages.js';
import { computePageGeometry } from './print.js';

const pairs = (n: number, first: 'left' | 'right') =>
  allSpreads(n, first)
    .filter((s) => s.kind === 'pages')
    .map((s) => [s.left, s.right]);

describe('page sides', () => {
  it('derives the side of page 1 from any page', () => {
    expect(firstPageSide({})).toBe('right');
    expect(firstPageSide({ pageSides: { page: 1, side: 'left' } })).toBe('left');
    // the pages before alternate backwards
    expect(firstPageSide({ pageSides: { page: 3, side: 'right' } })).toBe('right');
    expect(firstPageSide({ pageSides: { page: 2, side: 'right' } })).toBe('left');
    expect(firstPageSide({ pageSides: { page: 4, side: 'left' } })).toBe('right');
    expect(firstPageSide({ pageSides: { page: 1.5, side: 'left' } })).toBe('right');
  });

  it('page 1 on the left: 1|2, 3|4, …', () => {
    expect(pairs(4, 'left')).toEqual([[1, 2], [3, 4]]);
    expect(pairs(5, 'left')).toEqual([[1, 2], [3, 4], [5, null]]);
    expect(pairs(4, 'right')).toEqual([[null, 1], [2, 3], [4, null]]);
    expect(spreadFor(4, 5, 'left')).toEqual({ kind: 'pages', left: 3, right: 4 });
    expect(spreadFor(1, 0, 'left')).toEqual({ kind: 'pages', left: null, right: null });
    expect([1, 2].map((n) => pageSide(n, 'left'))).toEqual(['left', 'right']);
    expect([1, 2].map((n) => gutterSide(n, 'left'))).toEqual(['right', 'left']);
  });
});

describe('bleed at the binding', () => {
  it('is left out on the bound side only', () => {
    const all = { left: true, top: true, right: true, bottom: true };
    expect(contentBleedEdges({}, 1)).toEqual(all);
    expect(contentBleedEdges({ bindingBleed: false }, 1)).toEqual({ ...all, left: false });
    expect(contentBleedEdges({ bindingBleed: false }, 2)).toEqual({ ...all, right: false });
    expect(contentBleedEdges({ bindingBleed: false, pageSides: { page: 1, side: 'left' } }, 1)).toEqual({ ...all, right: false });
  });

  it('makes the PDF page one bleed narrower', () => {
    const right = computePageGeometry(210, 297, 3, false, { left: false, right: true });
    expect(right).toMatchObject({ mediaWidth: 213, mediaHeight: 303, trimBox: { x: 0, y: 3 }, bleedBox: { x: 0, width: 213 } });
    const left = computePageGeometry(210, 297, 3, true, { left: true, right: false });
    expect(left).toMatchObject({ mediaWidth: 233, trimBox: { x: 13 }, bleedBox: { x: 10, width: 213 } });
  });
});
