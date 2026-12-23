// ============================================
// Print geometry — pure functions shared by exporter, API and UI
// ============================================
//
// Coordinate conventions
// ----------------------
// * Trim box:  final page size after cutting (= project.size)
// * Bleed box: trim box + bleed on every side; content touching the trim
//              edge must extend into this area
// * Media box: bleed box + slug (room for crop marks) on every side
//
// All values in millimetres, origin top-left of the media box.

import type { ImageSlotContent, SlotDefinition, Size, PaperStock, ImageFit, SpineModel } from './index.js';
import { convertUnit, calculateSpine, PRINT_SERVICE_PRESETS, spineWidthFromModel } from './index.js';

export interface MmRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageGeometry {
  /** Trim size (final format) */
  trimWidth: number;
  trimHeight: number;
  bleed: number;
  /** Slug around the bleed box (0 without crop marks) */
  slug: number;
  /** Total media size */
  mediaWidth: number;
  mediaHeight: number;
  /** Trim box relative to media box */
  trimBox: MmRect;
  /** Bleed box relative to media box */
  bleedBox: MmRect;
}

/** Slug width used when crop marks are requested (mm) */
export const CROP_MARK_SLUG_MM = 10;
/** Distance between crop marks and trim edge (mm) — marks start outside the bleed */
export const CROP_MARK_LENGTH_MM = 6;
/** Recommended safety margin for text and important content (mm) */
export const SAFE_MARGIN_MM = 5;
/** Tolerance (in % of the page) for treating a slot as touching the trim edge */
export const EDGE_SNAP_PERCENT = 0.5;

export function computePageGeometry(
  trimWidth: number,
  trimHeight: number,
  bleed: number,
  withCropMarks: boolean,
  /** Sides with bleed (single pages without bleed at the binding) */
  sides: { left: boolean; right: boolean } = { left: true, right: true },
): PageGeometry {
  const slug = withCropMarks ? CROP_MARK_SLUG_MM : 0;
  const bleedLeft = sides.left ? bleed : 0;
  const bleedWidth = bleedLeft + trimWidth + (sides.right ? bleed : 0);
  const mediaWidth = bleedWidth + 2 * slug;
  const mediaHeight = trimHeight + 2 * (bleed + slug);
  return {
    trimWidth,
    trimHeight,
    bleed,
    slug,
    mediaWidth,
    mediaHeight,
    trimBox: { x: slug + bleedLeft, y: slug + bleed, width: trimWidth, height: trimHeight },
    bleedBox: { x: slug, y: slug, width: bleedWidth, height: trimHeight + 2 * bleed },
  };
}

export function sizeToMm(size: Size): { width: number; height: number } {
  return {
    width: convertUnit(size.width, size.unit, 'mm'),
    height: convertUnit(size.height, size.unit, 'mm'),
  };
}

export interface SlotPlacement {
  /** Slot rectangle as designed (inside the trim area), relative to the media box */
  designRect: MmRect;
  /** Rectangle actually printed: extended into the bleed where the slot touches the trim edge */
  printRect: MmRect;
  /** Which edges were extended into the bleed */
  bleedEdges: { left: boolean; top: boolean; right: boolean; bottom: boolean };
}

/**
 * Place a percentage-based slot on a page area.
 *
 * `area` is the trim-area rectangle the slot percentages refer to (for normal pages
 * this is the trim box; for the cover it is the front or back panel).
 * Edges that touch the outer trim edge (`outerEdges`) are extended by `bleed`
 * so that images run off the page cleanly after cutting.
 */
