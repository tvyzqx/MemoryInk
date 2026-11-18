import { IMAGE_FILTERS, IMAGE_FITS, IMAGE_ROTATIONS, type Page } from '@memoryink/core';

const MAX_SLOT_CONTENT = 200;

/** Light structural check of page content sent by a client */
export function parsePageContent(input: unknown): Page['content'] | null {
  if (!Array.isArray(input) || input.length > MAX_SLOT_CONTENT) return null;
  for (const item of input) {
    if (!item || typeof item !== 'object') return null;
    const c = item as Record<string, unknown>;
    if (typeof c.slotId !== 'string' || c.slotId.length === 0 || c.slotId.length > 80) return null;
    if (c.type === 'image' && typeof c.imageId !== 'string') return null;
    // optional image edits (absent in older projects)
    if (c.rotation !== undefined && !IMAGE_ROTATIONS.includes(c.rotation as never)) return null;
    if (c.flipX !== undefined && typeof c.flipX !== 'boolean') return null;
    if (c.filter !== undefined && !IMAGE_FILTERS.includes(c.filter as never)) return null;
    if (c.fit !== undefined && !IMAGE_FITS.includes(c.fit as never)) return null;
    if (c.type === 'text' && typeof c.text !== 'string') return null;
    if (c.type !== 'image' && c.type !== 'text') return null;
  }
  return input as Page['content'];
}

