import sharp from 'sharp';
import type { QualityMetrics, QualityIssue } from '@memoryink/core';

// ============================================
// Image Quality Assessment
// ============================================

/**
 * Assess the quality of an image.
 * Uses sharp's statistics and edge detection to compute sharpness,
 * exposure, noise and composition scores.
 */
export async function assessQuality(filePath: string): Promise<QualityMetrics> {
  const [sharpness, stats] = await Promise.all([
    computeSharpness(filePath),
    computeStats(filePath),
  ]);

  const exposure = stats.exposure;
  const noise = stats.noise;
  const composition = await computeComposition(filePath);

  // Build issues list
  const issues: QualityIssue[] = [];
  if (sharpness < 0.2) issues.push('blurry');
  if (exposure < 0.2) issues.push('underexposed');
  if (exposure > 0.85) issues.push('overexposed');
  if (noise > 0.6) issues.push('noisy');

  // Composite score: weighted average, penalise each issue
  const issuePenalty = issues.length * 0.1;
  const rawScore =
    sharpness * 0.4 +
    (1 - Math.abs(exposure - 0.5) * 2) * 0.35 +
    (1 - noise) * 0.15 +
    composition * 0.1;

  const overallScore = Math.max(0, Math.min(1, rawScore - issuePenalty));

  return {
    sharpness: round(sharpness),
    exposure: round(exposure),
    noise: round(noise),
    composition: round(composition),
    overallScore: round(overallScore),
    issues,
  };
}

// ============================================
// Sharpness via Laplacian variance
// ============================================

/**
 * Estimate sharpness by applying a Laplacian edge-detection kernel and
 * measuring the variance of the result. Higher variance = sharper image.
 */
async function computeSharpness(filePath: string): Promise<number> {
  // Downsample to at most 512px wide for speed
  const { data, info } = await sharp(filePath)
    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .grayscale()
    .convolve({
      width: 3,
      height: 3,
      kernel: [-1, -1, -1, -1, 8, -1, -1, -1, -1],
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = info.width * info.height;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < pixels; i++) {
    const v = data[i]!;
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / pixels;
  const variance = sumSq / pixels - mean * mean;

  // Typical sharp images have Laplacian variance 200-2000+ (raw pixel values 0-255)
  // Normalise to 0-1 with a cap at 1500
  return Math.min(1, variance / 1500);
}

// ============================================
// Exposure and noise via channel stats
// ============================================

interface BasicStats {
  exposure: number;
  noise: number;
}

async function computeStats(filePath: string): Promise<BasicStats> {
  const stats = await sharp(filePath)
    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .stats();

  // Mean luminance across all channels (0–255 → 0–1)
  const meanLuminance =
    (stats.channels[0]!.mean + stats.channels[1]!.mean + stats.channels[2]!.mean) / 3 / 255;

  // Noise proxy: average standard deviation across channels (normalised)
  // Higher stdev = noisier image in uniform areas (rough heuristic)
  const avgStd =
    (stats.channels[0]!.stdev + stats.channels[1]!.stdev + stats.channels[2]!.stdev) / 3;
  // stdev 0–80 covers most natural images; cap at 1
  const noise = Math.min(1, avgStd / 80);

  return { exposure: meanLuminance, noise };
}

// ============================================
// Composition – Rule of Thirds
// ============================================

/**
 * Score how well the subject lies near Rule of Thirds intersections.
 * We use the edge-density distribution in a 3×3 grid and reward
 * cells at the four intersection points.
 */
async function computeComposition(filePath: string): Promise<number> {
  const SIZE = 90; // divisible by 3
  const CELL = SIZE / 3;

  const { data } = await sharp(filePath)
    .resize(SIZE, SIZE, { fit: 'fill' })
    .grayscale()
    .convolve({ width: 3, height: 3, kernel: [-1, -1, -1, -1, 8, -1, -1, -1, -1] })
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Sum edge energy in each of the 9 cells
  const cells = Array.from({ length: 9 }, () => 0);
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      const cellRow = Math.floor(row / CELL);
      const cellCol = Math.floor(col / CELL);
      const idx = cellRow * 3 + cellCol;
      cells[idx]! += data[row * SIZE + col]!;
    }
  }

  const total = cells.reduce((a, b) => a + b, 0) || 1;

  // Rule-of-thirds intersections are at cells 1,1 / 1,2 / 2,1 / 2,2 (indices 4 = centre; intersections = 0,2,6,8 corners are bad; inner cross = 1,3,5,7; intersections = 1,3 / 5,7)
  // Cells 1,3,5,7 are the edge midpoints (weak thirds). Good: energy concentrated there.
  const thirds = (cells[1]! + cells[3]! + cells[5]! + cells[7]!) / total;

  // thirds is roughly 0-0.8; normalise
  return Math.min(1, thirds * 1.5);
}

// ============================================
// Batch assessment
// ============================================

export async function assessImagesBatch(
  filePaths: string[]
): Promise<Map<string, QualityMetrics>> {
  const results = new Map<string, QualityMetrics>();
  for (const fp of filePaths) {
    try {
      results.set(fp, await assessQuality(fp));
    } catch (err) {
      console.warn(`[quality] Failed to assess ${fp}:`, err);
    }
  }
  return results;
}

function round(v: number, decimals = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}
