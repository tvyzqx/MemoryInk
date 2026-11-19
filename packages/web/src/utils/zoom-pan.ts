// ============================================
// Zoom and framing of an image in a "cover" slot (toolbar, mouse wheel, keyboard)
// ============================================

import type { ImageSlotContent } from '@memoryink/core';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
/** Zoom step of the keys + / − and the mouse wheel */
export const ZOOM_STEP = 0.1;
/** Framing step of the arrow keys (share of the overhang); with Shift the fine step */
export const PAN_STEP = 0.05;
export const PAN_STEP_FINE = 0.01;

export interface ZoomPan {
  zoom: number;
  panX: number;
  panY: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** Round away floating point noise (steps of 0.1 / 0.05 must add up exactly) */
const r = (v: number) => Math.round(v * 10000) / 10000;

export function zoomPanOf(content: Pick<ImageSlotContent, 'zoom' | 'panX' | 'panY'>): ZoomPan {
  return { zoom: content.zoom ?? 1, panX: content.panX ?? 0.5, panY: content.panY ?? 0.5 };
}

/** New zoom; back at 100 % the image is centred again */
export function withZoom(current: ZoomPan, zoom: number): ZoomPan {
  const z = r(clamp(zoom, MIN_ZOOM, MAX_ZOOM));
  return z <= MIN_ZOOM ? { zoom: MIN_ZOOM, panX: 0.5, panY: 0.5 } : { ...current, zoom: z };
}

/** Move the framing (0 = left/top edge of the image, 1 = right/bottom); only when zoomed in */
export function panBy(current: ZoomPan, dx: number, dy: number): ZoomPan {
  if (current.zoom <= MIN_ZOOM) return current;
  return { ...current, panX: r(clamp(current.panX + dx, 0, 1)), panY: r(clamp(current.panY + dy, 0, 1)) };
}

export function isCentred(current: ZoomPan): boolean {
  return current.panX === 0.5 && current.panY === 0.5;
}

/**
 * Framing after dragging the image by (dx, dy) pixels in a slot of the given size: the image
 * follows the pointer (finger or mouse), slower when zoomed in. Only when zoomed in.
 */
export function panByDrag(start: ZoomPan, dx: number, dy: number, width: number, height: number): ZoomPan {
  if (width <= 0 || height <= 0) return start;
  return panBy(start, -dx / width / start.zoom, -dy / height / start.zoom);
}
