import { describe, it, expect } from 'vitest';
import { canFrame, framingContent, isCentred, overhangOf, panBy, panByDrag, withZoom, zoomPanOf } from './zoom-pan';

const none = { x: 0, y: 0 };
/** Image twice as wide as the slot */
const wide = { x: 1, y: 0 };

describe('zoom and framing', () => {
  it('knows what "cover" cuts off', () => {
    expect(overhangOf(4000, 2000, 0, 1)).toEqual(wide);
    expect(overhangOf(4000, 2000, 90, 1)).toEqual({ x: 0, y: 1 });
    expect(overhangOf(2001, 2000, 0, 1)).toEqual(none);
    expect(overhangOf(0, 0, 0, 1)).toEqual(none);
    expect(canFrame(1, none)).toBe(false);
    expect(canFrame(1.1, none)).toBe(true);
    expect(canFrame(1, wide)).toBe(true);
  });

  it('reads defaults', () => {
    expect(zoomPanOf({}, none)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
    expect(zoomPanOf({}, wide)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
  });

  it('reads the framing of older books where it is', () => {
    // no crop stored: the middle half of the image, its zoomed window at the left edge → 0.5 of 1.5 hidden
    expect(zoomPanOf({ zoom: 2, panX: 0, panY: 0 }, wide)).toEqual({ zoom: 2, panX: 0.3333, panY: 0 });
    // without overhang nothing changes
    expect(zoomPanOf({ zoom: 2, panX: 0.2, panY: 0.7 }, none)).toEqual({ zoom: 2, panX: 0.2, panY: 0.7 });
  });

  it('stores and reads back the same framing', () => {
    for (const f of [{ zoom: 1, panX: 0.1, panY: 0.5 }, { zoom: 2.5, panX: 1, panY: 0.3 }]) {
      expect(zoomPanOf(framingContent(f), wide)).toEqual(f);
    }
    expect(framingContent({ zoom: 1, panX: 0.5, panY: 0.5 })).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
  });

  it('clamps the zoom and zooms around the middle of the visible part', () => {
    expect(withZoom({ zoom: 2, panX: 0.5, panY: 0.5 }, 9, none)).toEqual({ zoom: 5, panX: 0.5, panY: 0.5 });
    // window [0.1, 0.6] → [0.225, 0.475]
    expect(withZoom({ zoom: 2, panX: 0.2, panY: 0.5 }, 4, none)).toEqual({ zoom: 4, panX: 0.3, panY: 0.5 });
    // back at 100 %: nothing hidden → centred, otherwise the framing stays
    expect(withZoom({ zoom: 2, panX: 0.2, panY: 0.9 }, 0.9, none)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
    expect(withZoom({ zoom: 2, panX: 0, panY: 0 }, 1, wide)).toEqual({ zoom: 1, panX: 0, panY: 0.5 });
    // steps add up without floating point noise
    let cur = zoomPanOf({}, none);
    for (let i = 0; i < 3; i++) cur = withZoom(cur, cur.zoom + 0.1, none);
    expect(cur.zoom).toBe(1.3);
  });

  it('moves the framing only where part of the image is hidden', () => {
    const centred = { zoom: 1, panX: 0.5, panY: 0.5 };
    expect(panBy(centred, 0.05, 0.05, none)).toEqual(centred);
    expect(panBy(centred, 0.05, 0.05, wide)).toEqual({ zoom: 1, panX: 0.55, panY: 0.5 });
    expect(panBy({ zoom: 2, panX: 0.98, panY: 0.02 }, 0.05, -0.05, none)).toEqual({ zoom: 2, panX: 1, panY: 0 });
    expect(isCentred(centred)).toBe(true);
  });

  it('dragging: the image follows the pointer', () => {
    // 200 px slot, image 400 px wide: 200 px hidden, 40 px of it to the left
    expect(panByDrag({ zoom: 1, panX: 0.5, panY: 0.5 }, -40, 30, 200, 100, wide)).toEqual({ zoom: 1, panX: 0.7, panY: 0.5 });
    // zoom 2 without overhang: 200 px hidden
    expect(panByDrag({ zoom: 2, panX: 0.5, panY: 0.5 }, -40, 0, 200, 100, none)).toEqual({ zoom: 2, panX: 0.7, panY: 0.5 });
    expect(panByDrag({ zoom: 4, panX: 0.99, panY: 0.5 }, -400, 0, 200, 100, none).panX).toBe(1);
    expect(panByDrag({ zoom: 2, panX: 0.5, panY: 0.5 }, 10, 10, 0, 100, none)).toEqual({ zoom: 2, panX: 0.5, panY: 0.5 });
  });
});
