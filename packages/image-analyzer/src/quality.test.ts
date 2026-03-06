import { describe, it, expect, vi } from 'vitest';
import { assessQuality } from './quality.js';

// ============================================
// Mock sharp with full method chain
// ============================================

vi.mock('sharp', () => {
  const mockStats = {
    channels: [
      { mean: 128, stdev: 30 },
      { mean: 120, stdev: 28 },
      { mean: 115, stdev: 25 },
    ],
  };

  // Buffer for Laplacian / composition: 90×90 pixels, all value 80
  const laplacianBuf = {
    data: Buffer.from(new Uint8Array(90 * 90).fill(80)),
    info: { width: 90, height: 90, channels: 1 },
  };

  // Full chainable mock — every method returns `this`-like object
  const chainable: Record<string, unknown> = {};
  const methods = ['grayscale', 'convolve', 'raw', 'removeAlpha'];
  for (const m of methods) {
    chainable[m] = vi.fn().mockReturnValue(chainable);
  }
  chainable['toBuffer'] = vi.fn().mockResolvedValue(laplacianBuf);
  chainable['stats'] = vi.fn().mockResolvedValue(mockStats);

  const mockInstance = {
    resize: vi.fn().mockReturnValue(chainable),
  };

  return { default: vi.fn().mockReturnValue(mockInstance) };
});

describe('assessQuality', () => {
  it('returns all required metrics', async () => {
    const metrics = await assessQuality('/fake/photo.jpg');
    expect(typeof metrics.sharpness).toBe('number');
    expect(typeof metrics.exposure).toBe('number');
    expect(typeof metrics.noise).toBe('number');
    expect(typeof metrics.composition).toBe('number');
    expect(typeof metrics.overallScore).toBe('number');
    expect(Array.isArray(metrics.issues)).toBe(true);
  });

  it('all scores are in range 0–1', async () => {
    const metrics = await assessQuality('/fake/photo.jpg');
    for (const key of ['sharpness', 'exposure', 'noise', 'composition', 'overallScore'] as const) {
      expect(metrics[key]).toBeGreaterThanOrEqual(0);
      expect(metrics[key]).toBeLessThanOrEqual(1);
    }
  });

  it('returns rounded scores (max 3 decimals)', async () => {
    const metrics = await assessQuality('/fake/photo.jpg');
    for (const key of ['sharpness', 'exposure', 'noise', 'composition', 'overallScore'] as const) {
      const val = metrics[key];
      expect(val).toBe(Math.round(val * 1000) / 1000);
    }
  });

  it('issues is an array of known strings', async () => {
    const metrics = await assessQuality('/fake/photo.jpg');
    const valid = new Set(['blurry', 'underexposed', 'overexposed', 'noisy']);
    for (const issue of metrics.issues) {
      expect(valid.has(issue)).toBe(true);
    }
  });
});
