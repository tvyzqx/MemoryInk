import { computeCoverGeometry, sizeToMm } from './print.js';
import type { MasterPage } from './masters.js';
// ============================================
// Core Types for MemoryInk Photo Book Creator
// ============================================

// --------------------------------------------
// Units & Measurements
// --------------------------------------------

export type Unit = 'mm' | 'cm' | 'in' | 'px';

export interface Size {
  width: number;
  height: number;
  unit: Unit;
}

export interface Position {
  x: number;
  y: number;
}

export interface Rect extends Position, Size {}

// --------------------------------------------
// Image Types
// --------------------------------------------

export interface ImageMetadata {
  /** Original filename */
  filename: string;
  /** Full file path */
  path: string;
  /** Image width in pixels */
  width: number;
  /** Image height in pixels */
  height: number;
  /** File size in bytes */
  fileSize: number;
  /** MIME type */
  mimeType: string;
  /** EXIF data */
  exif: ExifData;
  /** Generated thumbnail path */
  thumbnailPath?: string;
  /** SHA-256 (lower-case hex) of the original file — key of the image on the sync server */
  sha256?: string;
}

export interface ExifData {
  /** Date photo was taken */
  dateTaken?: Date;
  /** Camera make */
  make?: string;
  /** Camera model */
  model?: string;
  /** GPS coordinates */
  gps?: GpsCoordinates;
  /** Image orientation (1-8) */
  orientation?: number;
  /** ISO speed */
  iso?: number;
  /** Aperture (f-number) */
  aperture?: number;
  /** Shutter speed in seconds */
  shutterSpeed?: number;
  /** Focal length in mm */
  focalLength?: number;
}

export interface GpsCoordinates {
  latitude: number;
  longitude: number;
  altitude?: number;
}

/** Image orientation: portrait or landscape */
export type ImageOrientation = 'portrait' | 'landscape' | 'square';

export function getImageOrientation(width: number, height: number): ImageOrientation {
  const ratio = width / height;
  if (ratio > 1.05) return 'landscape';
  if (ratio < 0.95) return 'portrait';
  return 'square';
}

// --------------------------------------------
// Template Types
// --------------------------------------------

export type SlotType = 'image' | 'text';
export type ImageFit = 'cover' | 'contain' | 'fill';
export const IMAGE_FITS: readonly ImageFit[] = ['cover', 'contain', 'fill'];
export type TextAlign = 'left' | 'center' | 'right';
export type VerticalAlign = 'top' | 'middle' | 'bottom';

export interface SlotDefinition {
  /** Unique slot ID within template */
  id: string;
  /** Slot type */
  type: SlotType;
  /** Position relative to page (in page units) */
  x: number;
  y: number;
  /** Size in page units */
  width: number;
  height: number;
  /** Rotation in degrees */
  rotation?: number;
  /** For image slots: preferred orientation */
  preferredOrientation?: ImageOrientation;
  /** For image slots: how image fills the slot */
  imageFit?: ImageFit;
  /** For text slots: default font settings */
  textStyle?: TextStyle;
}

export interface TextStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  color?: string;
  align?: TextAlign;
  verticalAlign?: VerticalAlign;
  lineHeight?: number;
}

export interface PageTemplate {
  /** Unique template ID */
  id: string;
  /** Display name */
  name: string;
  /** Category for organization */
  category: string;
  /** Description */
  description?: string;
  /** Thumbnail preview path */
  thumbnail?: string;
  /** Background color or image */
  background?: string;
  /** Margin from edges (in page units) */
  margin?: number;
  /** Slot definitions */
  slots: SlotDefinition[];
  /** Library conflict copy: id of the template another device changed at the same time */
  conflictOf?: string;
}

