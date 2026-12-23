// ============================================
// Zoom and framing of an image in a "cover" slot (dragging, toolbar, mouse wheel, keyboard)
// ============================================

import { rotatedSize, type ImageSlotContent } from '@memoryink/core';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
/** Zoom step of the keys + / − and the mouse wheel */
export const ZOOM_STEP = 0.1;
/** Framing step of the arrow keys (share of the hidden part); with Shift the fine step */
export const PAN_STEP = 0.05;
export const PAN_STEP_FINE = 0.01;

/**
 * Framing as the editor handles it: `panX`/`panY` move the visible window over the whole image
 * (0 = left/top edge of the image, 1 = right/bottom edge). `framingContent` stores it.
 */
export interface ZoomPan {
  zoom: number;
  panX: number;
  panY: number;
}

/**
 * How much of the image "cover" cuts off at 100 %, in slot widths/heights: an image twice as
 * wide as the slot has `x: 1`. At most one of the two is larger than 0.
 */
export interface Overhang {
  x: number;
  y: number;
}

export const CENTRED: ZoomPan = { zoom: MIN_ZOOM, panX: 0.5, panY: 0.5 };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** Round away floating point noise (steps of 0.1 / 0.05 must add up exactly) */
const r = (v: number) => Math.round(v * 10000) / 10000;
/** Less than this share of the slot is no overhang (rounded pixel sizes) */
const EPS = 0.002;

/** `imageWidth`/`imageHeight`: pixels before the rotation in the slot; `slotAspect`: width / height */
export function overhangOf(imageWidth: number, imageHeight: number, rotation: number | undefined, slotAspect: number): Overhang {
  const shown = rotatedSize(imageWidth, imageHeight, rotation);
  if (!(shown.width > 0 && shown.height > 0 && slotAspect > 0)) return { x: 0, y: 0 };
  const ratio = shown.width / shown.height / slotAspect;
  return { x: ratio - 1 > EPS ? ratio - 1 : 0, y: 1 / ratio - 1 > EPS ? 1 / ratio - 1 : 0 };
}

/** Part of the image outside the slot (same unit as `Overhang`) */
function hidden(over: number, zoom: number): number {
  return 1 + over - 1 / Math.max(zoom, MIN_ZOOM);
}

/** Is there anything to move into view? */
export function canFrame(zoom: number, over: Overhang): boolean {
  return zoom > MIN_ZOOM || over.x > 0 || over.y > 0;
}

/** Framing of a stored content (also of older books, where only the zoomed window was moved) */
export function zoomPanOf(content: Pick<ImageSlotContent, 'zoom' | 'panX' | 'panY' | 'cropX' | 'cropY'>, over: Overhang): ZoomPan {
  const zoom = Math.max(content.zoom ?? 1, MIN_ZOOM);
  const axis = (o: number, crop = 0.5, pan = 0.5) => {
    const h = hidden(o, zoom);
    return h > 0 ? r(clamp((crop * o + pan * (1 - 1 / zoom)) / h, 0, 1)) : 0.5;
  };
  return { zoom, panX: axis(over.x, content.cropX, content.panX), panY: axis(over.y, content.cropY, content.panY) };
}

/** Fields to store: the same share of the cut-off part and of the zoomed part */
export function framingContent({ zoom, panX, panY }: ZoomPan): Pick<ImageSlotContent, 'zoom' | 'panX' | 'panY' | 'cropX' | 'cropY'> {
  return { zoom, panX, panY, ...(panX !== 0.5 && { cropX: panX }), ...(panY !== 0.5 && { cropY: panY }) };
}

/** New zoom around the middle of the visible part */
export function withZoom(current: ZoomPan, zoom: number, over: Overhang): ZoomPan {
  const z = r(clamp(zoom, MIN_ZOOM, MAX_ZOOM));
  const axis = (o: number, pan: number) => {
    const before = hidden(o, current.zoom);
    const after = hidden(o, z);
    if (after <= 0) return 0.5;
    const middle = before > 0 ? pan * before + 0.5 / current.zoom : (1 + o) / 2;
    return r(clamp((middle - 0.5 / z) / after, 0, 1));
  };
  return { zoom: z, panX: axis(over.x, current.panX), panY: axis(over.y, current.panY) };
}

/** Move the framing by a share of the hidden part */
export function panBy(current: ZoomPan, dx: number, dy: number, over: Overhang): ZoomPan {
  const axis = (o: number, pan: number, d: number) => (hidden(o, current.zoom) > 0 ? r(clamp(pan + d, 0, 1)) : pan);
  return { ...current, panX: axis(over.x, current.panX, dx), panY: axis(over.y, current.panY, dy) };
}

export function isCentred(current: ZoomPan): boolean {
  return current.panX === 0.5 && current.panY === 0.5;
}

/** Framing after dragging the image by (dx, dy) pixels in a slot of the given size: it follows the pointer */
export function panByDrag(start: ZoomPan, dx: number, dy: number, width: number, height: number, over: Overhang): ZoomPan {
  if (width <= 0 || height <= 0) return start;
  const share = (d: number, size: number, o: number) => {
    const h = hidden(o, start.zoom);
    return h > 0 ? -d / (size * start.zoom) / h : 0;
  };
  return panBy(start, share(dx, width, over.x), share(dy, height, over.y), over);
}
