import { describe, expect, it } from 'vitest';
import { imageObjectPosition, rotatedSize, type ImageFit } from '@memoryink/core';
import { cropInSource, hexToRgb, planImage, prepareKey, type PixelBox } from './image-plan.js';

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

describe('framing of the part "cover" cuts off', () => {
  it.each([0, 90, 180, 270].flatMap((r) => [false, true].map((f) => [r, f] as const)))(
    'rotation %i, mirrored %s: the editor (object-position) shows what is printed',
    (rotation, flipX) => {
      const [W, H] = [3000, 2000];
      const shown = rotatedSize(W, H, rotation);
      const slot = rect(60, 100);
      const plan = planImage(shown.width, shown.height, { ...input('cover', 60, 100), designRect: slot, printRect: slot, cropX: 0.2, cropY: 0.9 }, 300);
      const printed = cropInSource(plan.crop, W, H, rotation, flipX);

      // the unrotated image in its box (quarter turns: swapped sides), as SlotImage draws it
      const box = rotatedSize(slot.width, slot.height, rotation);
      const s = Math.max(box.width / W, box.height / H);
      const pos = imageObjectPosition(0.2, 0.9, rotation, flipX);
      expect(Math.abs(((W * s - box.width) * pos.x) / 100 / s - printed.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(((H * s - box.height) * pos.y) / 100 / s - printed.top)).toBeLessThanOrEqual(1);
    },
  );

  it('another framing is another prepared image', () => {
    expect(prepareKey({ ...input('cover', 10, 20), cropX: 0 })).not.toBe(prepareKey(input('cover', 10, 20)));
  });
});

it('hexToRgb: short and long form, otherwise white', () => {
  expect(hexToRgb('#f00')).toEqual({ r: 255, g: 0, b: 0 });
  expect(hexToRgb('#102030')).toEqual({ r: 16, g: 32, b: 48 });
  expect(hexToRgb('red')).toEqual({ r: 255, g: 255, b: 255 });
});
