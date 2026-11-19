// ============================================
// Preflight checks that need no rendering — shared by the exporter and the live check in the UI
// ============================================

import {
  coverGeometryFor,
  PAPER_STOCKS,
  PRINT_SERVICE_PRESETS,
  rotatedSize,
  type BookProject,
  type ExportSettings,
  type ImageSlotContent,
  type Page,
  type PageTemplate,
  type PaperStock,
  type PrintServicePreset,
  type TextSlotContent,
} from './index.js';
import {
  BACK_COVER_EDGES,
  FRONT_COVER_EDGES,
  CRITICAL_DPI,
  MIN_RECOMMENDED_DPI,
  SAFE_MARGIN_MM,
  checkPageCount,
  sizeToMm,
  slotEffectiveDpi,
  type MmRect,
  type PreflightIssue,
} from './print.js';

/** Smallest font size (pt) that prints legibly */
export const MIN_FONT_SIZE_PT = 6;

/** Margins text must keep (mm) */
export interface PageMargins {
  /** to the trim edges */
  edge: number;
  /** to the binding (inner edge of content pages) */
  gutter: number;
  /** Where the values come from (for the UI) */
  source: { edge: 'settings' | 'preset' | 'default'; gutter: 'settings' | 'preset' | 'calculated' };
}

export interface GutterInput {
  pageCount: number;
  paperStock?: PaperStock;
  coverType?: 'softcover' | 'hardcover';
  pageLayout?: 'single' | 'spreads';
  /** Margin to the trim edges (the gutter is never smaller) */
  edgeMm?: number;
}

/**
 * Recommended margin to the binding when the print service gives none.
 *
 * Rule of thumb: a bound book does not open flat — part of the inner margin disappears in the
 * binding, more with glue binding of a thick book block. Edge margin + 3 mm (softcover, glue
 * binding) or 4 mm (hardcover) + 20 % of the book block thickness (at most 7 mm), rounded to
 * 0.5 mm. Layflat books open flat: the edge margin is enough.
 */
export function recommendedGutterMm(input: GutterInput): number {
  const edge = input.edgeMm ?? SAFE_MARGIN_MM;
  if (input.pageLayout === 'spreads') return edge;
  const paper = PAPER_STOCKS[input.paperStock ?? '115gsm'] ?? PAPER_STOCKS['115gsm'];
  const block = Math.max(0, input.pageCount) * paper.thicknessPerPage;
  const binding = input.coverType === 'hardcover' ? 4 : 3;
  return Math.round((edge + binding + Math.min(7, block * 0.2)) * 2) / 2;
}

function findPreset(settings: Partial<ExportSettings>): PrintServicePreset | undefined {
  return settings.printServiceId ? PRINT_SERVICE_PRESETS.find((p) => p.id === settings.printServiceId) : undefined;
}

const validMm = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 50;

/** Margins in effect: export settings, else the print service preset, else default / calculated */
export function effectiveMargins(project: Pick<BookProject, 'pages'>, settings: Partial<ExportSettings> = {}): PageMargins {
  const preset = findPreset(settings);
  const edgeSource = validMm(settings.safeMarginMm) ? 'settings' : validMm(preset?.safeMarginMm) ? 'preset' : 'default';
  const edge = edgeSource === 'settings' ? settings.safeMarginMm! : edgeSource === 'preset' ? preset!.safeMarginMm! : SAFE_MARGIN_MM;
  const gutterSource = validMm(settings.gutterMarginMm) ? 'settings' : validMm(preset?.gutterMarginMm) ? 'preset' : 'calculated';
  const gutter =
    gutterSource === 'settings'
      ? settings.gutterMarginMm!
      : gutterSource === 'preset'
        ? preset!.gutterMarginMm!
        : recommendedGutterMm({
            pageCount: project.pages.length,
            paperStock: settings.paperStock ?? preset?.paperStock,
            coverType: settings.coverType ?? preset?.coverType,
            pageLayout: settings.pageLayout,
            edgeMm: edge,
          });
  return { edge, gutter, source: { edge: edgeSource, gutter: gutterSource } };
}

