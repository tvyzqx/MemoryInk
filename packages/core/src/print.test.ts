import { describe, it, expect } from 'vitest';
import {
  computePageGeometry,
  computeCoverGeometry,
  calculateSpine,
  coverSpecFor,
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_PRINT_SERVICE_ID,
  NEW_PROJECT_EXPORT_SETTINGS,
  spineWidthFromModel,
  PRINT_SERVICE_PRESETS,
  type ExportSettings,
  type BookProject,
  coverGeometryFor,
  computeCoverCrop,
  coverImageTransform,
  editorCoverWindow,
  placeSlot,
  checkPageCount,
  sanitizeFilename,
  effectiveDpi,
  pixelsFor,
  CROP_MARK_SLUG_MM,
  MIN_RECOMMENDED_DPI,
  dpiLevel,
  minEffectiveDpiForPreset,
} from './index.js';

describe('computePageGeometry', () => {
  it('adds bleed on every side', () => {
    const g = computePageGeometry(210, 297, 3, false);
    expect(g.mediaWidth).toBe(216);
    expect(g.mediaHeight).toBe(303);
    expect(g.trimBox).toEqual({ x: 3, y: 3, width: 210, height: 297 });
    expect(g.bleedBox).toEqual({ x: 0, y: 0, width: 216, height: 303 });
  });

  it('adds a slug for crop marks outside the bleed', () => {
    const g = computePageGeometry(210, 210, 3, true);
    const s = CROP_MARK_SLUG_MM;
    expect(g.slug).toBe(s);
    expect(g.mediaWidth).toBe(210 + 2 * (3 + s));
    expect(g.trimBox.x).toBe(s + 3);
    expect(g.bleedBox.x).toBe(s);
  });
});

describe('placeSlot', () => {
  const area = { x: 3, y: 3, width: 200, height: 100 };

  it('converts percentages to mm', () => {
    const p = placeSlot({ type: 'image', x: 10, y: 20, width: 50, height: 50 }, area, 3);
    expect(p.designRect).toEqual({ x: 23, y: 23, width: 100, height: 50 });
    expect(p.printRect).toEqual(p.designRect);
  });

  it('extends full-bleed images into the bleed on all sides', () => {
    const p = placeSlot({ type: 'image', x: 0, y: 0, width: 100, height: 100 }, area, 3);
    expect(p.printRect).toEqual({ x: 0, y: 0, width: 206, height: 106 });
    expect(p.bleedEdges).toEqual({ left: true, top: true, right: true, bottom: true });
  });

  it('only extends edges that touch the trim', () => {
    const p = placeSlot({ type: 'image', x: 0, y: 10, width: 50, height: 90 }, area, 3);
    expect(p.bleedEdges).toEqual({ left: true, top: false, right: false, bottom: true });
    expect(p.printRect.x).toBe(0);
    expect(p.printRect.y).toBe(13);
    expect(p.printRect.width).toBe(103);
    expect(p.printRect.height).toBe(93);
  });

  it('respects disabled outer edges (e.g. spine side of the cover)', () => {
    const p = placeSlot({ type: 'image', x: 0, y: 0, width: 100, height: 100 }, area, 3, {
      left: false,
      top: true,
      right: true,
      bottom: true,
    });
    expect(p.printRect.x).toBe(3);
  });

  it('never extends text into the bleed', () => {
    const p = placeSlot({ type: 'text', x: 0, y: 0, width: 100, height: 100 }, area, 3);
    expect(p.printRect).toEqual(p.designRect);
  });
});