export interface BookTemplate {
  /** Unique template ID */
  id: string;
  /** Display name */
  name: string;
  /** Category (e.g., "travel", "wedding", "baby") */
  category: string;
  /** Description */
  description?: string;
  /** Thumbnail preview path */
  thumbnail?: string;
  /** Default book size */
  defaultSize: Size;
  /** Bleed amount for printing */
  bleed: number;
  /** Cover template ID */
  coverTemplateId: string;
  /** Template of the designed back cover (absent: the back cover only gets the cover colour) */
  backCoverTemplateId?: string;
  /** Default page template sequence */
  pageSequence: PageSequenceItem[];
  /** Available fonts for this template */
  fonts?: string[];
  /** Color scheme */
  colorScheme?: ColorScheme;
  /** Library conflict copy: id of the book template another device changed at the same time */
  conflictOf?: string;
}

export interface PageSequenceItem {
  /** Page template ID */
  templateId: string;
  /** Repeat mode: 'once' | 'auto' (fill remaining) | number */
  repeat: 'once' | 'auto' | number;
}

export interface ColorScheme {
  primary: string;
  secondary: string;
  background: string;
  text: string;
}

// --------------------------------------------
// Project/Book Instance Types
// --------------------------------------------

export interface SlotContent {
  /** Slot ID this content fills */
  slotId: string;
  /** Content type */
  type: SlotType;
}

export interface ImageSlotContent extends SlotContent {
  type: 'image';
  /** Reference to image in project */
  imageId: string;
  /** Override fit mode */
  fit?: ImageFit;
  /** Pan offset within the zoomed "cover" window (0-1, where 0.5 is centered) */
  panX?: number;
  panY?: number;
  /**
   * "cover": which part of the image fills the slot at zoom 1 (0 = left/top edge of the image,
   * 1 = right/bottom edge; missing = centred). Moves the window over the part `cover` cuts off.
   */
  cropX?: number;
  cropY?: number;
  /** Zoom level (1 = fit, >1 = zoom in) */
  zoom?: number;
  /** Clockwise rotation of the image (after EXIF orientation); zoom/pan refer to the rotated image */
  rotation?: ImageRotation;
  /** Mirror horizontally (applied after the rotation) */
  flipX?: boolean;
  /** Colour filter (editor: CSS, export: the same colour matrix with sharp) */
  filter?: ImageFilter;
}

export type ImageRotation = 0 | 90 | 180 | 270;
export type ImageFilter = 'grayscale' | 'sepia';
export const IMAGE_ROTATIONS: readonly ImageRotation[] = [0, 90, 180, 270];
export const IMAGE_FILTERS: readonly ImageFilter[] = ['grayscale', 'sepia'];

/**
 * Colour matrices of the filters — identical to CSS `grayscale(1)` / `sepia(1)`
 * (Filter Effects spec), so the editor and the PDF show the same tones.
 */
type Row3 = [number, number, number];
export const IMAGE_FILTER_MATRICES: Record<ImageFilter, [Row3, Row3, Row3]> = {
  grayscale: [
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
  ],
  sepia: [
    [0.393, 0.769, 0.189],
    [0.349, 0.686, 0.168],
    [0.272, 0.534, 0.131],
  ],
};

/** Image size as shown after the slot rotation (90°/270° swap width and height) */
export function rotatedSize(width: number, height: number, rotation: number | undefined): { width: number; height: number } {
  return rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height };
}

export interface TextSlotContent extends SlotContent {
  type: 'text';
  /** Text content */
  text: string;
  /** Override text style */
  style?: Partial<TextStyle>;
}

export type AnySlotContent = ImageSlotContent | TextSlotContent;

export interface Page {
  /** Unique page ID */
  id: string;
  /** Page template ID being used */
  templateId: string;
  /** Content for each slot */
  content: AnySlotContent[];
  /** Page colour (`#rrggbb`) — overrides the template background; absent: template colour */
  background?: string;
  /**
   * Chapter the page belongs to (consecutive pages with the same id form the chapter; the first
   * one is its opening page). Distributing photos never mixes chapters. Absent: no chapter.
   */
  chapterId?: string;
  /** Master page: an id of `BookProject.masters`, `null` = none; absent: the one whose range fits */
  masterId?: string | null;
}

