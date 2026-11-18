import type { FastifyInstance, FastifyRequest } from 'fastify';
import * as crypto from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { db } from '../db/schema.js';
import { lastGcReport, previewCacheSize } from '../services/gc.js';
import { exportLoad } from './export.js';

// ============================================
// Monitoring (stage 6): /health and /metrics
// ============================================

export interface OpsRoutesOptions {
  /** Directories that must be writable (blob store, preview cache) */
  dirs: Record<string, string>;
  /** Bearer token for /metrics; null: loopback only (without forwarding headers) */
  metricsToken: string | null;
  heicConverterAvailable: boolean;
  /** Counter of 507 answers since the start */
  counters: { quotaExceeded: number };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const CACHE_SIZE_TTL_MS = 5 * 60_000;

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Without METRICS_TOKEN only direct local requests: a reverse proxy on the same host would make
 * every request look local, so requests with forwarding headers are refused.
 */
function metricsAllowed(request: FastifyRequest, token: string | null): boolean {
  if (token) {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.authorization ?? '');
    return !!m && safeEqual(m[1]!, token);
  }
  const forwarded = request.headers['x-forwarded-for'] ?? request.headers.forwarded ?? request.headers['x-real-ip'];
  return LOOPBACK.has(request.socket.remoteAddress ?? '') && forwarded === undefined;
}

async function writable(dir: string): Promise<string | null> {
  try {
    await fsp.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.health-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    await fsp.writeFile(probe, 'ok');
    await fsp.rm(probe, { force: true });
    return null;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? 'error';
  }
}

type Sample = [labels: Record<string, string> | null, value: number];

function metric(lines: string[], name: string, type: 'gauge' | 'counter', help: string, samples: Sample[]): void {
  lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
  for (const [labels, value] of samples) {
    const l = labels
      ? `{${Object.entries(labels)
          .map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`)
          .join(',')}}`
      : '';
    lines.push(`${name}${l} ${Number.isFinite(value) ? value : 0}`);
  }
}

export async function opsRoutes(fastify: FastifyInstance, opts: OpsRoutesOptions) {
  let cacheSize: { bytes: number; files: number; at: number } | null = null;

  fastify.get('/health', async (_request, reply) => {
    const checks: Record<string, string> = {};
    try {
      db.prepare('SELECT 1').get();
      checks.database = 'ok';
    } catch (err) {
      checks.database = (err as Error).message;
    }
    for (const [name, dir] of Object.entries(opts.dirs)) checks[name] = (await writable(dir)) ?? 'ok';
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply
      .status(ok ? 200 : 503)
      .header('Cache-Control', 'no-store')
      .send({ status: ok ? 'ok' : 'error', timestamp: new Date().toISOString(), checks });
  });

  fastify.get('/metrics', async (request, reply) => {
    if (!metricsAllowed(request, opts.metricsToken)) {
      return reply.status(opts.metricsToken ? 401 : 403).send({ error: 'Forbidden' });
    }
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    const blobsRow = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM blobs').get() as {
      n: number;
      bytes: number;
    };
    const files = count('SELECT COUNT(DISTINCT sha256) AS n FROM blobs');
    if (!cacheSize || Date.now() - cacheSize.at > CACHE_SIZE_TTL_MS) {
      cacheSize = { ...(await previewCacheSize(opts.dirs.previews ?? '')), at: Date.now() };
    }
    const gc = lastGcReport();
    const load = exportLoad();
    const mem = process.memoryUsage();

    const lines: string[] = [];
    metric(lines, 'memoryink_users', 'gauge', 'Accounts (active and revoked)', [
      [{ state: 'active' }, count('SELECT COUNT(*) AS n FROM users WHERE revoked_at IS NULL')],
      [{ state: 'revoked' }, count('SELECT COUNT(*) AS n FROM users WHERE revoked_at IS NOT NULL')],
    ]);
    metric(lines, 'memoryink_projects', 'gauge', 'Synced projects', [
      [{ state: 'active' }, count('SELECT COUNT(*) AS n FROM projects WHERE revision > 0 AND deleted_at IS NULL')],
      [{ state: 'deleted' }, count('SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NOT NULL')],
    ]);
    metric(lines, 'memoryink_blob_rows', 'gauge', 'Images per account (owner, hash)', [[null, blobsRow.n]]);
    metric(lines, 'memoryink_blob_account_bytes', 'gauge', 'Sum of image sizes over all accounts (quota usage)', [
      [null, blobsRow.bytes],
    ]);
    metric(lines, 'memoryink_blob_files', 'gauge', 'Stored originals (deduplicated)', [[null, files]]);
    metric(lines, 'memoryink_preview_cache_bytes', 'gauge', 'Size of the preview cache', [[null, cacheSize.bytes]]);
    metric(lines, 'memoryink_preview_cache_files', 'gauge', 'Files in the preview cache', [[null, cacheSize.files]]);
    metric(lines, 'memoryink_exports_running', 'gauge', 'PDF exports rendering', [[null, load.running]]);
    metric(lines, 'memoryink_exports_waiting', 'gauge', 'PDF exports waiting for a slot', [[null, load.waiting]]);
    metric(lines, 'memoryink_heic_converter_available', 'gauge', '1 if HEIC images can be converted', [
      [null, opts.heicConverterAvailable ? 1 : 0],
    ]);
    metric(lines, 'memoryink_quota_exceeded_total', 'counter', 'Uploads refused for the quota since the start', [
      [null, opts.counters.quotaExceeded],
    ]);
    if (gc) {
      metric(lines, 'memoryink_gc_last_run_timestamp_seconds', 'gauge', 'Start of the last cleanup run', [
        [null, Math.floor(Date.parse(gc.startedAt) / 1000)],
      ]);
      metric(lines, 'memoryink_gc_last_duration_seconds', 'gauge', 'Duration of the last cleanup run', [
        [null, gc.durationMs / 1000],
      ]);
      metric(lines, 'memoryink_gc_last_freed_bytes', 'gauge', 'Bytes freed by the last cleanup run', [
        [null, gc.blobBytes + gc.previewBytes],
      ]);
      metric(lines, 'memoryink_gc_dangling_rows', 'gauge', 'Image rows without file found by the last run', [
        [null, gc.danglingRows],
      ]);
    }
    metric(lines, 'process_resident_memory_bytes', 'gauge', 'Resident memory', [[null, mem.rss]]);
    metric(lines, 'process_heap_used_bytes', 'gauge', 'V8 heap in use', [[null, mem.heapUsed]]);
    metric(lines, 'process_uptime_seconds', 'gauge', 'Uptime of the API process', [[null, Math.floor(process.uptime())]]);

    return reply
      .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .send(`${lines.join('\n')}\n`);
  });
}