describe('computeCoverCrop', () => {
  const rect = { x: 0, y: 0, width: 100, height: 100 };

  it('crops a landscape image centered for a square slot', () => {
    const c = computeCoverCrop(3000, 2000, rect, rect);
    expect(c).toEqual({ left: 500, top: 0, width: 2000, height: 2000 });
  });

  it('applies zoom around the center', () => {
    const c = computeCoverCrop(2000, 2000, rect, rect, 2);
    expect(c).toEqual({ left: 500, top: 500, width: 1000, height: 1000 });
  });

  it('pan 0 / 1 selects the edges of the zoomed slack', () => {
    expect(computeCoverCrop(2000, 2000, rect, rect, 2, 0, 0)).toMatchObject({ left: 0, top: 0 });
    expect(computeCoverCrop(2000, 2000, rect, rect, 2, 1, 1)).toMatchObject({ left: 1000, top: 1000 });
  });

  it('ignores pan at zoom 1 (like the editor)', () => {
    const c = computeCoverCrop(3000, 2000, rect, rect, 1, 0, 0);
    expect(c.left).toBe(500);
  });

  it('extends the crop for bleed while keeping the design area', () => {
    const design = { x: 3, y: 3, width: 100, height: 100 };
    const print = { x: 0, y: 0, width: 106, height: 106 };
    const c = computeCoverCrop(4000, 4000, design, print, 2);
    // 20 px per mm at zoom 2 → 106 mm = 2120 px, centred on the image
    expect(c.width).toBe(2120);
    expect(c.left).toBe(940);
  });

  it('zooms in slightly if the bleed would exceed the source', () => {
    const design = { x: 3, y: 3, width: 100, height: 100 };
    const print = { x: 0, y: 0, width: 106, height: 106 };
    const c = computeCoverCrop(2000, 2000, design, print);
    expect(c.width).toBeLessThanOrEqual(2000);
    expect(c.height).toBeLessThanOrEqual(2000);
    expect(c.left).toBeGreaterThanOrEqual(0);
  });

  it('never returns a crop outside the source', () => {
    for (const pan of [0, 0.3, 1]) {
      const c = computeCoverCrop(1234, 777, rect, { x: -3, y: -3, width: 106, height: 106 }, 3, pan, 1 - pan);
      expect(c.left + c.width).toBeLessThanOrEqual(1234);
      expect(c.top + c.height).toBeLessThanOrEqual(777);
    }
  });
});

describe('computeCoverGeometry', () => {
  it('lays out back, spine and front', () => {
    const g = computeCoverGeometry({
      pageWidth: 210,
      pageHeight: 297,
      bleed: 3,
      contentPageCount: 100,
      paperStock: '115gsm',
      withCropMarks: false,
    });
    expect(g.spineWidth).toBe(13);
    expect(g.trimWidth).toBe(433);
    expect(g.backPanel.x).toBe(3);
    expect(g.spine.x).toBe(213);
    expect(g.frontPanel.x).toBe(226);
    expect(g.mediaWidth).toBe(439);
  });

  it('uses an explicit spine width when given', () => {
    const g = computeCoverGeometry({
      pageWidth: 200,
      pageHeight: 200,
      bleed: 3,
      contentPageCount: 10,
      spineWidthMm: 8.5,
      withCropMarks: false,
    });
    expect(g.spineWidth).toBe(8.5);
  });

  it('uses the wrap for hardcovers', () => {
    const g = computeCoverGeometry({
      pageWidth: 200,
      pageHeight: 200,
      bleed: 3,
      contentPageCount: 40,
      coverType: 'hardcover',
      coverWrapMm: 15,
      withCropMarks: false,
    });
    expect(g.wrap).toBe(15);
    expect(g.mediaHeight).toBe(230);
  });
});

describe('checkPageCount', () => {
  it('passes valid counts', () => {
    expect(checkPageCount(28, { minPages: 26, maxPages: 100, pageMultiple: 2 })).toEqual([]);
  });

  it('reports too few, too many and wrong multiples', () => {
    expect(checkPageCount(10, { minPages: 26 })[0]!.code).toBe('PAGE_COUNT_MIN');
    expect(checkPageCount(300, { maxPages: 200 })[0]!.severity).toBe('error');
    const m = checkPageCount(29, { pageMultiple: 4 });
    expect(m[0]!.code).toBe('PAGE_COUNT_MULTIPLE');
    expect(m[0]!.message).toContain('3 Seite');
  });
});

describe('sanitizeFilename', () => {
  it('removes path separators and reserved characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('etc-passwd');
    expect(sanitizeFilename('Urlaub: Italien/2026')).toBe('Urlaub- Italien-2026');
    expect(sanitizeFilename('Hochzeit „Anna & Ben“')).toBe('Hochzeit „Anna & Ben“');
  });

  it('falls back for empty names', () => {
    expect(sanitizeFilename('   ')).toBe('fotobuch');
    expect(sanitizeFilename('...')).toBe('fotobuch');
  });
});

describe('dpi helpers', () => {
  it('computes effective dpi and pixels', () => {
    expect(effectiveDpi(2480, 210)).toBeCloseTo(300, 0);
    expect(pixelsFor(210, 300)).toBe(2480);
  });
});

