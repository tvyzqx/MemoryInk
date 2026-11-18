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
  /** Pan offset (0-1, where 0.5 is centered) */
  panX?: number;
  panY?: number;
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
  /** Cover page (front panel of the cover spread) */
  cover: Page;
  /** Optional back panel of the cover spread */
  backCover?: Page;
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
  /** Taken out of the book and not placed again yet — shown in the tray „Zum Einsetzen“ */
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
  /** Include crop marks */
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
  /** Extra material around the cover for hardcover wrapping (mm, default: bleed) */
  coverWrapMm?: number;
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
  includeCropMarks: true,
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
}

export const PRINT_SERVICE_PRESETS: PrintServicePreset[] = [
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
export * from './merge.js';
export * from './preflight.js';
export * from './slot-align.js';
export * from './custom-templates.js';
export * from './custom-book-templates.js';
export * from './template-library.js';
export * from './blurb.js';
export * from './image-tray.js';
