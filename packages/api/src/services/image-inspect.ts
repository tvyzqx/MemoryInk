import * as fsp from 'node:fs/promises';
import sharp from 'sharp';

// ============================================
// Checking uploaded originals (sync blobs and account import)
// ============================================

/** Accepted Content-Types for blob uploads (originals, decision 5) */
export const BLOB_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/tiff',
  'image/heic',
  'image/heif',
]);

/** MIME types matching a format reported by sharp */
const FORMAT_MIME: Record<string, string[]> = {
  jpeg: ['image/jpeg'],
  png: ['image/png'],
  webp: ['image/webp'],
  gif: ['image/gif'],
  tiff: ['image/tiff'],
  // sharp reports AVIF and HEIC both as "heif"
  heif: ['image/avif', 'image/heic', 'image/heif'],
};

/** File extension → MIME type (the account export names originals with these) */
export const EXTENSION_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
};

export class InvalidImageError extends Error {}

export interface ImageInfo {
  mimeType: string;
  /** Displayed dimensions (EXIF orientation applied); null for HEVC-coded HEIC */
  width: number | null;
  height: number | null;
}

/** ISO-BMFF container (HEIC/HEIF/AVIF): bytes 4..7 are "ftyp"; returns the major brand */
async function isoBmffBrand(file: string): Promise<string | null> {
  const handle = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(12);
    await handle.read(buf, 0, 12, 0);
    return buf.toString('latin1', 4, 8) === 'ftyp' ? buf.toString('latin1', 8, 12) : null;
  } finally {
    await handle.close();
  }
}

function dimensions(meta: sharp.Metadata): { width: number | null; height: number | null } {
  let width = meta.width ?? null;
  let height = meta.height ?? null;
  // EXIF orientation 5–8: rotated by 90°, browsers display it swapped
  if (meta.orientation !== undefined && meta.orientation >= 5) [width, height] = [height, width];
  return { width, height };
}

/**
 * Check that the file is an image of the declared type (upload with Content-Type);
 * returns its displayed dimensions. Throws InvalidImageError.
 */
export async function inspectImage(file: string, mimeType: string): Promise<{ width: number | null; height: number | null }> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(file).metadata();
  } catch {
    // The prebuilt sharp binaries cannot read HEVC-coded HEIC — keep the original without
    // dimensions (the preview route converts it, decision 6)
    if ((mimeType === 'image/heic' || mimeType === 'image/heif') && (await isoBmffBrand(file)) !== null) {
      return { width: null, height: null };
    }
    throw new InvalidImageError('Die Datei ist kein lesbares Bild.');
  }
  const allowed = meta.format ? FORMAT_MIME[meta.format] : undefined;
  if (!allowed || !allowed.includes(mimeType)) {
    throw new InvalidImageError(`Inhalt (${meta.format ?? 'unbekannt'}) passt nicht zu ${mimeType}.`);
  }
  return dimensions(meta);
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

/**
 * Determine the type of an image without a declared Content-Type (account import): from the
 * content, the file extension decides only between equivalent types (HEIC/HEIF, JPEG names).
 * Throws InvalidImageError.
 */
export async function detectImage(file: string, extension = ''): Promise<ImageInfo> {
  const hint = EXTENSION_MIME[extension.toLowerCase()];
  let meta: sharp.Metadata | null = null;
  try {
    meta = await sharp(file).metadata();
  } catch {
    meta = null;
  }
  const brand = await isoBmffBrand(file);
  if (!meta) {
    if (brand !== null && !AVIF_BRANDS.has(brand)) {
      return { mimeType: hint === 'image/heif' ? 'image/heif' : 'image/heic', width: null, height: null };
    }
    throw new InvalidImageError('Die Datei ist kein lesbares Bild.');
  }
  const candidates = meta.format ? FORMAT_MIME[meta.format] : undefined;
  if (!candidates) throw new InvalidImageError(`Format ${meta.format ?? 'unbekannt'} wird nicht unterstützt.`);
  let mimeType: string;
  if (meta.format === 'heif') {
    if (brand !== null && AVIF_BRANDS.has(brand)) mimeType = 'image/avif';
    else if (brand !== null && HEIC_BRANDS.has(brand)) mimeType = hint === 'image/heif' ? 'image/heif' : 'image/heic';
    else mimeType = hint && candidates.includes(hint) ? hint : meta.compression === 'av1' ? 'image/avif' : 'image/heif';
  } else {
    mimeType = candidates[0]!;
  }
  return { mimeType, ...dimensions(meta) };
}
