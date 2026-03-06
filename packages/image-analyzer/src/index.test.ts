import { describe, it, expect } from 'vitest';
import { sortImages, groupImages, isSupportedImage, SUPPORTED_FORMATS } from './index.js';
import type { ImageMetadata } from '@memoryink/core';

// ============================================
// Helpers
// ============================================

function makeImage(overrides: Partial<ImageMetadata> = {}): ImageMetadata {
  return {
    filename: 'photo.jpg',
    path: '/photos/photo.jpg',
    width: 1920,
    height: 1080,
    fileSize: 2_000_000,
    mimeType: 'image/jpeg',
    exif: {},
    ...overrides,
  };
}

const landscape = makeImage({ filename: 'landscape.jpg', path: '/landscape.jpg', width: 1920, height: 1080 });
const portrait = makeImage({ filename: 'portrait.jpg', path: '/portrait.jpg', width: 1080, height: 1920 });
const square = makeImage({ filename: 'square.jpg', path: '/square.jpg', width: 1000, height: 1000 });

const imageWithDate = (dateStr: string, filename: string) =>
  makeImage({ filename, path: `/${filename}`, exif: { dateTaken: new Date(dateStr) } });

const imageWithCamera = (make: string, model: string, filename: string) =>
  makeImage({ filename, path: `/${filename}`, exif: { make, model } });

// ============================================
// sortImages
// ============================================

describe('sortImages', () => {
  describe('by filename', () => {
    it('sorts ascending', () => {
      const images = [portrait, square, landscape];
      const sorted = sortImages(images, { criterion: 'filename', direction: 'asc' });
      expect(sorted.map((i) => i.filename)).toEqual(['landscape.jpg', 'portrait.jpg', 'square.jpg']);
    });

    it('sorts descending', () => {
      const images = [portrait, square, landscape];
      const sorted = sortImages(images, { criterion: 'filename', direction: 'desc' });
      expect(sorted.map((i) => i.filename)).toEqual(['square.jpg', 'portrait.jpg', 'landscape.jpg']);
    });
  });

  describe('by date', () => {
    it('sorts ascending', () => {
      const a = imageWithDate('2023-01-01', 'a.jpg');
      const b = imageWithDate('2024-06-15', 'b.jpg');
      const c = imageWithDate('2022-12-31', 'c.jpg');
      const sorted = sortImages([a, b, c], { criterion: 'date', direction: 'asc' });
      expect(sorted.map((i) => i.filename)).toEqual(['c.jpg', 'a.jpg', 'b.jpg']);
    });

    it('sorts descending', () => {
      const a = imageWithDate('2023-01-01', 'a.jpg');
      const b = imageWithDate('2024-06-15', 'b.jpg');
      const sorted = sortImages([a, b], { criterion: 'date', direction: 'desc' });
      expect(sorted.map((i) => i.filename)).toEqual(['b.jpg', 'a.jpg']);
    });

    it('places images without date first (date = 0) in ascending sort', () => {
      const noDate = makeImage({ filename: 'nodate.jpg' });
      const withDate = imageWithDate('2023-01-01', 'withdate.jpg');
      const sorted = sortImages([withDate, noDate], { criterion: 'date', direction: 'asc' });
      expect(sorted[0]!.filename).toBe('nodate.jpg');
    });
  });

  describe('by orientation', () => {
    it('sorts alphabetically by orientation string', () => {
      const sorted = sortImages([portrait, square, landscape], {
        criterion: 'orientation',
        direction: 'asc',
      });
      // 'landscape' < 'portrait' < 'square'
      expect(sorted.map((i) => i.filename)).toEqual(['landscape.jpg', 'portrait.jpg', 'square.jpg']);
    });
  });

  describe('by camera', () => {
    it('sorts by make + model', () => {
      const canon = imageWithCamera('Canon', 'EOS 90D', 'canon.jpg');
      const apple = imageWithCamera('Apple', 'iPhone 15', 'apple.jpg');
      const sony = imageWithCamera('Sony', 'A7 IV', 'sony.jpg');
      const sorted = sortImages([canon, apple, sony], { criterion: 'camera', direction: 'asc' });
      expect(sorted.map((i) => i.filename)).toEqual(['apple.jpg', 'canon.jpg', 'sony.jpg']);
    });
  });

  describe('by location', () => {
    it('sorts by latitude first', () => {
      const a = makeImage({ filename: 'a.jpg', exif: { gps: { latitude: 10, longitude: 20 } } });
      const b = makeImage({ filename: 'b.jpg', exif: { gps: { latitude: 5, longitude: 20 } } });
      const c = makeImage({ filename: 'c.jpg', exif: { gps: { latitude: 15, longitude: 20 } } });
      const sorted = sortImages([a, b, c], { criterion: 'location', direction: 'asc' });
      expect(sorted.map((i) => i.filename)).toEqual(['b.jpg', 'a.jpg', 'c.jpg']);
    });

    it('places images without GPS at the end (asc)', () => {
      const noGps = makeImage({ filename: 'nogps.jpg' });
      const withGps = makeImage({ filename: 'withgps.jpg', exif: { gps: { latitude: 10, longitude: 20 } } });
      const sorted = sortImages([withGps, noGps], { criterion: 'location', direction: 'asc' });
      expect(sorted[1]!.filename).toBe('nogps.jpg');
    });
  });

  it('does not mutate the original array', () => {
    const images = [portrait, landscape];
    sortImages(images, { criterion: 'filename', direction: 'asc' });
    expect(images[0]!.filename).toBe('portrait.jpg');
  });
});

