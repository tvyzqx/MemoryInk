import { describe, expect, it } from 'vitest';
import type { ImageFit } from '@memoryink/core';
import { cropInSource, hexToRgb, planImage, type PixelBox } from './image-plan.js';

const rect = (width: number, height: number) => ({ x: 0, y: 0, width, height });
const input = (fit: ImageFit, w: number, h: number) => ({ sourcePath: 'a', designRect: rect(w, h), printRect: rect(w, h), fit });

describe('planImage', () => {
  it('cover: cuts to the aspect ratio and scales down to the dpi', () => {
    const plan = planImage(4000, 2000, input('cover', 50.8, 50.8), 300);
    expect(plan.crop).toEqual({ left: 1000, top: 0, width: 2000, height: 2000 });
    expect([plan.width, plan.height, plan.objectFit]).toEqual([600, 600, 'fill']);
    expect(plan.effectiveDpi).toBeCloseTo(1000);
  });

  it('never scales up', () => {
    const plan = planImage(100, 100, input('fill', 254, 254), 300);
    expect([plan.width, plan.height]).toEqual([100, 100]);
  });

  it('contain: keeps the whole image and its aspect ratio', () => {
    const plan = planImage(4000, 2000, input('contain', 50.8, 50.8), 300);
    expect(plan.crop).toEqual({ left: 0, top: 0, width: 4000, height: 2000 });
    expect([plan.width, plan.height, plan.objectFit]).toEqual([600, 300, 'contain']);
  });
});

describe('cropInSource', () => {
  const W = 5;
  const H = 3;
  /** Pixels of the source as shown: rotated clockwise, then mirrored */
  function shown(rotation: number, flipX: boolean): string[][] {
    let px = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => `${x},${y}`));
    for (let r = 0; r < rotation; r += 90) px = px[0]!.map((_, x) => px.map((row) => row[x]!).reverse());
    return flipX ? px.map((row) => [...row].reverse()) : px;
  }
  const pixels = (rows: string[][], b: PixelBox) =>
    rows.slice(b.top, b.top + b.height).flatMap((row) => row.slice(b.left, b.left + b.width)).sort();

  it.each([0, 90, 180, 270].flatMap((r) => [false, true].map((f) => [r, f] as const)))('rotation %i, mirrored %s: the same pixels', (rotation, flipX) => {
    const crop = { left: 1, top: 0, width: 2, height: 2 };
    expect(pixels(shown(0, false), cropInSource(crop, W, H, rotation, flipX))).toEqual(pixels(shown(rotation, flipX), crop));
  });
});

it('hexToRgb: short and long form, otherwise white', () => {
  expect(hexToRgb('#f00')).toEqual({ r: 255, g: 0, b: 0 });
  expect(hexToRgb('#102030')).toEqual({ r: 16, g: 32, b: 48 });
  expect(hexToRgb('red')).toEqual({ r: 255, g: 255, b: 255 });
});
