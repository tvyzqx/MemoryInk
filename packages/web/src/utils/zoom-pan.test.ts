import { describe, it, expect } from 'vitest';
import { isCentred, panBy, withZoom, zoomPanOf } from './zoom-pan';

describe('zoom and framing', () => {
  it('reads defaults', () => {
    expect(zoomPanOf({})).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
  });

  it('clamps the zoom and centres again at 100 %', () => {
    const z = { zoom: 1.5, panX: 0.2, panY: 0.9 };
    expect(withZoom(z, 1.6)).toEqual({ zoom: 1.6, panX: 0.2, panY: 0.9 });
    expect(withZoom(z, 9)).toMatchObject({ zoom: 5 });
    expect(withZoom(z, 0.9)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
    // steps add up without floating point noise
    let cur = zoomPanOf({});
    for (let i = 0; i < 3; i++) cur = withZoom(cur, cur.zoom + 0.1);
    expect(cur.zoom).toBe(1.3);
  });

  it('moves the framing only when zoomed in, within the image', () => {
    expect(panBy({ zoom: 1, panX: 0.5, panY: 0.5 }, 0.05, 0)).toEqual({ zoom: 1, panX: 0.5, panY: 0.5 });
    expect(panBy({ zoom: 2, panX: 0.5, panY: 0.5 }, 0.05, -0.05)).toEqual({ zoom: 2, panX: 0.55, panY: 0.45 });
    expect(panBy({ zoom: 2, panX: 0.98, panY: 0.02 }, 0.05, -0.05)).toEqual({ zoom: 2, panX: 1, panY: 0 });
    expect(isCentred({ zoom: 2, panX: 0.5, panY: 0.5 })).toBe(true);
  });
});