export function placeSlot(
  slot: Pick<SlotDefinition, 'x' | 'y' | 'width' | 'height' | 'type'>,
  area: MmRect,
  bleed: number,
  outerEdges: { left: boolean; top: boolean; right: boolean; bottom: boolean } = {
    left: true,
    top: true,
    right: true,
    bottom: true,
  },
): SlotPlacement {
  const designRect: MmRect = {
    x: area.x + (slot.x / 100) * area.width,
    y: area.y + (slot.y / 100) * area.height,
    width: (slot.width / 100) * area.width,
    height: (slot.height / 100) * area.height,
  };

  const touches = {
    left: outerEdges.left && slot.x <= EDGE_SNAP_PERCENT,
    top: outerEdges.top && slot.y <= EDGE_SNAP_PERCENT,
    right: outerEdges.right && slot.x + slot.width >= 100 - EDGE_SNAP_PERCENT,
    bottom: outerEdges.bottom && slot.y + slot.height >= 100 - EDGE_SNAP_PERCENT,
  };
  // Only images bleed — text must never run off the page
  const bleedEdges =
    slot.type === 'image' && bleed > 0
      ? touches
      : { left: false, top: false, right: false, bottom: false };

  // Snap touching edges exactly to the trim edge, then extend by the bleed
  let left = bleedEdges.left ? area.x - bleed : designRect.x;
  let top = bleedEdges.top ? area.y - bleed : designRect.y;
  let right = bleedEdges.right ? area.x + area.width + bleed : designRect.x + designRect.width;
  let bottom = bleedEdges.bottom ? area.y + area.height + bleed : designRect.y + designRect.height;
  if (right < left) right = left;
  if (bottom < top) bottom = top;

  return {
    designRect,
    printRect: { x: left, y: top, width: right - left, height: bottom - top },
    bleedEdges,
  };
}

/** True if `rect` keeps the safety margin to every edge of `trim` (both in mm) */
export function insideSafeArea(rect: MmRect, trim: MmRect, margin = SAFE_MARGIN_MM): boolean {
  const eps = 0.01;
  return (
    rect.x >= trim.x + margin - eps &&
    rect.y >= trim.y + margin - eps &&
    rect.x + rect.width <= trim.x + trim.width - margin + eps &&
    rect.y + rect.height <= trim.y + trim.height - margin + eps
  );
}

/** Whether a percentage-based slot keeps the safety margin on a page of the given trim size */
export function slotInsideSafeArea(
  slot: Pick<SlotDefinition, 'x' | 'y' | 'width' | 'height'>,
  pageWidthMm: number,
  pageHeightMm: number,
  margin = SAFE_MARGIN_MM,
): boolean {
  const trim: MmRect = { x: 0, y: 0, width: pageWidthMm, height: pageHeightMm };
  const rect: MmRect = {
    x: (slot.x / 100) * pageWidthMm,
    y: (slot.y / 100) * pageHeightMm,
    width: (slot.width / 100) * pageWidthMm,
    height: (slot.height / 100) * pageHeightMm,
  };
  return insideSafeArea(rect, trim, margin);
}

// --------------------------------------------
// Image cropping (matches the editor's zoom/pan semantics)
// --------------------------------------------

export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Compute the source crop for an image in "cover" mode.
 *
 * Mirrors the editor (SlotView): the image covers the slot centered, is then
 * scaled by `zoom` around the center and shifted so that `pan` (0–1) selects
 * the position inside the available slack.
 *
 * `designRect` is the slot as seen in the editor; `printRect` may be larger
 * (bleed extension). The returned crop covers `printRect` while keeping the
 * design area identical to the editor where the source allows it.
 */
export function computeCoverCrop(
  srcWidth: number,
  srcHeight: number,
  designRect: MmRect,
  printRect: MmRect,
  zoom = 1,
  panX = 0.5,
  panY = 0.5,
  cropX = 0.5,
  cropY = 0.5,
): PixelRect {
  const z = Math.max(1, zoom);
  const designAspect = designRect.width / designRect.height;
  const srcAspect = srcWidth / srcHeight;

  // Base cover window (zoom 1), placed by cropX/cropY (default: centered)
  let baseW: number;
  let baseH: number;
  if (srcAspect > designAspect) {
    baseH = srcHeight;
    baseW = srcHeight * designAspect;
  } else {
    baseW = srcWidth;
    baseH = srcWidth / designAspect;
  }
  const baseLeft = (srcWidth - baseW) * clamp01(cropX);
  const baseTop = (srcHeight - baseH) * clamp01(cropY);

  // Zoomed window inside the base window
  const winW = baseW / z;
  const winH = baseH / z;
  const winLeft = baseLeft + clamp01(panX) * (baseW - winW);
  const winTop = baseTop + clamp01(panY) * (baseH - winH);

  // Pixels per millimetre for the design rect
  let pxPerMm = winW / designRect.width;

  // Extend to the print rect (bleed)
  const extLeftMm = designRect.x - printRect.x;
  const extTopMm = designRect.y - printRect.y;

  let cropW = printRect.width * pxPerMm;
  let cropH = printRect.height * pxPerMm;

  // If the extended crop does not fit the source, zoom in slightly
  const shrink = Math.max(cropW / srcWidth, cropH / srcHeight, 1);
  if (shrink > 1) {
    pxPerMm /= shrink;
    cropW = printRect.width * pxPerMm;
    cropH = printRect.height * pxPerMm;
  }

  // Keep the center of the design window where the editor had it
  const winCenterX = winLeft + winW / 2;
  const winCenterY = winTop + winH / 2;
  const designCenterInPrintX = extLeftMm + designRect.width / 2;
  const designCenterInPrintY = extTopMm + designRect.height / 2;

  let left = winCenterX - designCenterInPrintX * pxPerMm;
  let top = winCenterY - designCenterInPrintY * pxPerMm;

  // Shift into the source bounds
  left = Math.min(Math.max(0, left), srcWidth - cropW);
  top = Math.min(Math.max(0, top), srcHeight - cropH);

  return roundCrop({ left, top, width: cropW, height: cropH }, srcWidth, srcHeight);
}