export type BookSide = 'left' | 'right';

export interface PageSides {
  page: number;
  side: BookSide;
}

export interface BookProject {
  /** Unique project ID */
  id: string;
  /** Project name */
  name: string;
  /** Creation date */
  createdAt: Date;
  /** Last modified date */
  updatedAt: Date;
  /** Book template ID being used */
  bookTemplateId: string;
  /** Book size (can override template default) */
  size: Size;
  /** Bleed amount */
  bleed: number;
  /**
   * Side of the pages in the bound book: content page `page` (1-based) lies on `side`, all others
   * alternate from there in both directions. Absent: page 1 on the right.
   */
  pageSides?: PageSides;
  /**
   * `false`: single content pages have no bleed at the binding (left or right, alternating) —
   * the PDF page is narrower by one bleed. Absent: bleed on all four sides.
   */
  bindingBleed?: false;
  /** Master pages (background, page number, book title); on overlapping ranges the later one wins */
  masters?: MasterPage[];
  /** Cover page (front panel of the cover spread) */
  cover: Page;
  /** Optional back panel of the cover spread (not used while `coverSpread` is set) */
  backCover?: Page;
  /**
   * The cover is designed as one surface: `cover` spans back panel, spine and front panel
   * (slot percentages refer to the whole cover); `backCover` is kept but not shown or exported.
   */
  coverSpread?: boolean;
  /** Preflight issues the user chose to ignore (`issueKey`); hidden in the export step */
  ignoredIssues?: string[];
  /** Content pages */
  pages: Page[];
  /** Project images */
  images: ProjectImage[];
  /** Selected fonts */
  fonts: string[];
  /** Last used export settings (print service preset, format, …) — restored when the project is opened */
  exportSettings?: Partial<ExportSettings>;
  /**
   * Copies of the user's own page templates that pages of this project use (template editor).
   * They travel with the project (sync, export); built-in templates are not stored here.
   */
  templates?: PageTemplate[];
}

export interface ProjectImage {
  /** Unique ID within project */
  id: string;
  /** Image metadata */
  metadata: ImageMetadata;
  /** Whether image is used in the book */
  used: boolean;
  /**
   * Taken off a page and not placed again yet — shown in the tray „Zum Einsetzen“. Can be set
   * together with `used` when another page still shows the image.
   */
  pending?: boolean;
  /** User-assigned group/category */
  group?: string;
}

// --------------------------------------------
// Export Settings
// --------------------------------------------

export type ExportFormat = 'pdf' | 'pdf-x1a' | 'pdf-x4';
export type ExportTarget = 'cover' | 'content' | 'all';
export type ColorProfile = 'sRGB' | 'AdobeRGB' | 'CMYK';

/**
 * PDF/X conformance level.
 *
 * PDF/X-1a and PDF/X-3 are produced via Ghostscript (CMYK, OutputIntent).
 * PDF/X-4 (PDF 1.6, live transparency) needs Ghostscript ≥ 10.05; with older
 * versions the exporter falls back to PDF/X-3:2002 and reports a preflight warning.
 */
export type PdfXConformance =
  | 'none'
  | 'PDF/X-1a:2001'
  | 'PDF/X-1a:2003'
  | 'PDF/X-3:2002'
  | 'PDF/X-4:2010';

