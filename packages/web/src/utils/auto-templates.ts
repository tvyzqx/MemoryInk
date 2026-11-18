import type { PageTemplate } from '@memoryink/core';

// ============================================
// Own templates in "Layout generieren"
// ============================================
//
// Own templates (with at least one image slot) join the automatic layout by default. The ids the
// user switched off are kept on the device, so new templates are on without asking.

const KEY = 'memoryink:auto-layout-excluded';

/** Own templates that can take part in the automatic layout (at least one image slot) */
export function autoLayoutCandidates(templates: readonly PageTemplate[]): PageTemplate[] {
  return templates.filter((t) => t.slots.some((s) => s.type === 'image'));
}

export function readExcludedAutoTemplates(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

export function writeExcludedAutoTemplates(ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify([...ids]));
  } catch {
    /* private mode / quota */
  }
}
