import type { Page } from '@memoryink/core';

const MAX_SLOT_CONTENT = 200;

/** Light structural check of page content sent by a client */
export function parsePageContent(input: unknown): Page['content'] | null {
  if (!Array.isArray(input) || input.length > MAX_SLOT_CONTENT) return null;
  for (const item of input) {
    if (!item || typeof item !== 'object') return null;
    const c = item as Record<string, unknown>;
    if (typeof c.slotId !== 'string' || c.slotId.length === 0 || c.slotId.length > 80) return null;
    if (c.type === 'image' && typeof c.imageId !== 'string') return null;
    if (c.type === 'text' && typeof c.text !== 'string') return null;
    if (c.type !== 'image' && c.type !== 'text') return null;
  }
  return input as Page['content'];
}