// ============================================
// groupImages
// ============================================

describe('groupImages', () => {
  describe('by orientation', () => {
    it('groups into landscape, portrait, square', () => {
      const groups = groupImages([landscape, portrait, square], { groupBy: 'orientation' });
      const keys = groups.map((g) => g.key).sort();
      expect(keys).toEqual(['landscape', 'portrait', 'square']);
    });

    it('each image appears in exactly one group', () => {
      const groups = groupImages([landscape, portrait, square], { groupBy: 'orientation' });
      const total = groups.reduce((sum, g) => sum + g.images.length, 0);
      expect(total).toBe(3);
    });

    it('uses localized labels', () => {
      const groups = groupImages([landscape], { groupBy: 'orientation' });
      expect(groups[0]!.label).toBe('Querformat');
    });
  });

  describe('by date', () => {
    it('groups by day (YYYY-MM-DD)', () => {
      const a = imageWithDate('2023-06-15T10:00:00', 'a.jpg');
      const b = imageWithDate('2023-06-15T18:00:00', 'b.jpg');
      const c = imageWithDate('2023-06-16T09:00:00', 'c.jpg');
      const groups = groupImages([a, b, c], { groupBy: 'date' });
      expect(groups).toHaveLength(2);
      const june15 = groups.find((g) => g.key === '2023-06-15');
      expect(june15?.images).toHaveLength(2);
    });

    it('places images without date in unknown group', () => {
      const noDate = makeImage({ filename: 'nodate.jpg' });
      const groups = groupImages([noDate], { groupBy: 'date' });
      expect(groups[0]!.key).toBe('unknown');
      expect(groups[0]!.label).toBe('Unbekanntes Datum');
    });
  });

  describe('by camera', () => {
    it('groups by make + model', () => {
      const a = imageWithCamera('Canon', 'EOS 90D', 'a.jpg');
      const b = imageWithCamera('Canon', 'EOS 90D', 'b.jpg');
      const c = imageWithCamera('Sony', 'A7 IV', 'c.jpg');
      const groups = groupImages([a, b, c], { groupBy: 'camera' });
      expect(groups).toHaveLength(2);
      const canon = groups.find((g) => g.key === 'Canon EOS 90D');
      expect(canon?.images).toHaveLength(2);
    });
  });

  it('sorts within groups when sortWithin is set', () => {
    const a = imageWithDate('2023-06-15T10:00:00', 'b_photo.jpg');
    const b = imageWithDate('2023-06-15T18:00:00', 'a_photo.jpg');
    const groups = groupImages([a, b], {
      groupBy: 'date',
      sortWithin: { criterion: 'filename', direction: 'asc' },
    });
    expect(groups[0]!.images[0]!.filename).toBe('a_photo.jpg');
  });
});

// ============================================
// isSupportedImage
// ============================================

describe('isSupportedImage', () => {
  it.each(['.jpg', '.jpeg', '.png', '.webp', '.tiff', '.tif', '.heic', '.heif'])(
    'returns true for %s',
    (ext) => {
      expect(isSupportedImage(`photo${ext}`)).toBe(true);
    }
  );

  it('is case-insensitive', () => {
    expect(isSupportedImage('photo.JPG')).toBe(true);
    expect(isSupportedImage('photo.PNG')).toBe(true);
    expect(isSupportedImage('photo.HEIC')).toBe(true);
  });

  it('returns false for unsupported extensions', () => {
    expect(isSupportedImage('photo.gif')).toBe(false);
    expect(isSupportedImage('photo.bmp')).toBe(false);
    expect(isSupportedImage('document.pdf')).toBe(false);
    expect(isSupportedImage('video.mp4')).toBe(false);
  });

  it('returns false for files without extension', () => {
    expect(isSupportedImage('photo')).toBe(false);
  });
});

// ============================================
// SUPPORTED_FORMATS
// ============================================

describe('SUPPORTED_FORMATS', () => {
  it('is an array of lowercase extensions starting with dot', () => {
    for (const fmt of SUPPORTED_FORMATS) {
      expect(fmt).toMatch(/^\.[a-z]+$/);
    }
  });

  it('includes common formats', () => {
    expect(SUPPORTED_FORMATS).toContain('.jpg');
    expect(SUPPORTED_FORMATS).toContain('.png');
    expect(SUPPORTED_FORMATS).toContain('.webp');
  });
});
