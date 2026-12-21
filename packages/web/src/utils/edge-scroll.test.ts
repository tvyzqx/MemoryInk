import { describe, expect, it } from 'vitest';
import { EDGE_SCROLL_MAX, edgeScrollSpeed } from './edge-scroll';

describe('edgeScrollSpeed', () => {
  it('scrolls near the edges, faster towards them, and not in the middle', () => {
    expect(edgeScrollSpeed(500, 100, 900)).toBe(0);
    expect(edgeScrollSpeed(100, 100, 900)).toBe(-EDGE_SCROLL_MAX);
    expect(edgeScrollSpeed(900, 100, 900)).toBe(EDGE_SCROLL_MAX);
    expect(edgeScrollSpeed(860, 100, 900)).toBeGreaterThan(0);
    expect(edgeScrollSpeed(860, 100, 900)).toBeLessThan(EDGE_SCROLL_MAX);
    // beyond the edge: not faster than at the edge
    expect(edgeScrollSpeed(20, 100, 900)).toBe(-EDGE_SCROLL_MAX);
  });

  it('keeps a middle without scrolling in small lists', () => {
    expect(edgeScrollSpeed(150, 100, 200)).toBe(0);
    expect(edgeScrollSpeed(0, 100, 100)).toBe(0);
  });
});
