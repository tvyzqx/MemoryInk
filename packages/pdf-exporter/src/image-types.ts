import type { ImageFilter, ImageFit, ImageRotation, MmRect } from '@memoryink/core';

// ============================================
// Image preparation — interface shared by server (sharp) and browser (canvas)
// ============================================

export interface PrepareImageInput {
  /** Source as returned by the platform (server: file path, browser: image id) */
  sourcePath: string;
  designRect: MmRect;
  printRect: MmRect;
  fit: ImageFit;
  zoom?: number;
  panX?: number;
  panY?: number;
  cropX?: number;
  cropY?: number;
  rotation?: ImageRotation;
  flipX?: boolean;
  filter?: ImageFilter;
  /** Mix with a page colour (master background): `opacity` 0–1 of the image — no transparency in the PDF */
  blend?: { color: string; opacity: number };
}

export interface PreparedImage {
  /** Reference for ImageSource.load() (server: file path) */
  path: string;
  /** Output pixel size */
  width: number;
  height: number;
  /** Effective print resolution of the source material */
  effectiveDpi: number;
  /** CSS object-fit to use when placing the prepared image */
  objectFit: 'fill' | 'contain';
}

/** Crops and scales one image to exactly what is printed */
export interface ImagePreparation {
  prepare(input: PrepareImageInput): Promise<PreparedImage>;
}
