// ============================================
// Aligning, distributing and sizing several slots (template editor)
// ============================================
//
// Slots are positioned in percent of the page (0–100). All functions return a
// new array and leave slots that are not selected untouched. Slot rotation is
// ignored (the unrotated box counts), like the snapping in the editor.

export interface SlotBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SlotAlignment = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
export type SlotDistribution = 'horizontal' | 'vertical';
export type SlotSizeMatch = 'width' | 'height' | 'both';

/** Round away floating point noise (1/1000 %) */
const r = (v: number) => Math.round(v * 1000) / 1000;

/** Bounding box of the given slots */
export function slotBounds(slots: SlotBox[]): { x: number; y: number; width: number; height: number } | null {
  if (slots.length === 0) return null;
  const x = Math.min(...slots.map((s) => s.x));
  const y = Math.min(...slots.map((s) => s.y));
  const right = Math.max(...slots.map((s) => s.x + s.width));
  const bottom = Math.max(...slots.map((s) => s.y + s.height));
  return { x, y, width: right - x, height: bottom - y };
}

function selectedOf<T extends SlotBox>(slots: T[], ids: readonly string[]): T[] {
  const set = new Set(ids);
  return slots.filter((s) => set.has(s.id));
}

/**
 * Align the selected slots to each other (bounding box of the selection) or —
 * with a single slot or `toPage` — to the page (0–100).
 */
export function alignSlots<T extends SlotBox>(
  slots: T[],
  ids: readonly string[],
  alignment: SlotAlignment,
  toPage = false,
): T[] {
  const selected = selectedOf(slots, ids);
  if (selected.length === 0) return slots;
  const ref = toPage || selected.length === 1 ? { x: 0, y: 0, width: 100, height: 100 } : slotBounds(selected)!;
  const set = new Set(ids);
  return slots.map((s) => {
    if (!set.has(s.id)) return s;
    switch (alignment) {
      case 'left':
        return { ...s, x: r(ref.x) };
      case 'hcenter':
        return { ...s, x: r(ref.x + (ref.width - s.width) / 2) };
      case 'right':
        return { ...s, x: r(ref.x + ref.width - s.width) };
      case 'top':
        return { ...s, y: r(ref.y) };
      case 'vcenter':
        return { ...s, y: r(ref.y + (ref.height - s.height) / 2) };
      case 'bottom':
        return { ...s, y: r(ref.y + ref.height - s.height) };
    }
  });
}

/**
 * Equal gaps between the selected slots (at least three). The first and the
 * last slot (by centre) stay where they are; the others keep their size and order.
 */
export function distributeSlots<T extends SlotBox>(slots: T[], ids: readonly string[], direction: SlotDistribution): T[] {
  const selected = selectedOf(slots, ids);
  if (selected.length < 3) return slots;
  const pos = direction === 'horizontal' ? 'x' : 'y';
  const size = direction === 'horizontal' ? 'width' : 'height';
  // order by centre; the first and the last slot keep their position
  const ordered = [...selected].sort((a, b) => a[pos] + a[size] / 2 - (b[pos] + b[size] / 2));
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const start = first[pos];
  const end = last[pos] + last[size];
  const total = ordered.reduce((sum, s) => sum + s[size], 0);
  const gap = (end - start - total) / (ordered.length - 1);
  const next = new Map<string, number>();
  let cursor = start;
  for (const s of ordered) {
    next.set(s.id, r(cursor));
    cursor += s[size] + gap;
  }
  return slots.map((s) => (next.has(s.id) ? { ...s, [pos]: next.get(s.id)! } : s));
}

/** Give the selected slots the width and/or height of the first selected slot (`ids[0]`) */
export function matchSlotSize<T extends SlotBox>(slots: T[], ids: readonly string[], match: SlotSizeMatch): T[] {
  const ref = slots.find((s) => s.id === ids[0]);
  if (!ref || ids.length < 2) return slots;
  const set = new Set(ids);
  return slots.map((s) => {
    if (!set.has(s.id) || s === ref) return s;
    return {
      ...s,
      ...(match !== 'height' ? { width: ref.width } : {}),
      ...(match !== 'width' ? { height: ref.height } : {}),
    };
  });
}

/** Move the selected slots together, clamped so that none leaves the page */
export function moveSlots<T extends SlotBox>(slots: T[], ids: readonly string[], dx: number, dy: number): T[] {
  const selected = selectedOf(slots, ids);
  const b = slotBounds(selected);
  if (!b) return slots;
  const cdx = Math.min(Math.max(dx, -b.x), 100 - (b.x + b.width));
  const cdy = Math.min(Math.max(dy, -b.y), 100 - (b.y + b.height));
  if (cdx === 0 && cdy === 0) return slots;
  const set = new Set(ids);
  return slots.map((s) => (set.has(s.id) ? { ...s, x: r(s.x + cdx), y: r(s.y + cdy) } : s));
}

/** Slots whose box intersects the rectangle (rubber band selection) */
export function slotsInRect(slots: SlotBox[], rect: { x: number; y: number; width: number; height: number }): string[] {
  return slots
    .filter((s) => s.x < rect.x + rect.width && s.x + s.width > rect.x && s.y < rect.y + rect.height && s.y + s.height > rect.y)
    .map((s) => s.id);
}
