/**
 * Image preparation in the browser: the same crop, size, rotation, mirroring, filter and mix as
 * images.ts of pdf-exporter (sharp) — planImage() does the arithmetic for both. Runs in the
 * export worker.
 */

import { IMAGE_FILTER_MATRICES, rotatedSize, type ImageFilter } from '@memoryink/core';
import {
  cropInSource,
  hexToRgb,
  jpegQualityFor,
  planImage,
  prepareKey,
  type ImagePreparation,
  type ImageSource,
  type PreparedImage,
  type PrepareImageInput,
} from '@memoryink/pdf-exporter/browser';

export class CanvasImagePreparer implements ImagePreparation {
  private readonly cache = new Map<string, Promise<PreparedImage>>();
  /** Originals are decoded one after the other: a 50 MP photo takes 200 MB */
  private queue: Promise<unknown> = Promise.resolve();
  /** The last decoded original — often used again (cover and page, both halves of a spread) */
  private last: { id: string; bitmap: ImageBitmap } | null = null;

  constructor(
    private readonly originals: ReadonlyMap<string, Blob>,
    private readonly prepared: PreparedImageStore,
    private readonly dpi: number,
    private readonly quality: number,
    private readonly onPrepared?: (imageId: string) => void,
  ) {}

  prepare(input: PrepareImageInput): Promise<PreparedImage> {
    const key = prepareKey(input);
    let pending = this.cache.get(key);
    if (!pending) {
      pending = this.queue.then(() => this.run(input, key));
      this.queue = pending.catch(() => undefined);
      this.cache.set(key, pending);
    }
    return pending;
  }

  /** Free the decoded original */
  close(): void {
    this.last?.bitmap.close();
    this.last = null;
  }

  private async open(id: string): Promise<ImageBitmap> {
    if (this.last?.id === id) return this.last.bitmap;
    this.close();
    const blob = this.originals.get(id);
    if (!blob) throw new Error('Original fehlt auf diesem Gerät');
    let bitmap: ImageBitmap;
    try {
      // EXIF orientation applied, embedded profiles (Display P3 …) converted when drawn
      bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch {
      throw new Error('Der Browser kann dieses Bildformat nicht lesen');
    }
    this.last = { id, bitmap };
    return bitmap;
  }

  private async run(input: PrepareImageInput, key: string): Promise<PreparedImage> {
    const bitmap = await this.open(input.sourcePath);
    const rotation = input.rotation ?? 0;
    const shown = rotatedSize(bitmap.width, bitmap.height, rotation);
    const plan = planImage(shown.width, shown.height, input, this.dpi);
    const { width, height } = plan;

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: Boolean(input.filter || input.blend) });
    if (!ctx) throw new Error('Kein Canvas verfügbar');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    // Browsers limit the canvas size; beyond it some silently draw nothing
    if (ctx.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) {
      throw new Error('Das Bild ist für dieses Gerät zu groß — kleinere Auflösung wählen oder auf dem Server exportieren');
    }

    const src = cropInSource(plan.crop, bitmap.width, bitmap.height, rotation, input.flipX);
    const swapped = rotation === 90 || rotation === 270;
    const drawW = swapped ? height : width;
    const drawH = swapped ? width : height;
    // exact matrices instead of rotate(): edges stay on whole pixels
    const cos = rotation === 0 ? 1 : rotation === 180 ? -1 : 0;
    const sin = rotation === 90 ? 1 : rotation === 270 ? -1 : 0;
    const flip = input.flipX ? -1 : 1;
    ctx.setTransform(flip * cos, sin, flip * -sin, cos, width / 2, height / 2);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, src.left, src.top, src.width, src.height, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.resetTransform();
    applyLook(ctx, width, height, input.filter, input.blend);

    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: jpegQualityFor(this.quality) / 100 });
    canvas.width = canvas.height = 0; // free the pixels now, not at the next garbage collection
    this.prepared.set(key, blob);
    this.onPrepared?.(input.sourcePath);
    return { path: key, width, height, effectiveDpi: plan.effectiveDpi, objectFit: plan.objectFit };
  }
}

/** Mix with the page colour or colour matrix on the final sRGB pixels, as images.ts does */
function applyLook(
  ctx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  filter?: ImageFilter,
  blend?: { color: string; opacity: number },
): void {
  const mix = blend && blend.opacity < 1 ? blend : undefined;
  const matrix = !mix && filter ? IMAGE_FILTER_MATRICES[filter] : undefined;
  if (!mix && !matrix) return;
  const image = ctx.getImageData(0, 0, width, height);
  const d = image.data; // clamped and rounded on write
  if (mix) {
    const { r, g, b } = hexToRgb(mix.color);
    const a = mix.opacity;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = d[i]! * a + r * (1 - a);
      d[i + 1] = d[i + 1]! * a + g * (1 - a);
      d[i + 2] = d[i + 2]! * a + b * (1 - a);
    }
  } else if (matrix) {
    const [mr, mg, mb] = matrix;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!;
      const g = d[i + 1]!;
      const b = d[i + 2]!;
      d[i] = mr[0] * r + mr[1] * g + mr[2] * b;
      d[i + 1] = mg[0] * r + mg[1] * g + mg[2] * b;
      d[i + 2] = mb[0] * r + mb[1] * g + mb[2] * b;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/** Prepared JPEGs until they are written into the PDF (Blobs: the browser may keep them on disk) */
export class PreparedImageStore implements ImageSource {
  private readonly blobs = new Map<string, Blob>();

  set(key: string, blob: Blob): void {
    this.blobs.set(key, blob);
  }

  async load(key: string): Promise<Uint8Array> {
    const blob = this.blobs.get(key);
    if (!blob) throw new Error(`Bild fehlt: ${key}`);
    return new Uint8Array(await blob.arrayBuffer());
  }
}
