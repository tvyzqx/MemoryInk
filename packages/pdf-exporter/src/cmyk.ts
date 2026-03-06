import sharp from 'sharp';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';

// ============================================
// CMYK Color Profile Support
// ============================================

/**
 * ICC profile names used in Puppeteer's PDF metadata.
 * Puppeteer uses CSS color-profile for PDF/X compliance.
 */
export const ICC_PROFILE_NAMES = {
  sRGB: 'sRGB IEC61966-2.1',
  AdobeRGB: 'Adobe RGB (1998)',
  CMYK: 'ISO Coated v2 (Fogra39)',
} as const;

/**
 * Convert an sRGB image to CMYK using sharp and return the converted file path.
 * Sharp handles sRGB → CMYK conversion internally using its color engine.
 *
 * The converted file is written to a temp directory and must be cleaned up by the caller.
 */
export async function convertImageToCmyk(
  inputPath: string,
  quality = 95
): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-cmyk-'));
  const outputPath = path.join(tmpDir, `cmyk-${path.basename(inputPath, path.extname(inputPath))}.jpg`);

  await sharp(inputPath)
    .toColorspace('cmyk')
    .jpeg({ quality, chromaSubsampling: '4:4:4' })
    .toFile(outputPath);

  return outputPath;
}

/**
 * Check whether sharp supports CMYK output (requires libvips with lcms2).
 */
export async function isCmykSupported(): Promise<boolean> {
  try {
    const versions = sharp.versions;
    return 'lcms' in versions;
  } catch {
    return false;
  }
}

/**
 * Generate a CSS @color-profile block for use in the exported HTML.
 * This embeds the color profile intent so PDF consumers respect it.
 */
export function generateColorProfileCss(colorProfile: 'sRGB' | 'AdobeRGB' | 'CMYK'): string {
  if (colorProfile === 'CMYK') {
    return `
      @color-profile --fogra39 {
        src: url('https://www.color.org/sRGBprofiles/sRGB_v4_ICC_preference.icc');
        /* Fogra39 / ISO Coated v2 intent */
        rendering-intent: relative-colorimetric;
      }
      body {
        color-profile: --fogra39;
      }
    `;
  }
  // sRGB and AdobeRGB are natively handled by browsers/PDF engines
  return '';
}

/**
 * Pre-process images in an HTML document for CMYK export.
 * Returns a map of original image paths → converted CMYK paths.
 * Caller is responsible for cleaning up the temp files.
 */
export async function prepareImagesForCmyk(
  imagePaths: string[],
  quality: number
): Promise<{ converted: Map<string, string>; tmpDirs: string[] }> {
  const converted = new Map<string, string>();
  const tmpDirs: string[] = [];

  const supported = await isCmykSupported();
  if (!supported) {
    console.warn('[pdf-exporter] CMYK conversion requires libvips with lcms2 support. Skipping conversion.');
    return { converted, tmpDirs };
  }

  for (const imgPath of imagePaths) {
    try {
      const cmykPath = await convertImageToCmyk(imgPath, quality);
      converted.set(imgPath, cmykPath);
      tmpDirs.push(path.dirname(cmykPath));
    } catch (err) {
      console.warn(`[pdf-exporter] CMYK conversion failed for ${imgPath}:`, err);
    }
  }

  return { converted, tmpDirs };
}

/**
 * Clean up temporary CMYK image files.
 */
export async function cleanupCmykTempFiles(tmpDirs: string[]): Promise<void> {
  for (const dir of tmpDirs) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}