export interface ExportSettings {
  /** Output format */
  format: ExportFormat;
  /** What to export */
  target: ExportTarget;
  /** DPI for images */
  dpi: number;
  /** Color profile */
  colorProfile: ColorProfile;
  /** Include bleed marks */
  includeBleedMarks: boolean;
  /**
   * Include crop marks — they need a 10 mm margin around the bleed, so the PDF is larger than
   * trim + bleed. Off by default: photo book services expect exactly trim + bleed.
   */
  includeCropMarks: boolean;
  /** Quality (0-100 for JPEG compression) */
  quality: number;
  /** PDF/X conformance level (default: 'none') */
  pdfXConformance: PdfXConformance;
  /**
   * Output condition identifier for PDF/X OutputIntent
   * (e.g. 'FOGRA39', 'ISO Coated v2')
   */
  outputConditionIdentifier?: string;
  /** Paper stock (used for spine width calculation of the cover) */
  paperStock?: PaperStock;
  /** Binding type (affects spine width and cover wrap) */
  coverType?: 'softcover' | 'hardcover';
  /**
   * Explicit spine width in mm. Overrides the calculated value — use this
   * when the print service tells you the exact spine width.
   */
  spineWidthMm?: number;
  /** Extra material around the cover for hardcover wrapping (mm, default: preset, else bleed) */
  coverWrapMm?: number;
  /**
   * Hardcover boards larger than the page (mm, added to width and height of each cover panel).
   * Default: the preset. Differs between print services, like the wrap.
   */
  coverPanelExtraMm?: number;
  /** Text printed on the spine (default: project name, only if spine is wide enough) */
  spineText?: string;
  /** Print service preset ID — enables page count and resolution checks */
  printServiceId?: string;
  /**
   * Content PDF layout: one PDF page per book page (default) or one PDF page per
   * spread (layflat binding: 1 | 2-3 | … , bleed only on the outer edges).
   */
  pageLayout?: 'single' | 'spreads';
  /**
   * Minimum distance of text to the trim edge in mm (preflight and editor guides).
   * Default: the print service preset, else SAFE_MARGIN_MM (5 mm).
   */
  safeMarginMm?: number;
  /**
   * Minimum distance of text to the binding (inner edge of content pages) in mm.
   * Default: the preset, else `recommendedGutterMm` (binding, book thickness, layflat).
   */
  gutterMarginMm?: number;
  /**
   * Proof (Korrekturabzug) instead of print files: one PDF with the cover and all spreads in
   * the trim size (no bleed, no marks), 150 dpi, RGB, a footer note outside the page.
   * A one-off request option — not stored with the project.
   */
  proof?: boolean;
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'pdf',
  target: 'all',
  dpi: 300,
  colorProfile: 'sRGB',
  includeBleedMarks: true,
  // the file is exactly trim + bleed (data sheets of the print services)
  includeCropMarks: false,
  quality: 95,
  pdfXConformance: 'none',
  paperStock: '115gsm',
  coverType: 'softcover',
};

// --------------------------------------------
// Image Quality Assessment
// --------------------------------------------

export type QualityIssue = 'blurry' | 'underexposed' | 'overexposed' | 'noisy';

export interface QualityMetrics {
  /** Sharpness score 0–1 (1 = very sharp) */
  sharpness: number;
  /** Exposure score 0–1 (0.5 = perfect, 0 = black, 1 = white) */
  exposure: number;
  /** Noise score 0–1 (0 = clean, 1 = very noisy) */
  noise: number;
  /** Composition score 0–1 based on Rule of Thirds */
  composition: number;
  /** Composite quality score 0–1 */
  overallScore: number;
  /** Detected quality issues */
  issues: QualityIssue[];
}

// --------------------------------------------
// Scene Detection
// --------------------------------------------

export type SceneType =
  | 'landscape'
  | 'portrait'
  | 'group'
  | 'indoor'
  | 'night'
  | 'food'
  | 'architecture'
  | 'unknown';

export interface SceneAnalysis {
  /** Primary detected scene type */
  type: SceneType;
  /** Confidence 0–1 */
  confidence: number;
  /** All candidate scenes with scores */
  candidates: { type: SceneType; score: number }[];
}

// --------------------------------------------
// Face Detection
// --------------------------------------------

