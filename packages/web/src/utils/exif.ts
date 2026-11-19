import exifr from 'exifr';
import type { ExifData } from '@memoryink/core';

/**
 * Read the relevant EXIF fields from a photo in the browser.
 * Falls back to the file's modification date when no capture date exists.
 */
export async function readExif(file: File): Promise<ExifData> {
  const fallback: ExifData = { dateTaken: new Date(file.lastModified) };
  try {
    const tags = await exifr.parse(file, {
      // the GPS tags must be picked as well, otherwise exifr computes no latitude/longitude
      pick: [
        'DateTimeOriginal', 'CreateDate', 'Make', 'Model', 'Orientation', 'ISO', 'FNumber', 'ExposureTime', 'FocalLength',
        'GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef',
      ],
      gps: true,
      translateValues: false,
    });
    if (!tags) return fallback;
    const date: unknown = tags.DateTimeOriginal ?? tags.CreateDate;
    return {
      dateTaken: date instanceof Date && !isNaN(date.getTime()) ? date : fallback.dateTaken,
      make: typeof tags.Make === 'string' ? tags.Make.trim() : undefined,
      model: typeof tags.Model === 'string' ? tags.Model.trim() : undefined,
      orientation: typeof tags.Orientation === 'number' ? tags.Orientation : undefined,
      iso: typeof tags.ISO === 'number' ? tags.ISO : undefined,
      aperture: typeof tags.FNumber === 'number' ? tags.FNumber : undefined,
      shutterSpeed: typeof tags.ExposureTime === 'number' ? tags.ExposureTime : undefined,
      focalLength: typeof tags.FocalLength === 'number' ? tags.FocalLength : undefined,
      gps:
        typeof tags.latitude === 'number' && typeof tags.longitude === 'number'
          ? { latitude: tags.latitude, longitude: tags.longitude }
          : undefined,
    };
  } catch {
    return fallback;
  }
}
