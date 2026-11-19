import { describe, it, expect } from 'vitest';
import { distance, fitSize, midpoint, pinchZoomPan, swipeDirection } from './gestures';
import { panByDrag } from './zoom-pan';

describe('pinch zoom', () => {
  const start = { zoom: 1, panX: 0.5, panY: 0.5 };
  const box = { width: 200, height: 100 };

  it('zooms by the ratio of the finger distance, within 100–500 %', () => {
    expect(pinchZoomPan(start, 100, 150, { dx: 0, dy: 0 }, box)).toEqual({ zoom: 1.5, panX: 0.5, panY: 0.5 });
    expect(pinchZoomPan({ ...start, zoom: 2 }, 100, 50, { dx: 0, dy: 0 }, box)).toEqual(start);
    expect(pinchZoomPan(start, 100, 1000, { dx: 0, dy: 0 }, box).zoom).toBe(5);
    expect(pinchZoomPan(start, 0, 100, { dx: 0, dy: 0 }, box)).toBe(start);
  });

  it('moves the framing with the fingers (image follows them)', () => {
    // zoomed to 2, fingers moved 40 px to the right in a 200 px slot → framing 0.1 to the left
    expect(pinchZoomPan(start, 100, 200, { dx: 40, dy: -20 }, box)).toEqual({ zoom: 2, panX: 0.4, panY: 0.6 });
  });
});

describe('drag to frame', () => {
  it('follows the pointer, slower when zoomed in, only when zoomed in', () => {
    expect(panByDrag({ zoom: 2, panX: 0.5, panY: 0.5 }, -40, 0, 200, 100)).toEqual({ zoom: 2, panX: 0.6, panY: 0.5 });
    expect(panByDrag({ zoom: 1, panX: 0.5, panY: 0.5 }, -40, 0, 200, 100)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
    expect(panByDrag({ zoom: 4, panX: 0.99, panY: 0.5 }, -400, 0, 200, 100).panX).toBe(1);
    expect(panByDrag({ zoom: 2, panX: 0.5, panY: 0.5 }, 10, 10, 0, 100)).toEqual({ zoom: 2, panX: 0.5, panY: 0.5 });
  });
});

describe('swipe', () => {
  it('detects quick horizontal swipes', () => {
    expect(swipeDirection(-80, 10, 200)).toBe('next');
    expect(swipeDirection(90, -20, 300)).toBe('prev');
  });

  it('ignores short, slow and vertical movements', () => {
    expect(swipeDirection(-30, 0, 100)).toBeNull();
    expect(swipeDirection(-120, 0, 1200)).toBeNull();
    expect(swipeDirection(-80, 70, 200)).toBeNull();
  });
});

describe('geometry', () => {
  it('measures distance and midpoint', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(midpoint({ x: 0, y: 10 }, { x: 4, y: 20 })).toEqual({ x: 2, y: 15 });
  });

  it('fits a page into the free space (contain)', () => {
    // portrait A4 (210 × 297) into a phone screen
    expect(fitSize(390, 500, 210 / 297)).toEqual({ width: 353, height: 499 });
    // landscape phone: the height limits
    expect(fitSize(700, 250, 210 / 297)).toEqual({ width: 176, height: 248 });
    // narrow: the width limits
    expect(fitSize(300, 900, 1)).toEqual({ width: 300, height: 300 });
    expect(fitSize(0, 500, 1)).toEqual({ width: 0, height: 0 });
    expect(fitSize(100, 100, NaN)).toEqual({ width: 0, height: 0 });
  });
});