export interface FaceRegion {
  /** X position as percentage of image width (0–100) */
  x: number;
  /** Y position as percentage of image height (0–100) */
  y: number;
  /** Width as percentage of image width */
  width: number;
  /** Height as percentage of image height */
  height: number;
  /** Detection confidence 0–1 */
  confidence: number;
}

export interface FaceDetectionResult {
  /** Number of detected faces */
  faceCount: number;
  /** Detected face regions */
  faces: FaceRegion[];
  /** Whether face detection was available (model loaded) */
  available: boolean;
}

// --------------------------------------------
// Duplicate Detection Types
// --------------------------------------------

export interface DuplicateGroup {
  /** Index of the "best" representative image (highest resolution) in imageIds */
  keepIndex: number;
  /** All image IDs in this group, representative first */
  imageIds: string[];
  /** Similarity score 0–1 (1 = identical) */
  similarity: number;
}

// --------------------------------------------
// Highlight Selection Types
// --------------------------------------------

export interface ImageScore {
  imageId: string;
  /** Composite highlight score 0–1 */
  score: number;
  breakdown: {
    quality: number;
    scene: number;
    faces: number;
  };
}

// --------------------------------------------
// Sorting & Grouping
// --------------------------------------------

export type SortCriterion = 'date' | 'filename' | 'orientation' | 'camera' | 'location';
export type SortDirection = 'asc' | 'desc';

export interface SortConfig {
  criterion: SortCriterion;
  direction: SortDirection;
}

export interface GroupConfig {
  /** Group by this criterion */
  groupBy: SortCriterion;
  /** Sort within groups */
  sortWithin?: SortConfig;
}

// --------------------------------------------
// Utility Functions
// --------------------------------------------

/** Convert between units */
export function convertUnit(value: number, from: Unit, to: Unit, dpi = 300): number {
  // Convert to mm first
  let mm: number;
  switch (from) {
    case 'mm': mm = value; break;
    case 'cm': mm = value * 10; break;
    case 'in': mm = value * 25.4; break;
    case 'px': mm = (value / dpi) * 25.4; break;
  }

  // Convert to target unit
  switch (to) {
    case 'mm': return mm;
    case 'cm': return mm / 10;
    case 'in': return mm / 25.4;
    case 'px': return (mm / 25.4) * dpi;
  }
}

/** Generate a unique ID */
export function generateId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

// --------------------------------------------
// Print Service Presets
// --------------------------------------------

export interface PrintServicePreset {
  id: string;
  name: string;
  /** Country / language hint */
  country: string;
  /** Recommended DPI */
  dpi: 150 | 300 | 600;
  /** Recommended color profile */
  colorProfile: ColorProfile;
  /** Recommended bleed in mm */
  bleedMm: number;
  /** Paper stock hint */
  paperStock: PaperStock;
  /** Cover type hint */
  coverType: 'softcover' | 'hardcover';
  /** PDF/X conformance required */
  pdfXConformance: PdfXConformance;
  /** Output condition for PDF/X */
  outputConditionIdentifier?: string;
  /** Notes shown in the UI */
  notes?: string;
  /** Minimum number of content pages */
  minPages?: number;
  /** Maximum number of content pages */
  maxPages?: number;
  /** Content page count must be a multiple of this (e.g. 2 or 4) */
  pageMultiple?: number;
  /** Extra wrap around a hardcover in mm (in addition to bleed) */
  coverWrapMm?: number;
  /** Minimum effective image resolution before a warning is raised */
  minEffectiveDpi?: number;
  /** Whether the service expects cover and content as separate files */
  separateCoverFile?: boolean;
  /** Safety margin to the trim edge in mm, if the service specifies one */
  safeMarginMm?: number;
  /** Margin to the binding in mm, if the service specifies one */
  gutterMarginMm?: number;
  /**
   * Spine width of the service: `baseMm + contentPages × perPageMm` (replaces the generic
   * paper calculation while paper and binding match the preset). `tolerancePercent`: production tolerance.
   */
  spine?: SpineModel;
  /** Hardcover boards larger than the page: added to width and height of each cover panel (mm) */
  coverPanelExtraMm?: number;
}

