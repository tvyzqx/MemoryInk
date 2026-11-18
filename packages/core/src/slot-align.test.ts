import { describe, it, expect } from 'vitest';
import { alignSlots, distributeSlots, matchSlotSize, moveSlots, slotBounds, slotsInRect } from './slot-align.js';

const a = { id: 'a', x: 10, y: 10, width: 20, height: 10, type: 'image' as const };
const b = { id: 'b', x: 40, y: 30, width: 10, height: 30, type: 'text' as const };
const c = { id: 'c', x: 70, y: 50, width: 20, height: 20, type: 'image' as const };
const slots = [a, b, c];
const byId = (list: typeof slots) => Object.fromEntries(list.map((s) => [s.id, s]));

describe('slot alignment', () => {
  it('computes the bounding box', () => {
    expect(slotBounds(slots)).toEqual({ x: 10, y: 10, width: 80, height: 60 });
    expect(slotBounds([])).toBeNull();
  });

  it('aligns to the edges and centres of the selection', () => {
    expect(byId(alignSlots(slots, ['a', 'b'], 'left'))).toMatchObject({ a: { x: 10 }, b: { x: 10 }, c: { x: 70 } });
    expect(byId(alignSlots(slots, ['a', 'b'], 'right'))).toMatchObject({ a: { x: 30 }, b: { x: 40 } });
    expect(byId(alignSlots(slots, ['a', 'b', 'c'], 'hcenter'))).toMatchObject({ a: { x: 40 }, b: { x: 45 }, c: { x: 40 } });
    expect(byId(alignSlots(slots, ['a', 'c'], 'top'))).toMatchObject({ a: { y: 10 }, c: { y: 10 } });
    expect(byId(alignSlots(slots, ['a', 'c'], 'bottom'))).toMatchObject({ a: { y: 60 }, c: { y: 50 } });
    expect(byId(alignSlots(slots, ['a', 'c'], 'vcenter'))).toMatchObject({ a: { y: 35 }, c: { y: 30 } });
  });

  it('aligns a single slot (or on request) to the page', () => {
    expect(byId(alignSlots(slots, ['b'], 'hcenter'))).toMatchObject({ b: { x: 45 } });
    expect(byId(alignSlots(slots, ['a', 'c'], 'right', true))).toMatchObject({ a: { x: 80 }, c: { x: 80 } });
  });

  it('keeps everything else and returns the same array without selection', () => {
    const out = alignSlots(slots, ['a'], 'left');
    expect(out[1]).toBe(b);
    expect(out[0]).toMatchObject({ type: 'image', width: 20 });
    expect(alignSlots(slots, [], 'left')).toBe(slots);
  });

  it('distributes with equal gaps, outer slots stay', () => {
    // horizontal: a 10–30, b 40–50, c 70–90 → span 80, sizes 50, gap 15: b at 45
    const h = byId(distributeSlots(slots, ['c', 'a', 'b'], 'horizontal'));
    expect(h.a!.x).toBe(10);
    expect(h.b!.x).toBe(45);
    expect(h.c!.x).toBe(70);
    // vertical: a 10–20, b 30–60, c 50–70 (overlap) → free 60-60 = 0 gap
    const v = byId(distributeSlots(slots, ['a', 'b', 'c'], 'vertical'));
    expect([v.a!.y, v.b!.y, v.c!.y]).toEqual([10, 20, 50]);
    expect(distributeSlots(slots, ['a', 'b'], 'horizontal')).toBe(slots);
  });

  it('matches width and height to the first selected slot', () => {
    expect(byId(matchSlotSize(slots, ['b', 'a', 'c'], 'width'))).toMatchObject({ a: { width: 10, height: 10 }, c: { width: 10, height: 20 } });
    expect(byId(matchSlotSize(slots, ['c', 'a'], 'both'))).toMatchObject({ a: { width: 20, height: 20 }, b: { height: 30 } });
    expect(matchSlotSize(slots, ['a'], 'both')).toBe(slots);
  });

  it('moves the selection together and keeps it on the page', () => {
    expect(byId(moveSlots(slots, ['a', 'b'], 5, -5))).toMatchObject({ a: { x: 15, y: 5 }, b: { x: 45, y: 25 }, c: { x: 70 } });
    // c ends at 90: at most +10 to the right; a starts at 10: at most -10 up
    expect(byId(moveSlots(slots, ['a', 'c'], 30, -30))).toMatchObject({ a: { x: 20, y: 0 }, c: { x: 80, y: 40 } });
  });

  it('finds slots touched by a selection rectangle', () => {
    expect(slotsInRect(slots, { x: 0, y: 0, width: 45, height: 35 })).toEqual(['a', 'b']);
    expect(slotsInRect(slots, { x: 91, y: 0, width: 5, height: 5 })).toEqual([]);
  });
});
