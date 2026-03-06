import sharp from 'sharp';
import exifReader from 'exif-reader';
import {
  ImageMetadata,
  ExifData,
  GpsCoordinates,
  ImageOrientation,
  getImageOrientation,
  SortCriterion,
  SortConfig,
  GroupConfig,
} from '@memoryink/core';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

// ============================================
// Image Analysis Functions
// ============================================

/**
 * Analyze an image file and extract metadata including EXIF data
 */
export async function analyzeImage(filePath: string): Promise<ImageMetadata> {
  const image = sharp(filePath);
  const metadata = await image.metadata();
  const stats = await fs.stat(filePath);

  let exif: ExifData = {};

  if (metadata.exif) {
    try {
      const exifData = exifReader(metadata.exif);
      exif = parseExifData(exifData);
    } catch {
      // EXIF parsing failed, continue with empty exif
    }
  }

  return {
    filename: path.basename(filePath),
    path: filePath,
    width: metadata.width ?? 0,
    height: metadata.height ?? 0,
    fileSize: stats.size,
    mimeType: `image/${metadata.format ?? 'unknown'}`,
    exif,
  };
}

/**
 * Parse raw EXIF data into our ExifData structure
 */
function parseExifData(raw: Record<string, unknown>): ExifData {
  const exif: ExifData = {};
  const exifData = raw.exif as Record<string, unknown> | undefined;
  const image = raw.Image as Record<string, unknown> | undefined;
  const gps = raw.gps as Record<string, unknown> | undefined;

  // Date taken
  if (exifData?.DateTimeOriginal) {
    exif.dateTaken = new Date(exifData.DateTimeOriginal as string);
  }

  // Camera info
  if (image?.Make) {
    exif.make = String(image.Make);
  }
  if (image?.Model) {
    exif.model = String(image.Model);
  }

  // Orientation
  if (image?.Orientation) {
    exif.orientation = Number(image.Orientation);
  }

  // Camera settings
  if (exifData?.ISO) {
    exif.iso = Number(exifData.ISO);
  }
  if (exifData?.FNumber) {
    exif.aperture = Number(exifData.FNumber);
  }
  if (exifData?.ExposureTime) {
    exif.shutterSpeed = Number(exifData.ExposureTime);
  }
  if (exifData?.FocalLength) {
    exif.focalLength = Number(exifData.FocalLength);
  }

  // GPS
  if (gps?.GPSLatitude && gps?.GPSLongitude) {
    const lat = gps.GPSLatitude as number;
    const lon = gps.GPSLongitude as number;
    const latRef = gps.GPSLatitudeRef as string;
    const lonRef = gps.GPSLongitudeRef as string;

    exif.gps = {
      latitude: latRef === 'S' ? -lat : lat,
      longitude: lonRef === 'W' ? -lon : lon,
      altitude: gps.GPSAltitude as number | undefined,
    };
  }

  return exif;
}

/**
 * Generate a thumbnail for an image
 */
export async function generateThumbnail(
  filePath: string,
  outputPath: string,
  size = 300
): Promise<string> {
  await sharp(filePath)
    .resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toFile(outputPath);

  return outputPath;
}

/**
 * Get the orientation of an image
 */
export async function getOrientation(filePath: string): Promise<ImageOrientation> {
  const metadata = await sharp(filePath).metadata();
  return getImageOrientation(metadata.width ?? 1, metadata.height ?? 1);
}

// ============================================
// Sorting Functions
// ============================================

/**
 * Sort images by a given criterion
 */
export function sortImages(
  images: ImageMetadata[],
  config: SortConfig
): ImageMetadata[] {
  const sorted = [...images].sort((a, b) => {
    let comparison = 0;

    switch (config.criterion) {
      case 'date':
        const dateA = a.exif.dateTaken?.getTime() ?? 0;
        const dateB = b.exif.dateTaken?.getTime() ?? 0;
        comparison = dateA - dateB;
        break;

      case 'filename':
        comparison = a.filename.localeCompare(b.filename);
        break;

      case 'orientation':
        const orientA = getImageOrientation(a.width, a.height);
        const orientB = getImageOrientation(b.width, b.height);
        comparison = orientA.localeCompare(orientB);
        break;

      case 'camera':
        const camA = `${a.exif.make ?? ''} ${a.exif.model ?? ''}`.trim();
        const camB = `${b.exif.make ?? ''} ${b.exif.model ?? ''}`.trim();
        comparison = camA.localeCompare(camB);
        break;

      case 'location':
        // Sort by latitude, then longitude
        const locA = a.exif.gps;
        const locB = b.exif.gps;
        if (!locA && !locB) comparison = 0;
        else if (!locA) comparison = 1;
        else if (!locB) comparison = -1;
        else {
          comparison = locA.latitude - locB.latitude || locA.longitude - locB.longitude;
        }
        break;
    }

    return config.direction === 'desc' ? -comparison : comparison;
  });

  return sorted;
}

