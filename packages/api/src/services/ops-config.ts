// ============================================
// Operations settings (stage 6): quota, cleanup job, metrics
// ============================================

const UNITS: Record<string, number> = { '': 1, B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/**
 * Parse a size like `10G`, `500M`, `1.5G`, `2048` (bytes) or `10GB`/`10GiB` (base 1024).
 * Returns null for invalid input.
 */
export function parseSize(value: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]?)(?:I?B)?\s*$/i.exec(value);
  if (!m) return null;
  const unit = UNITS[m[2]!.toUpperCase()]!;
  const bytes = Math.round(Number(m[1]) * unit);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Human-readable size (base 1024, German decimal comma) */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0).replace('.', ',')} ${units[unit]}`;
}

export class OpsConfigError extends Error {}

export interface OpsConfig {
  /** Default quota per account in bytes (null: unlimited) */
  defaultQuotaBytes: number | null;
  /** Interval of the cleanup job in the API process (0: off) */
  gcIntervalMs: number;
  /** Unreferenced blobs younger than this are kept */
  blobGraceMs: number;
  /** Tombstones older than this are removed */
  tombstoneTtlMs: number;
  /** Upper limit of the preview cache (0: no limit) */
  previewCacheMaxBytes: number;
  /** Bearer token for /metrics (null: loopback only) */
  metricsToken: string | null;
  /** Max. size of an account ZIP uploaded to POST /account/import (null: unlimited) */
  importMaxBytes: number | null;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function nonNegative(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new OpsConfigError(`${name} muss eine Zahl ≥ 0 sein.`);
  return n;
}

function size(env: NodeJS.ProcessEnv, name: string, fallback: number | null): number | null {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (/^\s*(unlimited|none)\s*$/i.test(raw)) return null;
  const bytes = parseSize(raw);
  if (bytes === null) throw new OpsConfigError(`${name}: ungültige Größe „${raw}“ (z. B. 10G, 500M).`);
  return bytes;
}

export function parseOpsConfig(env: NodeJS.ProcessEnv = process.env): OpsConfig {
  const quota = size(env, 'QUOTA_BYTES', null);
  return {
    defaultQuotaBytes: quota === 0 ? null : quota,
    gcIntervalMs: nonNegative(env, 'GC_INTERVAL_HOURS', 24) * HOUR,
    blobGraceMs: nonNegative(env, 'GC_BLOB_GRACE_HOURS', 72) * HOUR,
    tombstoneTtlMs: nonNegative(env, 'TOMBSTONE_TTL_DAYS', 90) * DAY,
    previewCacheMaxBytes: size(env, 'PREVIEW_CACHE_MAX_BYTES', 2 * 1024 ** 3) ?? 0,
    metricsToken: env.METRICS_TOKEN?.trim() || null,
    importMaxBytes: size(env, 'IMPORT_MAX_BYTES', 20 * 1024 ** 3),
  };
}