export interface SpineModel {
  baseMm: number;
  perPageMm: number;
  tolerancePercent?: number;
}

/** Spine width of a spine model for a content page count (0.1 mm) */
export function spineWidthFromModel(model: SpineModel, contentPageCount: number): number {
  return Math.round((model.baseMm + Math.max(0, contentPageCount) * model.perPageMm) * 10) / 10;
}

/** Preset of new projects (format A4 portrait, hardcover) */
export const DEFAULT_PRINT_SERVICE_ID = 'a4-hardcover-60';

export const PRINT_SERVICE_PRESETS: PrintServicePreset[] = [
  {
    // Data sheet of the ordered book (DIN A4 portrait, hardcover, 60 pages 200 g matt):
    // content 216 × 303 mm data / 210 × 297 mm trim; cover (430 + spine) × 302 mm trim,
    // (460 + spine) × 332 mm data → boards 215 × 302 mm, 15 mm wrap; spine 10 mm at 60 pages.
    id: DEFAULT_PRINT_SERVICE_ID,
    name: 'A4 hoch Hardcover 60 S. (200 g matt)',
    country: 'DE',
    dpi: 300,
    colorProfile: 'CMYK',
    bleedMm: 3,
    paperStock: '200gsm',
    coverType: 'hardcover',
    pdfXConformance: 'PDF/X-4:2010',
    outputConditionIdentifier: 'FOGRA39',
    notes: 'CMYK PDF/X-4, Fogra39, 300 DPI, 3 mm Beschnitt, Umschlag mit 15 mm Einschlag',
    pageMultiple: 2,
    coverWrapMm: 15,
    coverPanelExtraMm: 5,
    spine: { baseMm: 4, perPageMm: 0.1, tolerancePercent: 10 },
    minEffectiveDpi: 250,
    separateCoverFile: true,
    safeMarginMm: 5,
  },
  {
    id: 'pixum',
    name: 'Pixum',
    country: 'DE',
    dpi: 300,
    colorProfile: 'sRGB',
    bleedMm: 3,
    paperStock: '115gsm',
    coverType: 'softcover',
    pdfXConformance: 'none',
    notes: 'sRGB PDF, 300 DPI, 3 mm Beschnitt',
    minPages: 26,
    maxPages: 202,
    pageMultiple: 2,
    minEffectiveDpi: 200,
    separateCoverFile: true,
  },
  {
    id: 'cewe',
    name: 'CEWE',
    country: 'DE',
    dpi: 300,
    colorProfile: 'sRGB',
    bleedMm: 3,
    paperStock: '115gsm',
    coverType: 'hardcover',
    pdfXConformance: 'none',
    notes: 'sRGB PDF, 300 DPI, 3 mm Beschnitt',
    minPages: 26,
    maxPages: 178,
    pageMultiple: 2,
    coverWrapMm: 15,
    minEffectiveDpi: 200,
    separateCoverFile: true,
  },
  {
    id: 'dm-fotobuch',
    name: 'dm Fotobuch',
    country: 'DE',
    dpi: 300,
    colorProfile: 'sRGB',
    bleedMm: 2,
    paperStock: '90gsm',
    coverType: 'softcover',
    pdfXConformance: 'none',
    notes: 'sRGB PDF, 300 DPI, 2 mm Beschnitt',
    minPages: 24,
    maxPages: 150,
    pageMultiple: 2,
    minEffectiveDpi: 200,
    separateCoverFile: true,
  },
  {
    id: 'myposter',
    name: 'myposter',
    country: 'DE',
    dpi: 300,
    colorProfile: 'sRGB',
    bleedMm: 3,
    paperStock: '150gsm',
    coverType: 'softcover',
    pdfXConformance: 'none',
    notes: 'sRGB PDF, 300 DPI, 3 mm Beschnitt',
    minPages: 24,
    maxPages: 150,
    pageMultiple: 2,
    minEffectiveDpi: 200,
    separateCoverFile: true,
  },
  {
    id: 'druckerei-professional',
    name: 'Professionelle Druckerei',
    country: 'DE',
    dpi: 300,
    colorProfile: 'CMYK',
    bleedMm: 3,
    paperStock: '115gsm',
    coverType: 'softcover',
    pdfXConformance: 'PDF/X-1a:2003',
    outputConditionIdentifier: 'FOGRA39',
    notes: 'CMYK PDF/X-1a, 300 DPI, 3 mm Beschnitt, Fogra39',
    pageMultiple: 4,
    minEffectiveDpi: 250,
    separateCoverFile: true,
  },
  {
    id: 'shutterfly',
    name: 'Shutterfly',
    country: 'US',
    dpi: 300,
    colorProfile: 'sRGB',
    bleedMm: 3,
    paperStock: '115gsm',
    coverType: 'hardcover',
    pdfXConformance: 'none',
    notes: 'sRGB PDF, 300 DPI, 3 mm Beschnitt',
    minPages: 20,
    maxPages: 100,
    pageMultiple: 2,
    coverWrapMm: 15,
    minEffectiveDpi: 200,
    separateCoverFile: true,
  },
];

