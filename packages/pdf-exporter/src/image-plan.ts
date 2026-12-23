import { computeCoverCrop, effectiveDpi, imageDpiInRect, pixelsFor, rotatedSize, type MmRect } from '@memoryink/core';
import type { PrepareImageInput } from './image-types.js';

// ============================================
// Image preparation — the arithmetic shared by server (sharp) and browser (canvas)
// ============================================

export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ImagePlan {
  /** Part of the source (after EXIF orientation, slot rotation and mirroring) that is printed */
  crop: PixelBox;
  /** Output pixel size (never larger than the crop) */
  width: number;
  height: number;
  effectiveDpi: number;
  objectFit: 'fill' | 'contain';
}

/** What to cut out and how large the result is; `srcW`/`srcH` as the editor shows the image */
export function planImage(srcW: number, srcH: number, input: PrepareImageInput, dpi: number): ImagePlan {
  const { designRect, printRect } = input;
  const full: PixelBox = { left: 0, top: 0, width: srcW, height: srcH };

  if (input.fit === 'contain') {
    const scale = Math.min(printRect.width / srcW, printRect.height / srcH); // mm per px
    return {
      crop: full,
      width: Math.min(srcW, pixelsFor(srcW * scale, dpi)),
      height: Math.min(srcH, pixelsFor(srcH * scale, dpi)),
      effectiveDpi: imageDpiInRect(srcW, srcH, 'contain', designRect, printRect),
      objectFit: 'contain',
    };
  }

  if (input.fit === 'fill') {
    return {
      crop: full,
      width: Math.min(srcW, pixelsFor(printRect.width, dpi)),
      height: Math.min(srcH, pixelsFor(printRect.height, dpi)),
      effectiveDpi: imageDpiInRect(srcW, srcH, 'fill', designRect, printRect),
      objectFit: 'fill',
    };
  }

  // cover (default)
  const crop = computeCoverCrop(srcW, srcH, designRect, printRect, input.zoom, input.panX, input.panY, input.cropX, input.cropY);
  return {
    crop,
    width: Math.min(crop.width, pixelsFor(printRect.width, dpi)),
    height: Math.min(crop.height, pixelsFor(printRect.height, dpi)),
    effectiveDpi: effectiveDpi(crop.width, printRect.width),
    objectFit: 'fill',
  };
}

/**
 * The crop in the pixels of the image before slot rotation (clockwise) and mirroring — a canvas
 * draws from the unrotated source. `width`/`height`: size of that source.
 */
export function cropInSource(crop: PixelBox, width: number, height: number, rotation = 0, flipX = false): PixelBox {
  const shown = rotatedSize(width, height, rotation);
  const x = flipX ? shown.width - crop.left - crop.width : crop.left;
  const y = crop.top;
  const { width: w, height: h } = crop;
  switch (rotation) {
    case 90:
      return { left: y, top: height - x - w, width: h, height: w };
    case 180:
      return { left: width - x - w, top: height - y - h, width: w, height: h };
    case 270:
      return { left: width - y - h, top: x, width: h, height: w };
    default:
      return { left: x, top: y, width: w, height: h };
  }
}

/** Same key = same result within one export run (image, crop, size and look) */
export function prepareKey(input: PrepareImageInput): string {
  return JSON.stringify([
    input.sourcePath,
    round(input.designRect),
    round(input.printRect),
    input.fit,
    input.zoom ?? 1,
    input.panX ?? 0.5,
    input.panY ?? 0.5,
    input.cropX ?? 0.5,
    input.cropY ?? 0.5,
    input.rotation ?? 0,
    input.flipX ?? false,
    input.filter ?? null,
    input.blend ?? null,
  ]);
}

/** JPEG quality (percent) really used for prepared images */
export function jpegQualityFor(quality: number): number {
  return Math.min(100, Math.max(50, quality));
}

/** `#rgb` / `#rrggbb` (anything else: white) */
export function hexToRgb(color: string): { r: number; g: number; b: number } {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const hex = short ? short.slice(1).map((c) => c + c).join('') : (/^#([0-9a-f]{6})$/i.exec(color)?.[1] ?? 'ffffff');
  const v = parseInt(hex, 16);
  return { r: v >> 16, g: (v >> 8) & 255, b: v & 255 };
}

function round(r: MmRect): number[] {
  return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 1000) / 1000);
}