/**
 * CSS transform of a cover-fitted image in the editor (`object-fit: cover`, then
 * `transform: scale(scale) translate(translateX%, translateY%)`, origin centre).
 * Shows the same source window as `computeCoverCrop` (without bleed extension).
 */
export function coverImageTransform(
  zoom = 1,
  panX = 0.5,
  panY = 0.5,
): { scale: number; translateX: number; translateY: number } {
  const z = Math.max(1, Number.isFinite(zoom) ? zoom : 1);
  return {
    scale: z,
    // `+ 0` turns -0 into 0
    translateX: ((0.5 - clamp01(panX)) * 100 * (z - 1)) / z + 0,
    translateY: ((0.5 - clamp01(panY)) * 100 * (z - 1)) / z + 0,
  };
}

/**
 * `object-position` (percent) of the unrotated image in the editor for `cropX`/`cropY`, which
 * refer to the image as shown (rotated clockwise, then mirrored).
 */
export function imageObjectPosition(cropX = 0.5, cropY = 0.5, rotation = 0, flipX = false): { x: number; y: number } {
  const x = flipX ? 1 - clamp01(cropX) : clamp01(cropX);
  const y = clamp01(cropY);
  const [px, py] =
    rotation === 90 ? [y, 1 - x] : rotation === 180 ? [1 - x, 1 - y] : rotation === 270 ? [1 - y, x] : [x, y];
  return { x: px * 100, y: py * 100 };
}

/** The image with its settings, but framed afresh: whole "cover" window, centred */
export function resetFraming(content: ImageSlotContent): ImageSlotContent {
  const { cropX: _x, cropY: _y, ...rest } = content;
  return { ...rest, zoom: 1, panX: 0.5, panY: 0.5 };
}

/**
 * Source window the editor shows in a slot of `slotWidth × slotHeight` (any unit):
 * models the browser — object-fit: cover scales the image, object-position places it (`imageObjectPosition`), the
 * transform of `coverImageTransform` scales around the centre after translating.
 * Independent of `computeCoverCrop` on purpose (tests compare both).
 */
export function editorCoverWindow(
  srcWidth: number,
  srcHeight: number,
  slotWidth: number,
  slotHeight: number,
  zoom = 1,
  panX = 0.5,
  panY = 0.5,
  cropX = 0.5,
  cropY = 0.5,
): PixelRect {
  const t = coverImageTransform(zoom, panX, panY);
  // object-fit: cover → scale factor (slot units per source pixel), object-position: cropX cropY
  const s = Math.max(slotWidth / srcWidth, slotHeight / srcHeight);
  const offX = (srcWidth * s - slotWidth) * clamp01(cropX);
  const offY = (srcHeight * s - slotHeight) * clamp01(cropY);
  // visible part of the element box: centre moved by -translate, size / scale
  const w = slotWidth / t.scale;
  const h = slotHeight / t.scale;
  const cx = slotWidth / 2 - (t.translateX / 100) * slotWidth;
  const cy = slotHeight / 2 - (t.translateY / 100) * slotHeight;
  return {
    left: (offX + cx - w / 2) / s,
    top: (offY + cy - h / 2) / s,
    width: w / s,
    height: h / s,
  };
}

function roundCrop(c: PixelRect, srcW: number, srcH: number): PixelRect {
  const left = Math.max(0, Math.floor(c.left));
  const top = Math.max(0, Math.floor(c.top));
  const width = Math.max(1, Math.min(srcW - left, Math.round(c.width)));
  const height = Math.max(1, Math.min(srcH - top, Math.round(c.height)));
  return { left, top, width, height };
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));
}