/** Bound side of a content page: page 1 is a right-hand page, so odd pages are bound on the left */
export function gutterSide(pageNumber: number): 'left' | 'right' {
  return pageNumber % 2 === 1 ? 'left' : 'right';
}

/**
 * Which margin a rectangle (mm, relative to the page's trim box) violates: the binding on the
 * inner side, otherwise an edge. `null` if it keeps both.
 */
export function marginViolation(
  rect: MmRect,
  pageWidthMm: number,
  pageHeightMm: number,
  margins: Pick<PageMargins, 'edge' | 'gutter'>,
  inner: 'left' | 'right' | null,
): 'gutter' | 'edge' | null {
  const eps = 0.01;
  const need = (side: 'left' | 'right') => (side === inner ? margins.gutter : margins.edge);
  const left = rect.x;
  const right = pageWidthMm - (rect.x + rect.width);
  if (inner === 'left' && left < need('left') - eps) return 'gutter';
  if (inner === 'right' && right < need('right') - eps) return 'gutter';
  if (
    (inner !== 'left' && left < margins.edge - eps) ||
    (inner !== 'right' && right < margins.edge - eps) ||
    rect.y < margins.edge - eps ||
    pageHeightMm - (rect.y + rect.height) < margins.edge - eps
  ) {
    return 'edge';
  }
  return null;
}

export interface PreflightInput {
  project: BookProject;
  templates: Map<string, PageTemplate> | PageTemplate[];
  settings?: Partial<ExportSettings>;
  /**
   * Live check in the UI: also report empty image slots, missing templates and the effective
   * resolution from the image metadata (the exporter measures these on the real files).
   */
  live?: boolean;
}

interface PageEntry {
  page: Page;
  /** `PreflightIssue.page` value */
  ref: number | 'cover';
  label: string;
  /** Bound side (content pages) */
  inner: 'left' | 'right' | null;
  edges?: { left: boolean; top: boolean; right: boolean; bottom: boolean };
  /** Size the slot percentages refer to (mm); absent: the book page */
  size?: { width: number; height: number };
}

const ALL_EDGES = { left: true, top: true, right: true, bottom: true };

function pageEntries(project: BookProject, settings: Partial<ExportSettings>): PageEntry[] {
  if (project.coverSpread) {
    // one surface over back panel, spine and front panel
    const geo = coverGeometryFor(project, settings);
    const entries: PageEntry[] = [
      { page: project.cover, ref: 'cover', label: 'Umschlag', inner: null, edges: ALL_EDGES, size: { width: geo.trimWidth, height: geo.trimHeight } },
    ];
    project.pages.forEach((page, i) => entries.push({ page, ref: i + 1, label: `Seite ${i + 1}`, inner: gutterSide(i + 1) }));
    return entries;
  }
  const entries: PageEntry[] = [{ page: project.cover, ref: 'cover', label: 'Cover', inner: null, edges: FRONT_COVER_EDGES }];
  if (project.backCover) {
    entries.push({ page: project.backCover, ref: 'cover', label: 'Rückseite', inner: null, edges: BACK_COVER_EDGES });
  }
  project.pages.forEach((page, i) => entries.push({ page, ref: i + 1, label: `Seite ${i + 1}`, inner: gutterSide(i + 1) }));
  return entries;
}

const fmt = (mm: number) => mm.toLocaleString('de-DE', { maximumFractionDigits: 1 });

/**
 * Checks of the book that need no rendering: text margins (edge and binding), empty text
 * slots, font size, images used twice, page count. With `live`, also empty image slots,
 * missing templates and the effective resolution.
 */
