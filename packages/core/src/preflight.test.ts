import { describe, it, expect } from 'vitest';
import {
  effectiveMargins,
  gutterSide,
  issueKey,
  partitionIgnored,
  marginViolation,
  preflightProject,
  recommendedGutterMm,
  type BookProject,
  type PageTemplate,
  type ProjectImage,
} from './index.js';

const templates: PageTemplate[] = [
  {
    id: 'pic',
    name: 'Bild + Text',
    category: 't',
    slots: [
      { id: 'img', type: 'image', x: 0, y: 0, width: 100, height: 70 },
      // 20 mm from the left/right edge on a 200 mm page, 10 mm from the bottom
      { id: 'caption', type: 'text', x: 10, y: 80, width: 80, height: 15, textStyle: { fontSize: 12 } },
    ],
  },
  {
    id: 'edge',
    name: 'Text am Rand',
    category: 't',
    // 6 mm from the left, 30 mm from the right
    slots: [{ id: 'side', type: 'text', x: 3, y: 40, width: 82, height: 10 }],
  },
];

function image(id: string, w = 3000, h = 2000, sha?: string): ProjectImage {
  return {
    id,
    used: true,
    metadata: { filename: `${id}.jpg`, path: '', width: w, height: h, fileSize: 1, mimeType: 'image/jpeg', exif: {}, sha256: sha },
  };
}

function project(pages: BookProject['pages'], images: ProjectImage[] = [image('a'), image('b')]): BookProject {
  return {
    id: 'p',
    name: 'Test',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'b',
    size: { width: 200, height: 200, unit: 'mm' },
    bleed: 3,
    fonts: [],
    images,
    cover: { id: 'cover', templateId: 'pic', content: [{ slotId: 'img', type: 'image', imageId: 'a' }, { slotId: 'caption', type: 'text', text: 'Titel' }] },
    pages,
  };
}

const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

describe('margins', () => {
  it('recommended gutter grows with binding and book thickness, layflat needs none', () => {
    expect(recommendedGutterMm({ pageCount: 40 })).toBe(9); // 5 + 3 + 0.2 × 5.2 mm
    expect(recommendedGutterMm({ pageCount: 40, coverType: 'hardcover' })).toBe(10);
    expect(recommendedGutterMm({ pageCount: 200, paperStock: '200gsm' })).toBe(15); // capped at +7
    expect(recommendedGutterMm({ pageCount: 200, pageLayout: 'spreads' })).toBe(5);
    expect(recommendedGutterMm({ pageCount: 0, edgeMm: 8 })).toBe(11);
  });

  it('settings beat the preset, the preset beats the default', () => {
    const p = project(new Array(40).fill(0).map((_, i) => ({ id: `p${i}`, templateId: 'pic', content: [] })));
    expect(effectiveMargins(p)).toMatchObject({ edge: 5, gutter: 9, source: { edge: 'default', gutter: 'calculated' } });
    expect(effectiveMargins(p, { safeMarginMm: 4, gutterMarginMm: 12 })).toMatchObject({
      edge: 4,
      gutter: 12,
      source: { edge: 'settings', gutter: 'settings' },
    });
    // invalid values are ignored
    expect(effectiveMargins(p, { safeMarginMm: -1, gutterMarginMm: NaN }).source).toEqual({ edge: 'default', gutter: 'calculated' });
  });

  it('odd pages are bound on the left, even pages on the right', () => {
    expect([1, 2, 3].map((n) => gutterSide(n))).toEqual(['left', 'right', 'left']);
    const m = { edge: 5, gutter: 10 };
    const rect = { x: 7, y: 20, width: 100, height: 10 };
    expect(marginViolation(rect, 200, 200, m, 'left')).toBe('gutter');
    expect(marginViolation(rect, 200, 200, m, 'right')).toBeNull();
    expect(marginViolation({ ...rect, x: 3 }, 200, 200, m, 'right')).toBe('edge');
    expect(marginViolation({ ...rect, y: 196 }, 200, 200, m, null)).toBe('edge');
  });
});

