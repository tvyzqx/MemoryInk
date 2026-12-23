/**
 * Duration of the last export (per kind) for the time estimate in the export step. Stored in
 * localStorage of this device; exports of other sizes are scaled by the number of pages.
 */

/** `-device`: made on this device, otherwise on the server; `cmyk`: CMYK or PDF/X, much slower there */
export type ExportKind = 'print' | 'proof' | 'print-device' | 'cmyk-device' | 'proof-device';

interface Timing {
  ms: number;
  pages: number;
}

const KEY = 'memoryink:export-timing';

function read(): Partial<Record<ExportKind, Timing>> {
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}');
    return stored && typeof stored === 'object' ? (stored as Partial<Record<ExportKind, Timing>>) : {};
  } catch {
    return {};
  }
}

/** Remember how long a finished export took */
export function recordExportDuration(kind: ExportKind, ms: number, pages: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...read(), [kind]: { ms: Math.round(ms), pages: Math.max(1, pages) } }));
  } catch {
    /* private mode / quota — the estimate is optional */
  }
}

/** Expected duration (ms) of an export with `pages` pages; null without an earlier export */
export function estimateExportMs(kind: ExportKind, pages: number): number | null {
  const last = read()[kind];
  if (!last || !(last.ms > 0) || !(last.pages > 0)) return null;
  // a fixed part (browser start, upload) plus a part per page
  const fixed = Math.min(last.ms * 0.3, 5000);
  const perPage = (last.ms - fixed) / last.pages;
  return Math.round(fixed + perPage * Math.max(1, pages));
}

/** „0:42“, „12:05“ */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