/** Effective resolution of `pixels` printed across `mm` */
export function effectiveDpi(pixels: number, mm: number): number {
  if (mm <= 0) return Infinity;
  return pixels / (mm / 25.4);
}

/** Below this effective resolution the editor and the preflight warn */
export const MIN_RECOMMENDED_DPI = 200;
/** Below this effective resolution the preflight reports an error */
export const CRITICAL_DPI = 100;

/**
 * Warning threshold for the effective resolution in the editor: the
 * `minEffectiveDpi` of the chosen print service preset (the export preflight
 * uses the same value), otherwise MIN_RECOMMENDED_DPI.
 */
export function minEffectiveDpiForPreset(printServiceId?: string | null): number {
  if (!printServiceId) return MIN_RECOMMENDED_DPI;
  const preset = PRINT_SERVICE_PRESETS.find((p) => p.id === printServiceId);
  return preset?.minEffectiveDpi ?? MIN_RECOMMENDED_DPI;
}

export type DpiLevel = 'ok' | 'warning' | 'critical';

/** Classify an effective resolution (same thresholds as the export preflight) */
export function dpiLevel(dpi: number, minDpi = MIN_RECOMMENDED_DPI): DpiLevel {
  if (dpi < CRITICAL_DPI) return 'critical';
  if (dpi < minDpi) return 'warning';
  return 'ok';
}

/**
 * Effective print resolution of a source image placed in a slot.
 *
 * Single source of truth for the exporter (images.ts) and the editor badge:
 * `cover` uses the same crop as the export (zoom/pan, bleed extension),
 * `contain` scales the whole image into the slot, `fill` stretches it.
 */
export function imageDpiInRect(
  srcWidth: number,
  srcHeight: number,
  fit: ImageFit,
  designRect: MmRect,
  printRect: MmRect,
  zoom = 1,
  panX = 0.5,
  panY = 0.5,
): number {
  if (srcWidth <= 0 || srcHeight <= 0) return 0;
  if (fit === 'contain') {
    const mmPerPx = Math.min(printRect.width / srcWidth, printRect.height / srcHeight);
    return effectiveDpi(1, mmPerPx);
  }
  if (fit === 'fill') {
    return Math.min(effectiveDpi(srcWidth, printRect.width), effectiveDpi(srcHeight, printRect.height));
  }
  const crop = computeCoverCrop(srcWidth, srcHeight, designRect, printRect, zoom, panX, panY);
  return effectiveDpi(crop.width, printRect.width);
}

export interface SlotDpiInput {
  slot: Pick<SlotDefinition, 'x' | 'y' | 'width' | 'height' | 'type' | 'imageFit'>;
  /** Trim size of the page / cover panel in mm */
  pageWidthMm: number;
  pageHeightMm: number;
  bleed: number;
  /** Edges of the panel that are outer trim edges (cover: the spine side is not) */
  outerEdges?: { left: boolean; top: boolean; right: boolean; bottom: boolean };
  imageWidth: number;
  imageHeight: number;
  fit?: ImageFit;
  zoom?: number;
  panX?: number;
  panY?: number;
}

/**
 * Rectangle an image is printed in: `cover`/`fill` run into the bleed, `contain` never fills
 * the slot and stays in the design rect (like the editor — centring it in the extended rect
 * would shift and enlarge it).
 */
export function imagePrintRect(placement: SlotPlacement, fit: ImageFit): MmRect {
  return fit === 'contain' ? placement.designRect : placement.printRect;
}

/** Effective resolution of an image in a slot of a page, exactly as the export computes it */
export function slotEffectiveDpi(input: SlotDpiInput): number {
  const area: MmRect = { x: 0, y: 0, width: input.pageWidthMm, height: input.pageHeightMm };
  const placement = placeSlot({ ...input.slot, type: 'image' }, area, input.bleed, input.outerEdges);
  const fit = input.fit ?? input.slot.imageFit ?? 'cover';
  return imageDpiInRect(
    input.imageWidth,
    input.imageHeight,
    fit,
    placement.designRect,
    imagePrintRect(placement, fit),
    input.zoom,
    input.panX,
    input.panY,
  );
}

