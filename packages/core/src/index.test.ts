import { describe, it, expect } from 'vitest';
import {
  getImageOrientation,
  convertUnit,
  generateId,
  DEFAULT_EXPORT_SETTINGS,
  calculateSpine,
  PAPER_STOCKS,
} from './index.js';

// ============================================
// getImageOrientation
// ============================================

describe('getImageOrientation', () => {
  it('returns landscape for wide images', () => {
    expect(getImageOrientation(1920, 1080)).toBe('landscape');
    expect(getImageOrientation(4000, 3000)).toBe('landscape');
  });

  it('returns portrait for tall images', () => {
    expect(getImageOrientation(1080, 1920)).toBe('portrait');
    expect(getImageOrientation(3000, 4000)).toBe('portrait');
  });

  it('returns square for ~square images', () => {
    expect(getImageOrientation(1000, 1000)).toBe('square');
    // within 5% ratio → square
    expect(getImageOrientation(1000, 1040)).toBe('square');
    expect(getImageOrientation(1040, 1000)).toBe('square');
  });

  it('returns landscape at exactly ratio > 1.05', () => {
    // 1051 / 1000 = 1.051 → landscape
    expect(getImageOrientation(1051, 1000)).toBe('landscape');
  });

  it('returns portrait at exactly ratio < 0.95', () => {
    // 949 / 1000 = 0.949 → portrait
    expect(getImageOrientation(949, 1000)).toBe('portrait');
  });
});

// ============================================
// convertUnit
// ============================================

describe('convertUnit', () => {
  it('converts mm to cm', () => {
    expect(convertUnit(10, 'mm', 'cm')).toBeCloseTo(1);
    expect(convertUnit(210, 'mm', 'cm')).toBeCloseTo(21);
  });

  it('converts cm to mm', () => {
    expect(convertUnit(1, 'cm', 'mm')).toBeCloseTo(10);
    expect(convertUnit(21, 'cm', 'mm')).toBeCloseTo(210);
  });

  it('converts mm to inches', () => {
    expect(convertUnit(25.4, 'mm', 'in')).toBeCloseTo(1);
    expect(convertUnit(254, 'mm', 'in')).toBeCloseTo(10);
  });

  it('converts inches to mm', () => {
    expect(convertUnit(1, 'in', 'mm')).toBeCloseTo(25.4);
    expect(convertUnit(10, 'in', 'mm')).toBeCloseTo(254);
  });

  it('converts px to mm using default 300 dpi', () => {
    // 300px / 300dpi = 1 inch = 25.4mm
    expect(convertUnit(300, 'px', 'mm')).toBeCloseTo(25.4);
  });

  it('converts mm to px using default 300 dpi', () => {
    expect(convertUnit(25.4, 'mm', 'px')).toBeCloseTo(300);
  });

  it('converts px to mm with custom dpi', () => {
    // 96px / 96dpi = 1 inch = 25.4mm
    expect(convertUnit(96, 'px', 'mm', 96)).toBeCloseTo(25.4);
  });

  it('handles identity conversion (same unit)', () => {
    expect(convertUnit(42, 'mm', 'mm')).toBeCloseTo(42);
    expect(convertUnit(5, 'in', 'in')).toBeCloseTo(5);
  });
});

// ============================================
// generateId
// ============================================

describe('generateId', () => {
  it('returns a non-empty string', () => {
    expect(typeof generateId()).toBe('string');
    expect(generateId().length).toBeGreaterThan(0);
  });

  it('generates unique IDs', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateId()));
    expect(ids.size).toBe(100);
  });

  it('contains a hyphen separator', () => {
    expect(generateId()).toContain('-');
  });
});

// ============================================
// DEFAULT_EXPORT_SETTINGS
// ============================================

describe('DEFAULT_EXPORT_SETTINGS', () => {
  it('has expected defaults', () => {
    expect(DEFAULT_EXPORT_SETTINGS.format).toBe('pdf');
    expect(DEFAULT_EXPORT_SETTINGS.target).toBe('all');
    expect(DEFAULT_EXPORT_SETTINGS.dpi).toBe(300);
    expect(DEFAULT_EXPORT_SETTINGS.colorProfile).toBe('sRGB');
    expect(DEFAULT_EXPORT_SETTINGS.includeBleedMarks).toBe(true);
    // the PDF is exactly trim + bleed unless crop marks are asked for
    expect(DEFAULT_EXPORT_SETTINGS.includeCropMarks).toBe(false);
    expect(DEFAULT_EXPORT_SETTINGS.quality).toBe(95);
  });
});

