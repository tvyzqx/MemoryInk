import type { ProjectImage, QualityMetrics, SceneAnalysis, FaceDetectionResult, ImageScore } from '@memoryink/core';
export type { ImageScore };

// ============================================
// Automatic Highlight Selection
// ============================================

export interface ScoreImageOptions {
  /** Weight for image quality score (default: 0.5) */
  qualityWeight?: number;
  /** Weight for scene confidence (default: 0.3) */
  sceneWeight?: number;
  /** Weight for face presence (default: 0.2) */
  faceWeight?: number;
}

/**
 * Compute a composite highlight score (0–1) for a single image.
 *
 * - Quality: average of sharpness, exposure (inverted distance from 0.5), and inverse noise
 * - Scene: confidence score from scene detection (higher = more recognizable scene)
 * - Faces: 1 if faces detected, 0.5 if unknown, 0 if none
 */
export function scoreImage(
  imageId: string,
  quality: QualityMetrics | null,
  scene: SceneAnalysis | null,
  faces: FaceDetectionResult | null,
  options: ScoreImageOptions = {}
): ImageScore {
  const qw = options.qualityWeight ?? 0.5;
  const sw = options.sceneWeight ?? 0.3;
  const fw = options.faceWeight ?? 0.2;

  // Quality sub-score
  let qualityScore = 0.5;
  if (quality) {
    // Exposure: 1.0 when mean=0.5, drops toward 0 at extremes
    const exposureScore = 1 - Math.abs((quality.exposure ?? 0.5) - 0.5) * 2;
    // Sharpness: normalize assuming 0.7+ is excellent
    const sharpnessScore = Math.min(1, (quality.sharpness ?? 0) / 0.7);
    // Noise: inverted (lower noise = higher score)
    const noiseScore = 1 - Math.min(1, quality.noise ?? 0);
    qualityScore = (exposureScore + sharpnessScore + noiseScore) / 3;
  }

  // Scene sub-score
  let sceneScore = 0.5;
  if (scene) {
    sceneScore = scene.confidence;
    // Boost photos of people a bit more
    if (scene.type === 'portrait' || scene.type === 'group') {
      sceneScore = Math.min(1, sceneScore + 0.1);
    }
  }

  // Face sub-score
  let faceScore = 0.5;
  if (faces) {
    if (faces.faceCount > 0) {
      faceScore = 1.0;
    } else if (!faces.available) {
      faceScore = 0.5; // heuristic fallback, uncertain
    } else {
      faceScore = 0.0;
    }
  }

  const total = qw * qualityScore + sw * sceneScore + fw * faceScore;

  return {
    imageId,
    score: Math.round(total * 1000) / 1000,
    breakdown: {
      quality: Math.round(qualityScore * 1000) / 1000,
      scene: Math.round(sceneScore * 1000) / 1000,
      faces: Math.round(faceScore * 1000) / 1000,
    },
  };
}

export interface HighlightSelectionOptions extends ScoreImageOptions {
  /** How many images to select (default: 20) */
  count?: number;
  /**
   * Minimum score threshold 0–1 to be considered a highlight (default: 0).
   * Images below this are excluded even if count not reached.
   */
  minScore?: number;
}

/**
 * Select the best N images from a scored list.
 * Returns image IDs in descending score order.
 */
export function selectHighlights(
  scores: ImageScore[],
  options: HighlightSelectionOptions = {}
): string[] {
  const count = options.count ?? 20;
  const minScore = options.minScore ?? 0;

  return scores
    .filter((s) => s.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map((s) => s.imageId);
}

/**
 * Score all images and return top highlights in one call.
 *
 * @param images - The project images to score
 * @param qualityMap - Map of imageId → QualityMetrics (from assessQuality)
 * @param sceneMap - Map of imageId → SceneAnalysis (from detectScene)
 * @param faceMap - Map of imageId → FaceDetectionResult (from detectFaces)
 * @param options - Scoring and selection options
 * @returns Image IDs of the top highlights (descending score order)
 */
export function autoSelectHighlights(
  images: ProjectImage[],
  qualityMap: Map<string, QualityMetrics>,
  sceneMap: Map<string, SceneAnalysis>,
  faceMap: Map<string, FaceDetectionResult>,
  options: HighlightSelectionOptions = {}
): string[] {
  const scores = images.map((img) =>
    scoreImage(
      img.id,
      qualityMap.get(img.id) ?? null,
      sceneMap.get(img.id) ?? null,
      faceMap.get(img.id) ?? null,
      options
    )
  );
  return selectHighlights(scores, options);
}
