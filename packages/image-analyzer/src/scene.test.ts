import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { detectScene, SCENE_LABELS } from './scene.js';

// ============================================
// Mock sharp at module level
// ============================================

vi.mock('sharp');

function mockRgb(r: number, g: number, b: number) {
  vi.mocked(sharp).mockReturnValue({
    resize: vi.fn().mockReturnValue({
      stats: vi.fn().mockResolvedValue({
        channels: [
          { mean: r * 255, stdev: 20 },
          { mean: g * 255, stdev: 20 },
          { mean: b * 255, stdev: 20 },
        ],
      }),
    }),
  } as unknown as ReturnType<typeof sharp>);
}

describe('detectScene', () => {
  it('returns a result with type, confidence, and candidates', async () => {
    mockRgb(0.5, 0.5, 0.5);
    const result = await detectScene('/fake/img.jpg', 1920, 1080, {});
    expect(typeof result.type).toBe('string');
    expect(typeof result.confidence).toBe('number');
    expect(Array.isArray(result.candidates)).toBe(true);
  });

  it('confidence is in range 0–1', async () => {
    mockRgb(0.5, 0.5, 0.5);
    const result = await detectScene('/fake/img.jpg', 1920, 1080, {});
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it('candidates contain all scene types summing to ~1', async () => {
    mockRgb(0.5, 0.5, 0.5);
    const result = await detectScene('/fake/img.jpg', 1920, 1080, {});
    const sum = result.candidates.reduce((a, c) => a + c.score, 0);
    expect(sum).toBeCloseTo(1, 1);
  });

  it('type matches the highest-scored candidate', async () => {
    mockRgb(0.5, 0.5, 0.5);
    const result = await detectScene('/fake/img.jpg', 1920, 1080, {});
    const top = result.candidates[0]!;
    expect(result.type).toBe(top.type);
  });

  it('tall portrait image with warm tones gives portrait a non-zero score', async () => {
    // r > g > b → warm skin tones
    mockRgb(0.6, 0.45, 0.35);
    const result = await detectScene('/fake/portrait.jpg', 1080, 1920, {});
    const portraitScore = result.candidates.find((c) => c.type === 'portrait')?.score ?? 0;
    expect(portraitScore).toBeGreaterThan(0);
  });

  it('very dark image gets night as top candidate', async () => {
    // luminance = (0.08 + 0.08 + 0.12) / 3 ≈ 0.093 → well below threshold 0.25
    mockRgb(0.08, 0.08, 0.12);
    const result = await detectScene('/fake/night.jpg', 1920, 1080, {});
    expect(result.type).toBe('night');
  });
});

describe('SCENE_LABELS', () => {
  it('has German labels for all scene types', () => {
    const types = ['landscape', 'portrait', 'group', 'indoor', 'night', 'food', 'architecture', 'unknown'];
    for (const t of types) {
      const label = SCENE_LABELS[t as keyof typeof SCENE_LABELS];
      expect(typeof label).toBe('string');
      expect(label.length).toBeGreaterThan(0);
    }
  });
});