// ============================================
// calculateSpine
// ============================================

describe('calculateSpine', () => {
  it('returns positive spine width for any page count', () => {
    const result = calculateSpine(0, 210);
    expect(result.spineWidthMm).toBeGreaterThanOrEqual(1);
  });

  it('spine grows with page count', () => {
    const thin = calculateSpine(50, 210);
    const thick = calculateSpine(200, 210);
    expect(thick.spineWidthMm).toBeGreaterThan(thin.spineWidthMm);
  });

  it('hardcover is thicker than softcover for same page count', () => {
    const soft = calculateSpine(100, 210, '115gsm', 'softcover');
    const hard = calculateSpine(100, 210, '115gsm', 'hardcover');
    expect(hard.spineWidthMm).toBeGreaterThan(soft.spineWidthMm);
  });

  it('heavier paper stock gives thicker spine', () => {
    const light = calculateSpine(100, 210, '90gsm');
    const heavy = calculateSpine(100, 210, '200gsm');
    expect(heavy.spineWidthMm).toBeGreaterThan(light.spineWidthMm);
  });

  it('totalCoverWidthMm = bookWidth * 2 + spineWidth', () => {
    const result = calculateSpine(100, 210);
    expect(result.totalCoverWidthMm).toBeCloseTo(210 * 2 + result.spineWidthMm, 1);
  });

  it('includes pageCount in result', () => {
    const result = calculateSpine(42, 210);
    expect(result.pageCount).toBe(42);
  });

  it('formula: 100 pages × 0.13mm/page (115gsm) = 13mm spine (softcover)', () => {
    const result = calculateSpine(100, 210, '115gsm', 'softcover');
    expect(result.spineWidthMm).toBeCloseTo(13, 1);
  });
});

// ============================================
// PAPER_STOCKS
// ============================================

describe('PAPER_STOCKS', () => {
  it('has entries with label and thicknessPerPage', () => {
    for (const [, stock] of Object.entries(PAPER_STOCKS)) {
      expect(typeof stock.label).toBe('string');
      expect(typeof stock.thicknessPerPage).toBe('number');
      expect(stock.thicknessPerPage).toBeGreaterThan(0);
    }
  });

  it('thickness increases with gsm', () => {
    expect(PAPER_STOCKS['200gsm'].thicknessPerPage).toBeGreaterThan(
      PAPER_STOCKS['90gsm'].thicknessPerPage
    );
  });
});

// ============================================
// Page addressing
// ============================================

import {
  selectionToPageIndex,
  getPageAt,
  setPageAt,
  selectionOrder,
  selectionLabel,
  COVER_PAGE_INDEX,
  BACK_COVER_PAGE_INDEX,
  type BookProject,
} from './index.js';

