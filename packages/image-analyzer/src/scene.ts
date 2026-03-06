import sharp from 'sharp';
import type { SceneAnalysis, SceneType, ExifData } from '@memoryink/core';

// ============================================
// Scene Detection (heuristic)
// ============================================

interface RgbStats {
  rMean: number;
  gMean: number;
  bMean: number;
  luminance: number;
}

async function getRgbStats(filePath: string): Promise<RgbStats> {
  const stats = await sharp(filePath)
    .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
    .stats();
  const r = stats.channels[0]!.mean / 255;
  const g = stats.channels[1]!.mean / 255;
  const b = stats.channels[2]!.mean / 255;
  return { rMean: r, gMean: g, bMean: b, luminance: (r + g + b) / 3 };
}

/**
 * Detect the scene type of an image using heuristics:
 * aspect ratio, colour distribution, brightness, and EXIF data.
 */
export async function detectScene(
  filePath: string,
  width: number,
  height: number,
  exif: ExifData = {}
): Promise<SceneAnalysis> {
  const { rMean, gMean, bMean, luminance } = await getRgbStats(filePath);

  const aspectRatio = width / height;

  // ── Scores for each scene type ──────────────────────────────────────────

  const scores: Record<SceneType, number> = {
    landscape: 0,
    portrait: 0,
    group: 0,
    indoor: 0,
    night: 0,
    food: 0,
    architecture: 0,
    unknown: 0.1, // baseline
  };

  // --- Night ---
  // Dark image (luminance < 0.25)
  if (luminance < 0.25) {
    scores.night += 0.6 + (0.25 - luminance) * 1.5;
  }

  // --- Landscape ---
  // Wide aspect ratio + sky (blue/cyan) or grass (green) tones
  const blueGreenDominance = bMean + gMean - rMean;
  const blueSkySaturation = bMean - gMean; // positive = more blue than green
  if (aspectRatio >= 1.2) {
    scores.landscape += 0.3;
    if (blueGreenDominance > 0.05) scores.landscape += 0.3;
    if (blueSkySaturation > 0.04) scores.landscape += 0.2; // blue sky
    if (gMean > rMean && gMean > bMean) scores.landscape += 0.15; // green vegetation
  }

  // --- Portrait ---
  // Tall image + warm skin tones (red > green > blue)
  const isTall = aspectRatio < 0.85;
  const skinToneScore = rMean > gMean && gMean > bMean ? rMean - bMean : 0;
  if (isTall) {
    scores.portrait += 0.3;
    if (skinToneScore > 0.05) scores.portrait += 0.4;
  }

  // --- Group ---
  // Similar to portrait but wider (multiple people side by side)
  if (aspectRatio >= 0.85 && aspectRatio <= 1.8 && skinToneScore > 0.04) {
    scores.group += 0.3 + skinToneScore;
  }

  // --- Indoor ---
  // EXIF flash fired, or warm/artificial colour cast (red-orange dominant)
  if (exif.orientation !== undefined) {
    // Having orientation suggests proper EXIF which often = consumer indoor photography
    scores.indoor += 0.1;
  }
  // Warm colour cast (incandescent/tungsten light)
  const warmth = rMean - bMean;
  if (warmth > 0.08 && luminance > 0.3) {
    scores.indoor += warmth * 2;
  }
  // Cool/neutral indoor fluorescent
  if (Math.abs(bMean - gMean) < 0.03 && luminance > 0.35 && luminance < 0.75) {
    scores.indoor += 0.2;
  }

  // --- Food ---
  // Close-up (square-ish crop) + warm saturated colours
  const saturation = Math.max(rMean, gMean, bMean) - Math.min(rMean, gMean, bMean);
  const isSquarish = aspectRatio > 0.8 && aspectRatio < 1.3;
  if (isSquarish && saturation > 0.12 && warmth > 0.04 && luminance > 0.4) {
    scores.food += 0.4 + saturation;
  }

  // --- Architecture ---
  // Wide-to-tall range + blue/gray tones + good exposure
  const grayness = 1 - saturation;
  if (grayness > 0.8 && luminance > 0.3 && luminance < 0.8) {
    scores.architecture += 0.4 + grayness * 0.3;
  }

  // ── Normalise and pick winner ────────────────────────────────────────────

  const entries = Object.entries(scores) as [SceneType, number][];
  const maxScore = Math.max(...entries.map(([, s]) => s));

  // Normalise so scores sum to 1
  const total = entries.reduce((a, [, s]) => a + Math.max(0, s), 0) || 1;
  const candidates = entries
    .map(([type, s]) => ({ type, score: Math.round((Math.max(0, s) / total) * 1000) / 1000 }))
    .sort((a, b) => b.score - a.score);

  const winner = candidates[0]!;

  return {
    type: winner.type,
    confidence: Math.min(1, Math.round((maxScore / (total || 1)) * 1000) / 1000),
    candidates,
  };
}

/**
 * Detect scenes for multiple images.
 */
export async function detectScenesBatch(
  images: { filePath: string; width: number; height: number; exif?: ExifData }[]
): Promise<Map<string, SceneAnalysis>> {
  const results = new Map<string, SceneAnalysis>();
  for (const img of images) {
    try {
      results.set(img.filePath, await detectScene(img.filePath, img.width, img.height, img.exif));
    } catch (err) {
      console.warn(`[scene] Failed for ${img.filePath}:`, err);
    }
  }
  return results;
}

/** Human-readable German label for a scene type */
export const SCENE_LABELS: Record<SceneType, string> = {
  landscape: 'Landschaft',
  portrait: 'Portrait',
  group: 'Gruppe',
  indoor: 'Innenraum',
  night: 'Nacht',
  food: 'Essen',
  architecture: 'Architektur',
  unknown: 'Unbekannt',
};
