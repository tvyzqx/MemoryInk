import sharp from 'sharp';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
  IMAGE_FILTER_MATRICES,
  computeCoverCrop,
  effectiveDpi,
  imageDpiInRect,
  pixelsFor,
  type ImageFilter,
  type ImageFit,
  type ImageRotation,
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
// * the slot's rotation, mirroring and colour filter are applied like in the editor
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
  rotation?: ImageRotation;
  flipX?: boolean;
  filter?: ImageFilter;
  /** Mix with a page colour (master background): `opacity` 0–1 of the image — no transparency in the PDF */
  blend?: { color: string; opacity: number };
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
          full.rotation ?? 0,
          full.flipX ?? false,
          full.filter ?? null,
          full.blend ?? null,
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

/** Source as the editor shows it: EXIF orientation, then slot rotation and mirroring */
interface Source {
  width: number;
  height: number;
  /** A fresh pipeline on the oriented source */
  open(): sharp.Sharp;
}

async function openSource(input: PrepareImageInput): Promise<Source> {
  const rotation = input.rotation ?? 0;
  // extract() (cover) needs the orientation materialised; plain resizes can stream
  if (!rotation && !input.flipX && input.fit !== 'cover') {
    const size = await getOrientedSize(input.sourcePath);
    // EXIF orientation is applied by rotate() (as the first operation)
    return { ...size, open: () => sharp(input.sourcePath, { failOn: 'none' }).rotate() };
  }
  // Materialise every step as raw sRGB pixels (no lossy re-encoding; sharp converts
  // embedded profiles such as Display P3 to sRGB on output)
  let img = await sharp(input.sourcePath, { failOn: 'none' })
    .rotate()
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const step = async (fn: (p: sharp.Sharp) => sharp.Sharp) => {
    img = await fn(sharp(img.data, { raw: rawInfo(img.info) })).raw().toBuffer({ resolveWithObject: true });
  };
  if (rotation) await step((p) => p.rotate(rotation));
  if (input.flipX) await step((p) => p.flop());
  const { data, info } = img;
  return { width: info.width, height: info.height, open: () => sharp(data, { raw: rawInfo(info) }) };
}

function rawInfo(info: sharp.OutputInfo): sharp.Raw {
  return { width: info.width, height: info.height, channels: info.channels as 1 | 2 | 3 | 4 };
}

async function doPrepare(input: PrepareImageInput, key: string): Promise<PreparedImage> {
  const src = await openSource(input);
  const { width: srcW, height: srcH } = src;
  const outPath = path.join(input.outDir, `img-${key}.jpg`);
  const { printRect } = input;
  const out = (pipeline: sharp.Sharp) => finish(pipeline, outPath, input.quality, input.filter, input.blend);

  if (input.fit === 'contain') {
    const scale = Math.min(printRect.width / srcW, printRect.height / srcH); // mm per px
    const dpi = imageDpiInRect(srcW, srcH, 'contain', input.designRect, printRect);
    const targetW = Math.min(srcW, pixelsFor(srcW * scale, input.dpi));
    const targetH = Math.min(srcH, pixelsFor(srcH * scale, input.dpi));
    const info = await out(src.open().resize(targetW, targetH, { fit: 'fill' }));
    return { path: outPath, width: info.width, height: info.height, effectiveDpi: dpi, objectFit: 'contain' };
  }

  if (input.fit === 'fill') {
    const dpi = imageDpiInRect(srcW, srcH, 'fill', input.designRect, printRect);
    const targetW = Math.min(srcW, pixelsFor(printRect.width, input.dpi));
    const targetH = Math.min(srcH, pixelsFor(printRect.height, input.dpi));
    const info = await out(src.open().resize(targetW, targetH, { fit: 'fill' }));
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

  const info = await out(src.open().extract(crop).resize(targetW, targetH, { fit: 'fill' }));
  return { path: outPath, width: info.width, height: info.height, effectiveDpi: dpi, objectFit: 'fill' };
}

async function finish(
  pipeline: sharp.Sharp,
  outPath: string,
  quality: number,
  filter?: ImageFilter,
  blend?: { color: string; opacity: number },
): Promise<sharp.OutputInfo> {
  const jpeg = { quality: Math.min(100, Math.max(50, quality)), chromaSubsampling: '4:4:4', mozjpeg: false } as const;
  const rgb = pipeline.flatten({ background: '#ffffff' }).toColourspace('srgb');
  if (blend && blend.opacity < 1) {
    // the same mix as CSS opacity over the page colour
    const { data, info } = await rgb.raw().toBuffer({ resolveWithObject: true });
    const { r, g, b } = hexToRgb(blend.color);
    const a = blend.opacity;
    return sharp(data, { raw: rawInfo(info) })
      .linear([a, a, a], [r, g, b].map((c) => c * (1 - a)))
      .jpeg(jpeg)
      .toFile(outPath);
  }
  const matrix = filter ? IMAGE_FILTER_MATRICES[filter] : undefined;
  if (!matrix) return rgb.jpeg(jpeg).toFile(outPath);
  // Colour matrix on the final sRGB pixels — the same values CSS grayscale()/sepia() use
  const { data, info } = await rgb.raw().toBuffer({ resolveWithObject: true });
  return sharp(data, { raw: rawInfo(info) }).recomb(matrix).jpeg(jpeg).toFile(outPath);
}

/** `#rgb` / `#rrggbb` (anything else: white) */
function hexToRgb(color: string): { r: number; g: number; b: number } {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const hex = short ? short.slice(1).map((c) => c + c).join('') : (/^#([0-9a-f]{6})$/i.exec(color)?.[1] ?? 'ffffff');
  const v = parseInt(hex, 16);
  return { r: v >> 16, g: (v >> 8) & 255, b: v & 255 };
}

function round(r: MmRect): number[] {
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1000) / 1000);
}