describe('page addressing', () => {
  const project = {
    cover: { id: 'c', templateId: 't', content: [] },
    pages: [
      { id: 'p1', templateId: 't', content: [] },
      { id: 'p2', templateId: 't', content: [] },
    ],
  } as unknown as BookProject;

  it('maps editor selections to page indices', () => {
    expect(selectionToPageIndex(0)).toBe(COVER_PAGE_INDEX);
    expect(selectionToPageIndex(-1)).toBe(BACK_COVER_PAGE_INDEX);
    expect(selectionToPageIndex(2)).toBe(1);
  });

  it('reads and replaces cover, back cover and content pages', () => {
    expect(getPageAt(project, COVER_PAGE_INDEX)?.id).toBe('c');
    expect(getPageAt(project, BACK_COVER_PAGE_INDEX)).toBeUndefined();
    const withBack = setPageAt(project, BACK_COVER_PAGE_INDEX, { id: 'b', templateId: 't', content: [] });
    expect(withBack.backCover?.id).toBe('b');
    const replaced = setPageAt(withBack, 1, { id: 'x', templateId: 't', content: [] });
    expect(replaced.pages.map((p) => p.id)).toEqual(['p1', 'x']);
    expect(project.pages[1]!.id).toBe('p2'); // immutable
    expect(setPageAt(project, 5, { id: 'y', templateId: 't', content: [] })).toBe(project);
  });

  it('lists cover, back cover, then content', () => {
    expect(selectionOrder(project)).toEqual([0, -1, 1, 2]);
  });

  it('Umschlag als eine Fläche: keine eigene Rückseite in Reihenfolge und Seitenliste', async () => {
    const { allPages } = await import('./pages.js');
    const back = { id: 'b', templateId: 't', content: [] };
    const surface = { ...project, backCover: back, coverSpread: true } as BookProject;
    expect(selectionOrder(surface)).toEqual([0, 1, 2]);
    expect(allPages(surface).map((p) => p.id)).toEqual(['c', 'p1', 'p2']);
    // switched back: the kept back cover is part of the book again
    expect(allPages({ ...surface, coverSpread: false }).map((p) => p.id)).toEqual(['c', 'b', 'p1', 'p2']);
  });

  it('bietet Umschlag-Layouts nur für den Umschlag als Fläche an', async () => {
    const { layoutsFor, isCoverSpreadTemplate } = await import('./pages.js');
    const list = [{ id: 'a', category: 'grid' }, { id: 's', category: 'cover-spread' }, { id: 't', category: 'special' }];
    expect(isCoverSpreadTemplate(list[1])).toBe(true);
    expect(layoutsFor(list, { coverSpread: true }, COVER_PAGE_INDEX).map((t) => t.id)).toEqual(['s']);
    expect(layoutsFor(list, { coverSpread: true }, 0).map((t) => t.id)).toEqual(['a', 't']);
    expect(layoutsFor(list, {}, COVER_PAGE_INDEX).map((t) => t.id)).toEqual(['a', 't']);
  });

  it('names the selection, also in a short form for narrow screens', () => {
    expect(selectionLabel(0, 8)).toBe('Cover');
    expect(selectionLabel(0, 8, false, true)).toBe('Umschlag');
    expect(selectionLabel(0, 8, true, true)).toBe('Umschlag');
    expect(selectionLabel(-1, 8, true)).toBe('Rückseite');
    expect(selectionLabel(3, 8)).toBe('Seite 3 von 8');
    expect(selectionLabel(3, 8, true)).toBe('Seite 3/8');
  });
});

describe('spreads', () => {
  it('pairs pages like a bound book', async () => {
    const { spreadFor } = await import('./pages.js');
    expect(spreadFor(0, 6)).toEqual({ kind: 'cover', left: -1, right: 0 });
    expect(spreadFor(-1, 6)).toEqual({ kind: 'cover', left: -1, right: 0 });
    expect(spreadFor(1, 6)).toEqual({ kind: 'pages', left: null, right: 1 });
    expect(spreadFor(2, 6)).toEqual({ kind: 'pages', left: 2, right: 3 });
    expect(spreadFor(3, 6)).toEqual({ kind: 'pages', left: 2, right: 3 });
    expect(spreadFor(6, 6)).toEqual({ kind: 'pages', left: 6, right: null });
    expect(spreadFor(5, 5)).toEqual({ kind: 'pages', left: 4, right: 5 });
    // out of range selections are clamped
    expect(spreadFor(9, 3)).toEqual({ kind: 'pages', left: 2, right: 3 });
    expect(spreadFor(1, 0)).toEqual({ kind: 'pages', left: null, right: null });
  });

  it('lists all spreads in reading order', async () => {
    const { allSpreads, pageSide } = await import('./pages.js');
    expect(allSpreads(4).map((s) => [s.left, s.right])).toEqual([[-1, 0], [null, 1], [2, 3], [4, null]]);
    expect(allSpreads(0)).toHaveLength(1);
    expect(pageSide(1)).toBe('right');
    expect(pageSide(2)).toBe('left');
    expect(pageSide(0)).toBe('right');
    expect(pageSide(-1)).toBe('left');
  });
});

describe('pageBackground', () => {
  it('page colour, else template colour, else white', async () => {
    const { pageBackground, isPageColor } = await import('./index.js');
    expect(pageBackground({ background: '#123456' }, { background: '#eeeeee' })).toBe('#123456');
    expect(pageBackground({}, { background: '#eeeeee' })).toBe('#eeeeee');
    expect(pageBackground(undefined, undefined)).toBe('#ffffff');
    // invalid stored values are ignored
    expect(pageBackground({ background: 'url(x)' }, { background: '#eee' })).toBe('#eee');
    expect(isPageColor('#abc')).toBe(true);
    expect(isPageColor('#abcd')).toBe(false);
    expect(isPageColor('red')).toBe(false);
  });
});