describe('effective DPI per slot (editor badge = export preflight)', () => {
  const full = { x: 0, y: 0, width: 100, height: 100, type: 'image' as const };

  it('uses the bleed-extended crop for cover fit', async () => {
    const { slotEffectiveDpi, imageDpiInRect, placeSlot } = await import('./print.js');
    // 210 mm + 2×3 mm bleed = 216 mm wide print rect; 2551 px ≈ 300 dpi over 216 mm
    const dpi = slotEffectiveDpi({ slot: full, pageWidthMm: 210, pageHeightMm: 210, bleed: 3, imageWidth: 2551, imageHeight: 2551 });
    expect(dpi).toBeCloseTo(2551 / (216 / 25.4), 0);
    const p = placeSlot(full, { x: 0, y: 0, width: 210, height: 210 }, 3);
    expect(dpi).toBe(imageDpiInRect(2551, 2551, 'cover', p.designRect, p.printRect));
  });

  it('drops with zoom', async () => {
    const { slotEffectiveDpi } = await import('./print.js');
    const base = { slot: full, pageWidthMm: 200, pageHeightMm: 200, bleed: 0, imageWidth: 4000, imageHeight: 3000 };
    const d1 = slotEffectiveDpi(base);
    const d2 = slotEffectiveDpi({ ...base, zoom: 2 });
    expect(d1).toBeCloseTo(3000 / (200 / 25.4), 0);
    expect(d2).toBeCloseTo(d1 / 2, 0);
  });

  it('handles contain and fill', async () => {
    const { slotEffectiveDpi } = await import('./print.js');
    const base = { slot: full, pageWidthMm: 254, pageHeightMm: 127, bleed: 0, imageWidth: 2000, imageHeight: 1000 };
    expect(slotEffectiveDpi({ ...base, fit: 'contain' })).toBeCloseTo(200, 5);
    expect(slotEffectiveDpi({ ...base, fit: 'fill', imageWidth: 3000 })).toBeCloseTo(200, 5);
  });

  it('does not bleed on the spine side of the cover', async () => {
    const { slotEffectiveDpi, FRONT_COVER_EDGES } = await import('./print.js');
    const base = { slot: full, pageWidthMm: 200, pageHeightMm: 200, bleed: 10, imageWidth: 3000, imageHeight: 3000 };
    const page = slotEffectiveDpi(base);
    const front = slotEffectiveDpi({ ...base, outerEdges: FRONT_COVER_EDGES });
    expect(page).toBeCloseTo(3000 / (220 / 25.4), 0);
    // 210 × 220 mm print rect (no bleed at the spine): the height limits the square crop
    expect(front).toBeCloseTo((3000 / 220) * 210 / (210 / 25.4), 0);
  });

  it('returns 0 for unknown image sizes and classifies levels', async () => {
    const { slotEffectiveDpi, dpiLevel } = await import('./print.js');
    expect(slotEffectiveDpi({ slot: full, pageWidthMm: 200, pageHeightMm: 200, bleed: 3, imageWidth: 0, imageHeight: 0 })).toBe(0);
    expect(dpiLevel(300)).toBe('ok');
    expect(dpiLevel(200)).toBe('ok');
    expect(dpiLevel(199)).toBe('warning');
    expect(dpiLevel(99)).toBe('critical');
    expect(dpiLevel(250, 300)).toBe('warning');
  });
});

describe('safety margin', () => {
  it('detects slots closer than 5 mm to the trim edge', async () => {
    const { slotInsideSafeArea, insideSafeArea } = await import('./print.js');
    // 200 mm page: 5 mm = 2.5 %
    expect(slotInsideSafeArea({ x: 2.5, y: 2.5, width: 95, height: 95 }, 200, 200)).toBe(true);
    expect(slotInsideSafeArea({ x: 2, y: 10, width: 50, height: 10 }, 200, 200)).toBe(false);
    expect(slotInsideSafeArea({ x: 10, y: 90, width: 50, height: 8 }, 200, 200)).toBe(false);
    expect(slotInsideSafeArea({ x: 2, y: 10, width: 50, height: 10 }, 200, 200, 3)).toBe(true);
    expect(insideSafeArea({ x: 15, y: 15, width: 10, height: 10 }, { x: 10, y: 10, width: 100, height: 100 })).toBe(true);
  });
});

