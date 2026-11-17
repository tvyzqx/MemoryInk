import { describe, it, expect } from 'vitest';
import { scoreImage, selectHighlights, autoSelectHighlights } from './highlights.js';
import type { QualityMetrics, SceneAnalysis, FaceDetectionResult } from '@memoryink/core';

const makeQuality = (overrides: Partial<QualityMetrics> = {}): QualityMetrics => ({
  sharpness: 0.7,
  exposure: 0.5,
  noise: 0.1,
  composition: 0.6,
  overallScore: 0.65,
  issues: [],
  ...overrides,
});

const makeScene = (overrides: Partial<SceneAnalysis> = {}): SceneAnalysis => ({
  type: 'landscape',
  confidence: 0.8,
  candidates: [{ type: 'landscape', score: 0.8 }, { type: 'unknown', score: 0.2 }],
  ...overrides,
});

const makeFaces = (overrides: Partial<FaceDetectionResult> = {}): FaceDetectionResult => ({
  faceCount: 0,
  faces: [],
  available: true,
  ...overrides,
});

describe('scoreImage', () => {
  it('returns a score in range 0–1', () => {
    const score = scoreImage('img1', makeQuality(), makeScene(), makeFaces());
    expect(score.score).toBeGreaterThanOrEqual(0);
    expect(score.score).toBeLessThanOrEqual(1);
  });

  it('returns breakdown with quality, scene, faces', () => {
    const result = scoreImage('img1', makeQuality(), makeScene(), makeFaces());
    expect(typeof result.breakdown.quality).toBe('number');
    expect(typeof result.breakdown.scene).toBe('number');
    expect(typeof result.breakdown.faces).toBe('number');
  });

  it('perfect quality image scores above 0.5', () => {
    const result = scoreImage(
      'img1',
      makeQuality({ sharpness: 1, exposure: 0.5, noise: 0 }),
      makeScene({ confidence: 1 }),
      makeFaces({ faceCount: 1 })
    );
    expect(result.score).toBeGreaterThan(0.5);
  });

  it('image with faces scores higher than without', () => {
    const withFaces = scoreImage('a', makeQuality(), makeScene(), makeFaces({ faceCount: 2 }));
    const noFaces = scoreImage('b', makeQuality(), makeScene(), makeFaces({ faceCount: 0, available: true }));
    expect(withFaces.score).toBeGreaterThan(noFaces.score);
  });

  it('handles null inputs gracefully', () => {
    const result = scoreImage('img1', null, null, null);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(1);
  });

  it('portrait scene gets a boost', () => {
    const portrait = scoreImage('a', makeQuality(), makeScene({ type: 'portrait', confidence: 0.7 }), null);
    const indoor = scoreImage('b', makeQuality(), makeScene({ type: 'indoor', confidence: 0.7 }), null);
    expect(portrait.score).toBeGreaterThan(indoor.score);
  });
});

describe('selectHighlights', () => {
  const scores = [
    { imageId: 'a', score: 0.9, breakdown: { quality: 0.9, scene: 0.9, faces: 0.9 } },
    { imageId: 'b', score: 0.3, breakdown: { quality: 0.3, scene: 0.3, faces: 0.3 } },
    { imageId: 'c', score: 0.7, breakdown: { quality: 0.7, scene: 0.7, faces: 0.7 } },
    { imageId: 'd', score: 0.5, breakdown: { quality: 0.5, scene: 0.5, faces: 0.5 } },
  ];

  it('returns IDs in descending score order', () => {
    const result = selectHighlights(scores);
    expect(result).toEqual(['a', 'c', 'd', 'b']);
  });

  it('respects count limit', () => {
    const result = selectHighlights(scores, { count: 2 });
    expect(result).toHaveLength(2);
    expect(result).toEqual(['a', 'c']);
  });

  it('respects minScore threshold', () => {
    const result = selectHighlights(scores, { minScore: 0.6 });
    expect(result).toHaveLength(2);
    expect(result).not.toContain('b');
    expect(result).not.toContain('d');
  });
});

describe('autoSelectHighlights', () => {
  it('returns top images from project images', () => {
    const images = [
      { id: 'a', metadata: { path: '/a.jpg', width: 1920, height: 1080, filename: 'a.jpg', fileSize: 1000, mimeType: 'image/jpeg', exif: {} }, used: false },
      { id: 'b', metadata: { path: '/b.jpg', width: 1920, height: 1080, filename: 'b.jpg', fileSize: 1000, mimeType: 'image/jpeg', exif: {} }, used: false },
    ];
    const qualityMap = new Map([
      ['a', makeQuality({ sharpness: 0.9 })],
      ['b', makeQuality({ sharpness: 0.3 })],
    ]);
    const sceneMap = new Map<string, SceneAnalysis>();
    const faceMap = new Map<string, FaceDetectionResult>();

    const result = autoSelectHighlights(images, qualityMap, sceneMap, faceMap, { count: 1 });
    expect(result).toHaveLength(1);
    expect(result[0]).toBe('a');
  });
});