/** Export settings a preset sets when it is chosen */
export function exportSettingsForPreset(p: PrintServicePreset): Partial<ExportSettings> {
  return {
    printServiceId: p.id,
    paperStock: p.paperStock,
    coverType: p.coverType,
    dpi: p.dpi,
    colorProfile: p.colorProfile,
    pdfXConformance: p.pdfXConformance,
    outputConditionIdentifier: p.outputConditionIdentifier,
    format: p.pdfXConformance.startsWith('PDF/X-1a') ? 'pdf-x1a' : p.pdfXConformance === 'none' ? 'pdf' : 'pdf-x4',
    // data format = trim + bleed, no room for crop marks
    includeCropMarks: false,
    // the service's margins, or the defaults / calculation
    safeMarginMm: p.safeMarginMm,
    gutterMarginMm: p.gutterMarginMm,
  };
}

/**
 * Export settings of new projects in the app: the default preset. `DEFAULT_EXPORT_SETTINGS`
 * stays the neutral base of the export API (RGB PDF without preset).
 */
export const NEW_PROJECT_EXPORT_SETTINGS: ExportSettings = {
  ...DEFAULT_EXPORT_SETTINGS,
  ...exportSettingsForPreset(PRINT_SERVICE_PRESETS.find((p) => p.id === DEFAULT_PRINT_SERVICE_ID)!),
};

/** Cover options of export settings and their preset (shared by the export dialog and the exporter) */
export interface CoverSpec {
  paperStock: PaperStock;
  coverType: 'softcover' | 'hardcover';
  spineWidthMm?: number;
  coverWrapMm?: number;
  spineModel?: SpineModel;
  panelExtraMm?: number;
}

export function coverSpecFor(settings: Partial<ExportSettings>, preset?: PrintServicePreset): CoverSpec {
  const paperStock = settings.paperStock ?? preset?.paperStock ?? '115gsm';
  const coverType = settings.coverType ?? preset?.coverType ?? 'softcover';
  // the service's spine and boards only apply to its paper and binding
  const matches = !!preset && preset.paperStock === paperStock && preset.coverType === coverType;
  // boards depend on the binding only (not on the paper)
  const panelExtra =
    settings.coverPanelExtraMm ?? (preset?.coverType === coverType ? preset.coverPanelExtraMm : undefined);
  return {
    paperStock,
    coverType,
    spineWidthMm: settings.spineWidthMm,
    coverWrapMm: settings.coverWrapMm ?? preset?.coverWrapMm,
    spineModel: matches ? preset!.spine : undefined,
    panelExtraMm: coverType === 'hardcover' ? panelExtra : undefined,
  };
}