// ============================================
// Grouping Functions
// ============================================

export interface ImageGroup {
  key: string;
  label: string;
  images: ImageMetadata[];
}

/**
 * Group images by a given criterion
 */
export function groupImages(
  images: ImageMetadata[],
  config: GroupConfig
): ImageGroup[] {
  const groups = new Map<string, ImageMetadata[]>();

  for (const image of images) {
    const key = getGroupKey(image, config.groupBy);
    const existing = groups.get(key) ?? [];
    existing.push(image);
    groups.set(key, existing);
  }

  const result: ImageGroup[] = [];
  for (const [key, groupImages] of groups) {
    const sortedImages = config.sortWithin
      ? sortImages(groupImages, config.sortWithin)
      : groupImages;

    result.push({
      key,
      label: getGroupLabel(key, config.groupBy),
      images: sortedImages,
    });
  }

  // Sort groups by their key
  result.sort((a, b) => a.key.localeCompare(b.key));

  return result;
}

function getGroupKey(image: ImageMetadata, criterion: SortCriterion): string {
  switch (criterion) {
    case 'date':
      if (!image.exif.dateTaken) return 'unknown';
      return image.exif.dateTaken.toISOString().split('T')[0] ?? 'unknown';

    case 'orientation':
      return getImageOrientation(image.width, image.height);

    case 'camera':
      return `${image.exif.make ?? 'Unknown'} ${image.exif.model ?? ''}`.trim();

    case 'location':
      if (!image.exif.gps) return 'unknown';
      // Round to ~1km precision
      const lat = Math.round(image.exif.gps.latitude * 10) / 10;
      const lon = Math.round(image.exif.gps.longitude * 10) / 10;
      return `${lat},${lon}`;

    case 'filename':
      // Group by first letter
      return image.filename[0]?.toUpperCase() ?? 'unknown';

    default:
      return 'default';
  }
}

function getGroupLabel(key: string, criterion: SortCriterion): string {
  switch (criterion) {
    case 'date':
      if (key === 'unknown') return 'Unbekanntes Datum';
      return new Date(key).toLocaleDateString('de-DE', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });

    case 'orientation':
      const labels: Record<string, string> = {
        landscape: 'Querformat',
        portrait: 'Hochformat',
        square: 'Quadratisch',
      };
      return labels[key] ?? key;

    case 'camera':
      return key === 'Unknown' ? 'Unbekannte Kamera' : key;

    case 'location':
      return key === 'unknown' ? 'Ohne GPS' : `Standort ${key}`;

    default:
      return key;
  }
}

// ============================================
// Batch Processing
// ============================================

/**
 * Analyze multiple images
 */
export async function analyzeImages(filePaths: string[]): Promise<ImageMetadata[]> {
  const results: ImageMetadata[] = [];

  for (const filePath of filePaths) {
    try {
      const metadata = await analyzeImage(filePath);
      results.push(metadata);
    } catch (error) {
      console.error(`Failed to analyze ${filePath}:`, error);
    }
  }

  return results;
}

/**
 * Supported image formats
 */
export const SUPPORTED_FORMATS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.tiff',
  '.tif',
  '.heic',
  '.heif',
];

/**
 * Check if a file is a supported image format
 */
export function isSupportedImage(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_FORMATS.includes(ext);
}


// ============================================
// Re-exports for new analysis modules
// ============================================

export { assessQuality, assessImagesBatch } from './quality.js';
export { detectScene, detectScenesBatch, SCENE_LABELS } from './scene.js';
export { detectFaces, detectFacesBatch, groupByFacePresence, downloadFaceModels } from './faces.js';
export type { FaceDetectionOptions, FaceGroup } from './faces.js';
export { computeHash, hammingDistance, detectDuplicates, findDuplicatesInProject } from './duplicates.js';
export type { DuplicateDetectionOptions, DuplicateGroup } from './duplicates.js';
export { scoreImage, selectHighlights, autoSelectHighlights } from './highlights.js';
export type { ImageScore, ScoreImageOptions, HighlightSelectionOptions } from './highlights.js';
