/** Height of the zone at the edges of a list in which dragging scrolls it (px) */
export const EDGE_SCROLL_ZONE = 72;
/** Fastest scrolling, at the edge itself (px per frame) */
export const EDGE_SCROLL_MAX = 18;

/** Scroll speed (px per frame, negative = up) for a pointer at `y` over a list from `top` to `bottom` */
export function edgeScrollSpeed(y: number, top: number, bottom: number): number {
  // small lists: the zones must not overlap
  const zone = Math.min(EDGE_SCROLL_ZONE, (bottom - top) / 3);
  if (zone <= 0) return 0;
  const speed = (depth: number) => Math.ceil(Math.min(1, depth / zone) * EDGE_SCROLL_MAX);
  if (y < top + zone) return -speed(top + zone - y);
  if (y > bottom - zone) return speed(y - (bottom - zone));
  return 0;
}