describe('minEffectiveDpiForPreset', () => {
  it('uses the preset threshold when a print service is chosen', () => {
    expect(minEffectiveDpiForPreset('druckerei-professional')).toBe(250);
    expect(minEffectiveDpiForPreset('pixum')).toBe(200);
  });

  it('falls back to MIN_RECOMMENDED_DPI without (known) preset', () => {
    expect(minEffectiveDpiForPreset()).toBe(MIN_RECOMMENDED_DPI);
    expect(minEffectiveDpiForPreset(null)).toBe(MIN_RECOMMENDED_DPI);
    expect(minEffectiveDpiForPreset('')).toBe(MIN_RECOMMENDED_DPI);
    expect(minEffectiveDpiForPreset('unknown')).toBe(MIN_RECOMMENDED_DPI);
  });

  it('feeds dpiLevel: 220 dpi is fine without preset but a warning for the professional preset', () => {
    expect(dpiLevel(220, minEffectiveDpiForPreset())).toBe('ok');
    expect(dpiLevel(220, minEffectiveDpiForPreset('druckerei-professional'))).toBe('warning');
  });
});

describe('editor cover window = export crop', () => {
  const cases: [number, number, number, number, number, number, number][] = [
    // srcW, srcH, slotW, slotH, zoom, panX, panY
    [3000, 2000, 100, 100, 1, 0.5, 0.5],
    [3000, 2000, 100, 100, 2, 0, 1],
    [2000, 3000, 160, 90, 1.7, 0.25, 0.8],
    [1600, 800, 80, 80, 2, 0.25, 0.75],
    [4032, 3024, 200, 80, 3.2, 1, 0.1],
  ];
  it.each(cases)('%i×%i in %i×%i mm, zoom %f, pan %f/%f', (sw, sh, w, h, z, px, py) => {
    const rect = { x: 0, y: 0, width: w, height: h };
    const exp = computeCoverCrop(sw, sh, rect, rect, z, px, py);
    const ed = editorCoverWindow(sw, sh, w, h, z, px, py);
    // export rounds to whole pixels
    expect(Math.abs(ed.left - exp.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(ed.top - exp.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(ed.width - exp.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(ed.height - exp.height)).toBeLessThanOrEqual(1);
  });

  const cropCases: [number, number, number, number, number, number, number, number, number][] = [
    // srcW, srcH, slotW, slotH, zoom, panX, panY, cropX, cropY
    [3000, 2000, 100, 141, 1, 0.5, 0.5, 0, 0.5],
    [3000, 2000, 100, 141, 1, 0.5, 0.5, 1, 0.5],
    [2000, 3000, 160, 90, 1, 0.5, 0.5, 0.5, 0.1],
    [2000, 3000, 160, 90, 1.7, 0.2, 0.2, 0.2, 0.2],
    [4032, 3024, 80, 200, 3.2, 1, 1, 1, 1],
  ];
  it.each(cropCases)('%i×%i in %i×%i mm, zoom %f, pan %f/%f, crop %f/%f', (sw, sh, w, h, z, px, py, cx, cy) => {
    const rect = { x: 0, y: 0, width: w, height: h };
    const exp = computeCoverCrop(sw, sh, rect, rect, z, px, py, cx, cy);
    const ed = editorCoverWindow(sw, sh, w, h, z, px, py, cx, cy);
    for (const side of ['left', 'top', 'width', 'height'] as const) expect(Math.abs(ed[side] - exp[side])).toBeLessThanOrEqual(1);
  });

  it('crop 0 and 1 reach the edges of the image', () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    expect(computeCoverCrop(3000, 2000, rect, rect, 1, 0.5, 0.5, 0)).toEqual({ left: 0, top: 0, width: 2000, height: 2000 });
    expect(computeCoverCrop(3000, 2000, rect, rect, 1, 0.5, 0.5, 1)).toEqual({ left: 1000, top: 0, width: 2000, height: 2000 });
    const zoomed = computeCoverCrop(3000, 2000, rect, rect, 2, 1, 1, 1, 1);
    expect([zoomed.left + zoomed.width, zoomed.top + zoomed.height]).toEqual([3000, 2000]);
  });

  it('no translation without zoom, pan clamped', () => {
    expect(coverImageTransform(1, 0, 1)).toEqual({ scale: 1, translateX: 0, translateY: 0 });
    expect(coverImageTransform(2, -3, 7)).toEqual({ scale: 2, translateX: 25, translateY: -25 });
    expect(coverImageTransform(0.5).scale).toBe(1);
  });
});

describe('Standard-Vorgabe A4 hoch Hardcover (Datenblatt der Druckerei)', () => {
  const preset = PRINT_SERVICE_PRESETS.find((p) => p.id === DEFAULT_PRINT_SERVICE_ID)!;
  const cover = (pages: number, settings: Partial<ExportSettings> = NEW_PROJECT_EXPORT_SETTINGS) =>
    computeCoverGeometry({
      pageWidth: 210,
      pageHeight: 297,
      bleed: preset.bleedMm,
      contentPageCount: pages,
      ...coverSpecFor(settings, preset),
      withCropMarks: false,
    });

  it('ist die Vorgabe neuer Projekte: CMYK PDF/X-4 mit Fogra39, Hardcover, 200 g', () => {
    expect(NEW_PROJECT_EXPORT_SETTINGS).toMatchObject({
      printServiceId: DEFAULT_PRINT_SERVICE_ID,
      format: 'pdf-x4',
      pdfXConformance: 'PDF/X-4:2010',
      colorProfile: 'CMYK',
      outputConditionIdentifier: 'FOGRA39',
      coverType: 'hardcover',
      paperStock: '200gsm',
      safeMarginMm: 5,
    });
    // the export API keeps its neutral default
    expect(DEFAULT_EXPORT_SETTINGS.format).toBe('pdf');
  });

  it('Innenteil: Datenformat 216 × 303 mm, Endformat 210 × 297 mm', () => {
    const g = computePageGeometry(210, 297, preset.bleedMm, false);
    expect(g.bleedBox).toMatchObject({ width: 216, height: 303 });
    expect(g.trimBox).toMatchObject({ width: 210, height: 297 });
  });

  it('Umschlag bei 60 Seiten: Rücken 10 mm, Endformat (43 + 1) × 30,2 cm, Datenformat (46 + 1) × 33,2 cm', () => {
    const g = cover(60);
    expect(g.spineWidth).toBe(10);
    expect(g.trimWidth).toBeCloseTo(440);
    expect(g.trimHeight).toBeCloseTo(302);
    expect(g.bleedBox.width).toBeCloseTo(470);
    expect(g.bleedBox.height).toBeCloseTo(332);
    expect(g.wrap).toBe(15);
    expect(g.frontPanel).toMatchObject({ width: 215, height: 302 });
    expect(g.spine.x).toBeCloseTo(g.backPanel.x + 215);
  });

  it('Rücken passt sich der Seitenzahl an', () => {
    expect(cover(40).spineWidth).toBe(8);
    expect(cover(100).spineWidth).toBe(14);
    expect(cover(61).spineWidth).toBe(10.1);
    expect(spineWidthFromModel(preset.spine!, 60)).toBe(10);
  });

  it('manueller Rücken gewinnt; anderes Papier oder Softcover nutzt die allgemeine Rechnung ohne Deckelzugabe', () => {
    expect(cover(60, { ...NEW_PROJECT_EXPORT_SETTINGS, spineWidthMm: 12 }).spineWidth).toBe(12);
    const otherPaper = cover(60, { ...NEW_PROJECT_EXPORT_SETTINGS, paperStock: '115gsm' });
    expect(otherPaper.spineWidth).toBe(calculateSpine(60, 210, '115gsm', 'hardcover').spineWidthMm);
    // boards depend on the binding, not on the paper
    expect(otherPaper.frontPanel.width).toBe(215);
    const soft = cover(60, { ...NEW_PROJECT_EXPORT_SETTINGS, coverType: 'softcover' });
    expect(soft.frontPanel).toMatchObject({ width: 210, height: 297 });
    expect(soft.wrap).toBe(3);
  });

  it('Einschlag und Deckelzugabe sind Druckerei-Werte und pro Projekt änderbar', () => {
    const g = cover(60, { ...NEW_PROJECT_EXPORT_SETTINGS, coverWrapMm: 18, coverPanelExtraMm: 6 });
    expect(g.wrap).toBe(18);
    expect(g.frontPanel).toMatchObject({ width: 216, height: 303 });
    expect(g.bleedBox.width).toBeCloseTo(2 * 216 + 10 + 2 * 18);
  });

  it('coverGeometryFor rechnet wie der Export', () => {
    const project = {
      size: { width: 210, height: 297, unit: 'mm' },
      bleed: 3,
      pages: Array.from({ length: 60 }, () => ({})),
    } as unknown as BookProject;
    const g = coverGeometryFor(project, NEW_PROJECT_EXPORT_SETTINGS);
    expect(g.bleedBox).toMatchObject({ width: 470, height: 332 });
    // without preset: no wrap/boards of a service — the hardcover wrap falls back to the bleed
    const none = coverGeometryFor(project, { ...NEW_PROJECT_EXPORT_SETTINGS, printServiceId: '' });
    expect(none.wrap).toBe(3);
    expect(none.frontPanel.width).toBe(210);
  });
});
