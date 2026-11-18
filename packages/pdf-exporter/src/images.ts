import sharp from 'sharp';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
  computeCoverCrop,
  effectiveDpi,
  imageDpiInRect,
  pixelsFor,
  type ImageFit,
  type MmRect,
} from '@memoryink/core';

// ============================================
// Image preparation for print
// ============================================
//
// Every image is cropped and resampled to exactly what is printed:
// * EXIF orientation is applied
// * the crop matches the editor's zoom/pan (cover mode) incl. bleed extension
// * the result is downsampled to the target DPI (never upsampled)
// * colours are converted to sRGB (e.g. iPhone Display-P3 photos)
//
// This keeps the PDF small, makes the effective resolution measurable and
// avoids Chromium having to decode 50 MP originals.

export interface PrepareImageInput {
  sourcePath: string;
  designRect: MmRect;
  printRect: MmRect;
  fit: ImageFit;
  zoom?: number;
  panX?: number;
  panY?: number;
  dpi: number;
  quality: number;
  outDir: string;
}

export interface PreparedImage {
  path: string;
  /** Output pixel size */
  width: number;
  height: number;
  /** Effective print resolution of the source material */
  effectiveDpi: number;
  /** CSS object-fit to use when placing the prepared image */
  objectFit: 'fill' | 'contain';
}

/** Oriented pixel dimensions (EXIF orientation 5–8 swaps width/height) */
export async function getOrientedSize(
  sourcePath: string,
): Promise<{ width: number; height: number }> {
  const meta = await sharp(sourcePath, { failOn: 'none' }).metadata();
  if (!meta.width || !meta.height) {
    throw new Error(`Bildgröße konnte nicht gelesen werden: ${path.basename(sourcePath)}`);
  }
  const swap = (meta.orientation ?? 1) >= 5;
  return swap
    ? { width: meta.height, height: meta.width }
    : { width: meta.width, height: meta.height };
}

/**
 * Prepares images for one export run. Identical requests (same image, crop and
 * size) are only processed once.
 */
export class ImagePreparer {
  private readonly cache = new Map<string, Promise<PreparedImage>>();

  constructor(
    private readonly outDir: string,
    private readonly dpi: number,
    private readonly quality: number,
  ) {}

  prepare(input: Omit<PrepareImageInput, 'dpi' | 'quality' | 'outDir'>): Promise<PreparedImage> {
    const full: PrepareImageInput = { ...input, dpi: this.dpi, quality: this.quality, outDir: this.outDir };
    const key = crypto
      .createHash('sha1')
      .update(
        JSON.stringify([
          full.sourcePath,
          round(full.designRect),
          round(full.printRect),
          full.fit,
          full.zoom ?? 1,
          full.panX ?? 0.5,
          full.panY ?? 0.5,
        ]),
      )
      .digest('hex')
      .slice(0, 16);

    let pending = this.cache.get(key);
    if (!pending) {
      pending = doPrepare(full, key);
      this.cache.set(key, pending);
    }
    return pending;
  }
}

async function doPrepare(input: PrepareImageInput, key: string): Promise<PreparedImage> {
  const { width: srcW, height: srcH } = await getOrientedSize(input.sourcePath);
  const outPath = path.join(input.outDir, `img-${key}.jpg`);
  const { printRect } = input;

  // Orientation must be applied before extract(), so materialise the rotation first
  const base = () => sharp(input.sourcePath, { failOn: 'none' }).rotate();

  if (input.fit === 'contain') {
    const scale = Math.min(printRect.width / srcW, printRect.height / srcH); // mm per px
    const dpi = imageDpiInRect(srcW, srcH, 'contain', input.designRect, printRect);
    const targetW = Math.min(srcW, pixelsFor(srcW * scale, input.dpi));
    const targetH = Math.min(srcH, pixelsFor(srcH * scale, input.dpi));
    const info = await finish(
      base().resize(targetW, targetH, { fit: 'fill' }),
      outPath,
      input.quality,
    );
    return { path: outPath, width: info.width, height: info.height, effectiveDpi: dpi, objectFit: 'contain' };
  }

  if (input.fit === 'fill') {
    const dpi = imageDpiInRect(srcW, srcH, 'fill', input.designRect, printRect);
    const targetW = Math.min(srcW, pixelsFor(printRect.width, input.dpi));
    const targetH = Math.min(srcH, pixelsFor(printRect.height, input.dpi));
    const info = await finish(
      base().resize(targetW, targetH, { fit: 'fill' }),
      outPath,
      input.quality,
    );
    return { path: outPath, width: info.width, height: info.height, effectiveDpi: dpi, objectFit: 'fill' };
  }

  // cover (default)
  const crop = computeCoverCrop(
    srcW,
    srcH,
    input.designRect,
    printRect,
    input.zoom,
    input.panX,
    input.panY,
  );
  const dpi = effectiveDpi(crop.width, printRect.width);
  const targetW = Math.min(crop.width, pixelsFor(printRect.width, input.dpi));
  const targetH = Math.min(crop.height, pixelsFor(printRect.height, input.dpi));

  // Materialise the EXIF rotation so extract() works on oriented coordinates
  const rotated = await base().toBuffer();
  const info = await finish(
    sharp(rotated).extract(crop).resize(targetW, targetH, { fit: 'fill' }),
    outPath,
    input.quality,
  );
  return { path: outPath, width: info.width, height: info.height, effectiveDpi: dpi, objectFit: 'fill' };
}

async function finish(
  pipeline: sharp.Sharp,
  outPath: string,
  quality: number,
): Promise<sharp.OutputInfo> {
  return pipeline
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .jpeg({ quality: Math.min(100, Math.max(50, quality)), chromaSubsampling: '4:4:4', mozjpeg: false })
    .toFile(outPath);
}

function round(r: MmRect): number[] {
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1000) / 1000);
}