/** Preset of export settings (undefined: none / unknown) */
export function presetFor(settings: Partial<ExportSettings>): PrintServicePreset | undefined {
  return settings.printServiceId ? PRINT_SERVICE_PRESETS.find((p) => p.id === settings.printServiceId) : undefined;
}

/**
 * Cover spread of a project as the export lays it out (panel size, spine, wrap/bleed) —
 * also used by the editor so the cover preview and its guides match the print file.
 */
export function coverGeometryFor(project: BookProject, settings: Partial<ExportSettings>, withCropMarks = false) {
  const { width, height } = sizeToMm(project.size);
  return computeCoverGeometry({
    pageWidth: width,
    pageHeight: height,
    bleed: project.bleed,
    contentPageCount: project.pages.length,
    ...coverSpecFor(settings, presetFor(settings)),
    withCropMarks,
  });
}

// --------------------------------------------
// Cover / Spine Calculation
// --------------------------------------------

/** Paper stock options with thickness in mm per page (single sheet, both sides = 1 page) */
export const PAPER_STOCKS = {
  '90gsm': { label: '90 g/m² (Standard)', thicknessPerPage: 0.1 },
  '115gsm': { label: '115 g/m² (Hochglanz)', thicknessPerPage: 0.13 },
  '150gsm': { label: '150 g/m² (Schwer)', thicknessPerPage: 0.17 },
  '200gsm': { label: '200 g/m² (Extra schwer)', thicknessPerPage: 0.22 },
} as const;

export type PaperStock = keyof typeof PAPER_STOCKS;

export interface SpineCalculation {
  /** Width of the spine in mm */
  spineWidthMm: number;
  /** Total cover width (front + spine + back) in mm */
  totalCoverWidthMm: number;
  /** Number of content pages used for calculation */
  pageCount: number;
  /** Paper stock used */
  paperStock: PaperStock;
}

/**
 * Calculate spine width based on page count and paper stock.
 *
 * Formula: spine = pageCount × paperThicknessPerPage + coverThickness
 * Cover boards are typically 2.5mm each (hardcover) or 0 (softcover).
 */
export function calculateSpine(
  pageCount: number,
  bookWidthMm: number,
  paperStock: PaperStock = '115gsm',
  coverType: 'softcover' | 'hardcover' = 'softcover'
): SpineCalculation {
  const { thicknessPerPage } = PAPER_STOCKS[paperStock];
  const coverBoardThickness = coverType === 'hardcover' ? 2.5 * 2 : 0;
  const spineWidthMm = Math.max(
    1, // minimum spine width
    pageCount * thicknessPerPage + coverBoardThickness
  );
  const totalCoverWidthMm = bookWidthMm * 2 + spineWidthMm;

  return {
    spineWidthMm: Math.round(spineWidthMm * 100) / 100,
    totalCoverWidthMm: Math.round(totalCoverWidthMm * 100) / 100,
    pageCount,
    paperStock,
  };
}

// --------------------------------------------
// CMYK / Color Profile Types
// --------------------------------------------

/** Named ICC color profiles */
export const ICC_PROFILES = {
  'sRGB': 'sRGB IEC61966-2.1',
  'AdobeRGB': 'Adobe RGB (1998)',
  'CMYK-Coated': 'ISO Coated v2 (ECI)',
  'CMYK-Uncoated': 'ISO Uncoated',
  'FOGRA39': 'Fogra39 (ISO Coated v2)',
} as const;

export type IccProfile = keyof typeof ICC_PROFILES;

export * from './print.js';
export * from './pages.js';
export * from './masters.js';
export * from './merge.js';
export * from './preflight.js';
export * from './slot-align.js';
export * from './custom-templates.js';
export * from './custom-book-templates.js';
export * from './template-library.js';
export * from './blurb.js';
export * from './image-tray.js';
