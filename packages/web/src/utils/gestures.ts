// ============================================
// Touch gestures: pinch zoom, swipe, fitting the page into the screen
// ============================================

import { panByDrag, withZoom, type Overhang, type ZoomPan } from './zoom-pan';

export interface Point {
  x: number;
  y: number;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Two-finger pinch on an image slot: the zoom follows the ratio of the finger distance,
 * the framing follows the movement of the fingers' midpoint.
 */
export function pinchZoomPan(
  start: ZoomPan,
  startDistance: number,
  currentDistance: number,
  move: { dx: number; dy: number },
  box: { width: number; height: number },
  over: Overhang,
): ZoomPan {
  if (startDistance <= 0 || currentDistance <= 0) return start;
  const zoomed = withZoom(start, (start.zoom * currentDistance) / startDistance, over);
  return panByDrag(zoomed, move.dx, move.dy, box.width, box.height, over);
}

/** Minimum horizontal travel of a swipe (px) */
export const SWIPE_MIN_DISTANCE = 50;
/** A swipe is a quick movement; slower drags are ignored */
export const SWIPE_MAX_DURATION = 700;

/** Horizontal swipe: to the left shows the next page, to the right the previous one */
export function swipeDirection(dx: number, dy: number, durationMs: number): 'next' | 'prev' | null {
  if (durationMs > SWIPE_MAX_DURATION) return null;
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < 1.5 * Math.abs(dy)) return null;
  return dx < 0 ? 'next' : 'prev';
}

/** Largest size of the given aspect ratio (width / height) that fits into the box, in whole pixels */
export function fitSize(boxWidth: number, boxHeight: number, aspect: number): { width: number; height: number } {
  if (boxWidth <= 0 || boxHeight <= 0 || !(aspect > 0)) return { width: 0, height: 0 };
  const width = Math.floor(Math.min(boxWidth, boxHeight * aspect));
  return { width, height: Math.floor(width / aspect) };
}