/** Outer edges of the cover panels — the spine side never bleeds */
export const FRONT_COVER_EDGES = { left: false, top: true, right: true, bottom: true } as const;
export const BACK_COVER_EDGES = { left: true, top: true, right: false, bottom: true } as const;

/** Pixel count needed to print `mm` at `dpi` */
export function pixelsFor(mm: number, dpi: number): number {
  return Math.max(1, Math.round((mm / 25.4) * dpi));
}

// --------------------------------------------
// Cover geometry
// --------------------------------------------

export interface CoverGeometry extends PageGeometry {
  spineWidth: number;
  /** Extra wrap beyond the trim (hardcover) — included in `bleed` */
  wrap: number;
  /** Panels relative to the media box (trim-area coordinates) */
  backPanel: MmRect;
  spine: MmRect;
  frontPanel: MmRect;
}

export interface CoverGeometryInput {
  /** Single page trim size */
  pageWidth: number;
  pageHeight: number;
  bleed: number;
  contentPageCount: number;
  paperStock?: PaperStock;
  coverType?: 'softcover' | 'hardcover';
  spineWidthMm?: number;
  coverWrapMm?: number;
  /** Spine width of the print service by page count (instead of the paper calculation) */
  spineModel?: SpineModel;
  /** Hardcover boards larger than the page: added to width and height of each panel (mm) */
  panelExtraMm?: number;
  withCropMarks: boolean;
}

/**
 * Cover layout as one spread: back | spine | front.
 * For hardcovers the wrap replaces the bleed (material folded around the board).
 */
export function computeCoverGeometry(input: CoverGeometryInput): CoverGeometry {
  const spineWidth =
    input.spineWidthMm && input.spineWidthMm > 0
      ? input.spineWidthMm
      : input.spineModel
        ? spineWidthFromModel(input.spineModel, input.contentPageCount)
        : calculateSpine(
          input.contentPageCount,
          input.pageWidth,
          input.paperStock ?? '115gsm',
          input.coverType ?? 'softcover',
        ).spineWidthMm;

  const wrap =
    input.coverType === 'hardcover'
      ? Math.max(input.coverWrapMm ?? input.bleed, input.bleed)
      : input.bleed;

  const extra = input.coverType === 'hardcover' ? Math.max(0, input.panelExtraMm ?? 0) : 0;
  const panelWidth = input.pageWidth + extra;
  const panelHeight = input.pageHeight + extra;
  const trimWidth = panelWidth * 2 + spineWidth;
  const base = computePageGeometry(trimWidth, panelHeight, wrap, input.withCropMarks);
  const { x, y } = base.trimBox;

  return {
    ...base,
    spineWidth,
    wrap,
    backPanel: { x, y, width: panelWidth, height: panelHeight },
    spine: { x: x + panelWidth, y, width: spineWidth, height: panelHeight },
    frontPanel: {
      x: x + panelWidth + spineWidth,
      y,
      width: panelWidth,
      height: panelHeight,
    },
  };
}

// --------------------------------------------
// Preflight
// --------------------------------------------

export type PreflightSeverity = 'error' | 'warning' | 'info';

export type PreflightCode =
  | 'IMAGE_MISSING'
  | 'IMAGE_LOW_DPI'
  | 'IMAGE_UNREADABLE'
  | 'SLOT_EMPTY'
  | 'TEXT_OUTSIDE_SAFE_AREA'
  | 'TEMPLATE_MISSING'
  | 'PAGE_COUNT_MULTIPLE'
  | 'PAGE_COUNT_MIN'
  | 'PAGE_COUNT_MAX'
  | 'SPINE_TEXT_SKIPPED'
  | 'COLOR_CONVERSION_UNAVAILABLE'
  | 'ICC_PROFILE_FALLBACK'
  | 'PDFX_VERSION_FALLBACK'
  | 'SPREAD_LAYOUT'
  | 'TEXT_IN_GUTTER'
  | 'TEXT_EMPTY'
  | 'TEXT_TOO_SMALL'
  | 'TEXT_OVERFLOW'
  | 'TEXT_GLYPH_MISSING'
  | 'IMAGE_DUPLICATE'
  | 'PAGE_COUNT_ODD';

export interface PreflightIssue {
  severity: PreflightSeverity;
  code: PreflightCode;
  message: string;
  /** 'cover' or the 1-based content page number */
  page?: number | 'cover';
  /** Id of the page (front or back cover, content page) — lets the UI jump to it */
  pageId?: string;
  slotId?: string;
  imageId?: string;
  /** Effective DPI for IMAGE_LOW_DPI */
  dpi?: number;
}