describe('preflightProject', () => {
  it('a clean book has no issues', () => {
    const page = (id: string, img: string) => ({
      id,
      templateId: 'pic',
      content: [{ slotId: 'img', type: 'image' as const, imageId: img }, { slotId: 'caption', type: 'text' as const, text: 'Text' }],
    });
    expect(preflightProject({ project: project([page('p1', 'b'), page('p2', 'c')], [image('a'), image('b'), image('c')]), templates, live: true })).toEqual([]);
  });

  it('text at the binding: page 1 (bound left) warns, page 2 (bound right) keeps the edge margin', () => {
    const text = { slotId: 'side', type: 'text' as const, text: 'Hallo' };
    const issues = preflightProject({
      project: project([
        { id: 'p1', templateId: 'edge', content: [text] },
        { id: 'p2', templateId: 'edge', content: [text] },
      ]),
      templates,
    });
    const gutter = issues.filter((i) => i.code === 'TEXT_IN_GUTTER');
    expect(gutter).toHaveLength(1);
    expect(gutter[0]).toMatchObject({ page: 1, pageId: 'p1', slotId: 'side' });
    expect(gutter[0]!.message).toContain('Bund');
    expect(issues.some((i) => i.page === 2)).toBe(false);
    // a smaller gutter set by the user makes page 1 fine
    expect(preflightProject({ project: project([{ id: 'p1', templateId: 'edge', content: [text] }, { id: 'p2', templateId: 'edge', content: [text] }]), templates, settings: { gutterMarginMm: 6 } })).toEqual([]);
    // a larger edge margin hits page 2 on its outer (left) side
    const strict = preflightProject({ project: project([{ id: 'p1', templateId: 'edge', content: [text] }, { id: 'p2', templateId: 'edge', content: [text] }]), templates, settings: { safeMarginMm: 7, gutterMarginMm: 6 } });
    expect(strict.map((i) => [i.code, i.page])).toEqual([['TEXT_OUTSIDE_SAFE_AREA', 2]]);
  });

  it('empty text slots (info), tiny fonts, empty image slots and missing templates', () => {
    const issues = preflightProject({
      project: project([
        { id: 'p1', templateId: 'pic', content: [{ slotId: 'caption', type: 'text', text: '  ' }] },
        { id: 'p2', templateId: 'pic', content: [{ slotId: 'img', type: 'image', imageId: 'b' }, { slotId: 'caption', type: 'text', text: 'klein', style: { fontSize: 5 } }] },
        { id: 'p3', templateId: 'gone', content: [] },
        { id: 'p4', templateId: 'pic', content: [{ slotId: 'img', type: 'image', imageId: 'b' }] },
      ]),
      templates,
      live: true,
    });
    expect(issues.find((i) => i.code === 'TEXT_EMPTY' && i.page === 1)).toMatchObject({ severity: 'info', slotId: 'caption' });
    expect(issues.find((i) => i.code === 'TEXT_TOO_SMALL')).toMatchObject({ page: 2, severity: 'warning' });
    expect(issues.find((i) => i.code === 'SLOT_EMPTY')).toMatchObject({ page: 1, slotId: 'img' });
    expect(issues.find((i) => i.code === 'TEMPLATE_MISSING')).toMatchObject({ page: 3, severity: 'error' });
    // without live: only the checks the exporter does not do itself
    const exportIssues = preflightProject({ project: project([{ id: 'p1', templateId: 'gone', content: [] }]), templates });
    expect(codes(exportIssues)).toEqual(['PAGE_COUNT_ODD']);
  });

  it('images used twice — also the same file under two ids', () => {
    const imgs = [image('a', 3000, 2000, 'f'.repeat(64)), image('b'), image('a2', 3000, 2000, 'f'.repeat(64))];
    const pic = (id: string, img: string) => ({ id, templateId: 'pic', content: [{ slotId: 'img', type: 'image' as const, imageId: img }, { slotId: 'caption', type: 'text' as const, text: 'x' }] });
    const issues = preflightProject({ project: project([pic('p1', 'b'), pic('p2', 'b'), pic('p3', 'a2'), pic('p4', 'x')], imgs), templates });
    const dup = issues.filter((i) => i.code === 'IMAGE_DUPLICATE');
    expect(dup).toHaveLength(2);
    expect(dup.map((d) => d.message)).toEqual(
      expect.arrayContaining([expect.stringContaining('Cover, Seite 3'), expect.stringContaining('Seite 1, Seite 2')]),
    );
    expect(dup.find((d) => d.imageId === 'b')).toMatchObject({ page: 2, pageId: 'p2', severity: 'warning' });
    // cover photo again inside: only a hint
    expect(dup.find((d) => d.imageId === 'a')).toMatchObject({ severity: 'info' });
  });

  it('page count: odd without preset, preset rules with preset', () => {
    const pages = (n: number) => new Array(n).fill(0).map((_, i) => ({ id: `p${i}`, templateId: 'none', content: [] }));
    expect(codes(preflightProject({ project: project(pages(3)), templates }))).toEqual(['PAGE_COUNT_ODD']);
    expect(codes(preflightProject({ project: project(pages(4)), templates }))).toEqual([]);
    expect(codes(preflightProject({ project: project(pages(3)), templates, settings: { printServiceId: 'pixum' } }))).toEqual([
      'PAGE_COUNT_MIN',
      'PAGE_COUNT_MULTIPLE',
    ]);
  });

  it('effective resolution in the live check follows the slot rotation', () => {
    // 1500 × 4500 px portrait image in a 200 × 140 mm (+ bleed) landscape slot: 188 dpi, turned 266 dpi
    const proj = project([], [image('a'), image('tall', 1500, 4500)]);
    proj.cover = { id: 'cover', templateId: 'pic', content: [{ slotId: 'img', type: 'image', imageId: 'tall' }, { slotId: 'caption', type: 'text', text: 'x' }] };
    const low = preflightProject({ project: proj, templates, live: true }).find((i) => i.code === 'IMAGE_LOW_DPI');
    expect(low?.dpi).toBe(188);
    (proj.cover.content[0] as { rotation?: number }).rotation = 90;
    expect(preflightProject({ project: proj, templates, live: true }).find((i) => i.code === 'IMAGE_LOW_DPI')).toBeUndefined();
  });
});