export function preflightProject(input: PreflightInput): PreflightIssue[] {
  const { project } = input;
  const settings = input.settings ?? {};
  const templates =
    input.templates instanceof Map ? input.templates : new Map(input.templates.map((t) => [t.id, t] as const));
  const preset = findPreset(settings);
  const margins = effectiveMargins(project, settings);
  const bookPage = sizeToMm(project.size);
  const minDpi = preset?.minEffectiveDpi ?? Math.min(MIN_RECOMMENDED_DPI, settings.dpi ?? MIN_RECOMMENDED_DPI);
  const issues: PreflightIssue[] = [];
  const usages = new Map<string, { label: string; ref: number | 'cover'; pageId: string; slotId: string }[]>();

  for (const entry of pageEntries(project, settings)) {
    const { page, ref, label } = entry;
    const { width: pageW, height: pageH } = entry.size ?? bookPage;
    const template = templates.get(page.templateId);
    if (!template) {
      if (input.live) {
        issues.push({
          severity: 'error',
          code: 'TEMPLATE_MISSING',
          message: `${label}: Seitenvorlage „${page.templateId}“ ist nicht bekannt — die Seite bleibt leer.`,
          page: ref,
          pageId: page.id,
        });
      }
      continue;
    }

    for (const slot of template.slots) {
      const content = page.content.find((c) => c.slotId === slot.id);
      const base = { page: ref, pageId: page.id, slotId: slot.id };

      if (slot.type === 'image') {
        const ic = content?.type === 'image' ? (content as ImageSlotContent) : undefined;
        if (!ic?.imageId) {
          if (input.live) {
            issues.push({ ...base, severity: 'warning', code: 'SLOT_EMPTY', message: `${label}: Bildplatz „${slot.id}“ ist leer und bleibt weiß.` });
          }
          continue;
        }
        const list = usages.get(ic.imageId) ?? [];
        list.push({ label, ref, pageId: page.id, slotId: slot.id });
        usages.set(ic.imageId, list);

        const image = project.images.find((i) => i.id === ic.imageId);
        if (input.live && image && image.metadata.width > 0 && image.metadata.height > 0) {
          const shown = rotatedSize(image.metadata.width, image.metadata.height, ic.rotation);
          const dpi = Math.round(
            slotEffectiveDpi({
              slot,
              pageWidthMm: pageW,
              pageHeightMm: pageH,
              bleed: project.bleed,
              outerEdges: entry.edges,
              imageWidth: shown.width,
              imageHeight: shown.height,
              fit: ic.fit,
              zoom: ic.zoom,
              panX: ic.panX,
              panY: ic.panY,
            }),
          );
          if (dpi < minDpi) {
            issues.push({
              ...base,
              severity: dpi < CRITICAL_DPI ? 'error' : 'warning',
              code: 'IMAGE_LOW_DPI',
              message: `${label}: Bild in „${slot.id}“ hat nur ${dpi} dpi (empfohlen: mindestens ${minDpi} dpi) und kann unscharf gedruckt werden.`,
              imageId: ic.imageId,
              dpi,
            });
          }
        }
        continue;
      }

      // Text slot
      const tc = content?.type === 'text' ? (content as TextSlotContent) : undefined;
      if (!tc?.text.trim()) {
        issues.push({ ...base, severity: 'info', code: 'TEXT_EMPTY', message: `${label}: Textplatz „${slot.id}“ ist leer und bleibt frei.` });
        continue;
      }
      const size = Number(tc.style?.fontSize ?? slot.textStyle?.fontSize ?? 12);
      if (size > 0 && size < MIN_FONT_SIZE_PT) {
        issues.push({
          ...base,
          severity: 'warning',
          code: 'TEXT_TOO_SMALL',
          message: `${label}: Text in „${slot.id}“ ist nur ${fmt(size)} pt groß — unter ${MIN_FONT_SIZE_PT} pt ist er gedruckt kaum lesbar.`,
        });
      }
      const rect: MmRect = {
        x: (slot.x / 100) * pageW,
        y: (slot.y / 100) * pageH,
        width: (slot.width / 100) * pageW,
        height: (slot.height / 100) * pageH,
      };
      const violation = marginViolation(rect, pageW, pageH, margins, entry.inner);
      if (violation === 'gutter') {
        issues.push({
          ...base,
          severity: 'warning',
          code: 'TEXT_IN_GUTTER',
          message: `${label}: Text in „${slot.id}“ liegt näher als ${fmt(margins.gutter)} mm am Bund und kann in der Bindung verschwinden.`,
        });
      } else if (violation === 'edge') {
        issues.push({
          ...base,
          severity: 'warning',
          code: 'TEXT_OUTSIDE_SAFE_AREA',
          message: `${label}: Text in „${slot.id}“ liegt näher als ${fmt(margins.edge)} mm am Seitenrand und könnte angeschnitten werden.`,
        });
      }
    }
  }

  // ---- Images used more than once (same image, or the same file imported twice)
  const bySha = new Map<string, string[]>();
  for (const id of usages.keys()) {
    const sha = project.images.find((i) => i.id === id)?.metadata.sha256;
    if (sha) bySha.set(sha, [...(bySha.get(sha) ?? []), id]);
  }
  const groups: string[][] = [];
  const grouped = new Set<string>();
  for (const ids of bySha.values()) {
    groups.push(ids);
    ids.forEach((id) => grouped.add(id));
  }
  for (const id of usages.keys()) if (!grouped.has(id)) groups.push([id]);
  for (const ids of groups) {
    const uses = ids.flatMap((id) => usages.get(id)!);
    if (uses.length < 2) continue;
    const name = project.images.find((i) => i.id === ids[0])?.metadata.filename ?? 'Bild';
    const second = uses[1]!;
    // the cover photo shown again inside is usually intended (auto layout does it too)
    const insideOnly = uses.filter((u) => u.ref !== 'cover').length >= 2;
    issues.push({
      severity: insideOnly ? 'warning' : 'info',
      code: 'IMAGE_DUPLICATE',
      message: `Bild „${name}“ kommt ${uses.length}-mal im Buch vor: ${[...new Set(uses.map((u) => u.label))].join(', ')}.`,
      page: second.ref,
      pageId: second.pageId,
      slotId: second.slotId,
      imageId: ids[0],
    });
  }

  // ---- Page count and binding
  const count = project.pages.length;
  if (preset) {
    issues.push(...checkPageCount(count, preset));
  } else if (count % 2 === 1) {
    issues.push({
      severity: 'warning',
      code: 'PAGE_COUNT_ODD',
      message: `Das Buch hat ${count} Inhaltsseiten. Gebundene Bücher haben immer eine gerade Seitenzahl — am Ende bleibt eine leere Seite.`,
    });
  }

  return issues;
}

/**
 * Stable key of an issue for „Ignorieren“: code and the place it refers to (page id, slot,
 * image) — not the message, so a changed dpi value or page number keeps the issue ignored.
 */
export function issueKey(issue: Pick<PreflightIssue, 'code' | 'page' | 'pageId' | 'slotId' | 'imageId'>): string {
  return [issue.code, issue.pageId ?? (issue.page !== undefined ? String(issue.page) : ''), issue.slotId ?? '', issue.imageId ?? ''].join('|');
}

/** Split issues into those to show and those the project ignores */
export function partitionIgnored<T extends PreflightIssue>(issues: T[], ignored: readonly string[] | undefined): { shown: T[]; ignored: T[] } {
  if (!ignored?.length) return { shown: issues, ignored: [] };
  const keys = new Set(ignored);
  const shown: T[] = [];
  const hidden: T[] = [];
  for (const issue of issues) (keys.has(issueKey(issue)) ? hidden : shown).push(issue);
  return { shown, ignored: hidden };
}