export interface PageCountRules {
  minPages?: number;
  maxPages?: number;
  pageMultiple?: number;
}

/** Check the content page count against print service rules */
export function checkPageCount(count: number, rules: PageCountRules): PreflightIssue[] {
  const issues: PreflightIssue[] = [];
  if (rules.minPages && count < rules.minPages) {
    issues.push({
      severity: 'warning',
      code: 'PAGE_COUNT_MIN',
      message: `Das Buch hat ${count} Inhaltsseiten, die Druckerei erwartet mindestens ${rules.minPages}.`,
    });
  }
  if (rules.maxPages && count > rules.maxPages) {
    issues.push({
      severity: 'error',
      code: 'PAGE_COUNT_MAX',
      message: `Das Buch hat ${count} Inhaltsseiten, die Druckerei erlaubt höchstens ${rules.maxPages}.`,
    });
  }
  if (rules.pageMultiple && rules.pageMultiple > 1 && count % rules.pageMultiple !== 0) {
    const missing = rules.pageMultiple - (count % rules.pageMultiple);
    issues.push({
      severity: 'warning',
      code: 'PAGE_COUNT_MULTIPLE',
      message: `Die Seitenzahl (${count}) muss durch ${rules.pageMultiple} teilbar sein — es fehlen ${missing} Seite(n). Die Druckerei fügt sonst ggf. Leerseiten ein.`,
    });
  }
  return issues;
}

/** Make a string safe to use as a file name (keeps umlauts, drops path separators) */
export function sanitizeFilename(name: string, fallback = 'fotobuch'): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s]+$/g, '')
    .slice(0, 100)
    .trim();
  return cleaned || fallback;
}

// --------------------------------------------
// Export report
// --------------------------------------------

export interface ExportReport {
  createdAt: string;
  projectName: string;
  /** Final page size (mm) */
  trimSize: { width: number; height: number };
  bleedMm: number;
  /** Single pages without bleed at the binding */
  bindingBleed?: false;
  contentPageCount: number;
  /** Layout of the content PDF: single pages or layflat spreads */
  pageLayout?: 'single' | 'spreads';
  /** Number of PDF pages in the content PDF (= spreads in spread layout) */
  contentPdfPageCount?: number;
  cover?: {
    spineWidthMm: number;
    /** Cover trim size incl. spine (without bleed/wrap) */
    trimWidthMm: number;
    trimHeightMm: number;
    wrapMm: number;
  };
  colorSpace: 'RGB' | 'CMYK';
  /** PDF/X version actually written, or null */
  pdfx: string | null;
  iccProfile?: string;
  dpi: number;
  printServiceId?: string;
  /** Proof (Korrekturabzug): one RGB PDF of the trimmed spreads, not for print */
  proof?: boolean;
  issues: PreflightIssue[];
  /** No issues of severity 'error' */
  ok: boolean;
}

// --------------------------------------------
// Fonts
// --------------------------------------------

export interface FontDefinition {
  /** CSS font-family name */
  family: string;
  /** @fontsource package name (self-hosted, no Google requests) */
  package: string;
  category: 'serif' | 'sans-serif' | 'display' | 'handwriting';
}

/**
 * Fonts bundled with MemoryInk. They are loaded by the editor and embedded
 * into exported PDFs, so text looks identical on screen and in print.
 * Weights 400/700, normal and italic.
 */
export const BUNDLED_FONTS: FontDefinition[] = [
  { family: 'Playfair Display', package: '@fontsource/playfair-display', category: 'serif' },
  { family: 'Lato', package: '@fontsource/lato', category: 'sans-serif' },
  { family: 'Open Sans', package: '@fontsource/open-sans', category: 'sans-serif' },
  { family: 'Montserrat', package: '@fontsource/montserrat', category: 'sans-serif' },
  { family: 'Roboto', package: '@fontsource/roboto', category: 'sans-serif' },
];

export const BUNDLED_FONT_VARIANTS = ['400', '700', '400-italic', '700-italic'] as const;

/** Default text font when a template does not specify one */
export const DEFAULT_FONT_FAMILY = 'Open Sans';

/** 1 pt in mm */
export const MM_PER_PT = 25.4 / 72;