describe('ignorierte Hinweise', () => {
  it('Schlüssel hängt am Ort, nicht am Text (dpi-Wert oder Seitenzahl dürfen sich ändern)', () => {
    const a = { code: 'IMAGE_LOW_DPI' as const, severity: 'warning' as const, message: 'Seite 2: 120 dpi', page: 2, pageId: 'p2', slotId: 's', imageId: 'i' };
    const b = { ...a, message: 'Seite 3: 110 dpi', page: 3 };
    expect(issueKey(a)).toBe(issueKey(b));
    expect(issueKey({ ...a, slotId: 'other' })).not.toBe(issueKey(a));
    // issues without a page id (server report of the cover) use the page reference
    expect(issueKey({ code: 'SLOT_EMPTY', page: 'cover', slotId: 'x' })).toBe('SLOT_EMPTY|cover|x|');
  });

  it('teilt Hinweise in angezeigte und ignorierte', () => {
    const issues = preflightProject({
      project: project([{ id: 'p1', templateId: 'pic', content: [{ slotId: 'caption', type: 'text', text: '' }] }]),
      templates,
      live: true,
    });
    const empty = issues.find((i) => i.code === 'SLOT_EMPTY')!;
    const { shown, ignored } = partitionIgnored(issues, [issueKey(empty)]);
    expect(ignored).toEqual([empty]);
    expect(shown).toHaveLength(issues.length - 1);
    expect(partitionIgnored(issues, undefined).shown).toBe(issues);
  });
});

describe('Umschlag als eine Fläche', () => {
  const wide: PageTemplate = {
    id: 'wide',
    name: 'Panorama',
    category: 'cover-spread',
    // title near the right outer edge of the whole cover (≈ 3 mm from it)
    slots: [
      { id: 'img', type: 'image', x: 0, y: 0, width: 100, height: 100 },
      { id: 'title', type: 'text', x: 60, y: 40, width: 39.4, height: 10 },
    ],
  };

  it('prüft Ränder und Auflösung auf dem ganzen Umschlag, nicht auf einer Seite', () => {
    const p: BookProject = {
      ...project([]),
      coverSpread: true,
      images: [image('a', 3000, 1500)],
      cover: { id: 'cover', templateId: 'wide', content: [{ slotId: 'img', type: 'image', imageId: 'a' }, { slotId: 'title', type: 'text', text: 'Titel' }] },
      backCover: { id: 'back', templateId: 'pic', content: [{ slotId: 'img', type: 'image', imageId: 'zzz' }] },
    };
    const issues = preflightProject({ project: p, templates: [...templates, wide], settings: { spineWidthMm: 10 }, live: true });
    const cover = issues.filter((i) => i.page === 'cover');
    // the title is ~2.4 mm from the outer edge of the 410 mm wide cover
    expect(cover.map((i) => i.code)).toContain('TEXT_OUTSIDE_SAFE_AREA');
    // 3000 px over ~416 mm → ~183 dpi: low
    const dpi = cover.find((i) => i.code === 'IMAGE_LOW_DPI');
    expect(dpi?.dpi).toBeLessThan(200);
    expect(dpi?.dpi).toBeGreaterThan(150);
    // the kept back cover is not checked
    expect(issues.some((i) => i.pageId === 'back')).toBe(false);
    expect(cover.every((i) => i.message.startsWith('Umschlag'))).toBe(true);
  });
});
