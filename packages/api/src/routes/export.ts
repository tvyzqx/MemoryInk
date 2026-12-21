import { FastifyInstance, FastifyReply } from 'fastify';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import * as projectService from '../services/project-service.js';
import * as blobs from '../services/blob-service.js';
import { UnsupportedImageError, type ImageDerivatives } from '../services/image-derivatives.js';
import { exportCapabilities, ExportAbortedError, exportToPdf, PreflightError, type ExportResult } from '@memoryink/pdf-exporter';
import { ExportJobs, TooManyJobsError, type ExportJobError } from '../services/export-jobs.js';
import {
  PRINT_SERVICE_PRESETS,
  PAPER_STOCKS,
  type BookProject,
  type ExportSettings,
  type PageTemplate,
} from '@memoryink/core';
import { exportTemplates, loadPageTemplates, parseClientTemplates } from '../services/templates.js';
import { currentUser, uploadRateLimit } from '../plugins/auth.js';

const EXPORT_DIR = process.env.EXPORT_DIR || './data/exports';
const TEMP_DIR = process.env.TEMP_DIR || './data/tmp';
/** TTL for temporary export files */
const TEMP_TTL_MS = Number(process.env.EXPORT_TTL_MS) || 30 * 60 * 1000;
/** Max. number of exports rendered at the same time (Chromium + Ghostscript are heavy) */
const MAX_CONCURRENT_EXPORTS = Number(process.env.MAX_CONCURRENT_EXPORTS) || 2;
/** Max. images per export upload */
const MAX_EXPORT_IMAGES = Number(process.env.MAX_EXPORT_IMAGES) || 2000;
/** Unfinished export jobs per user */
const MAX_JOBS_PER_USER = Number(process.env.MAX_EXPORT_JOBS_PER_USER) || 3;
/** An export upload that is not started within this time is deleted (also extended by each package) */
const UPLOAD_TTL_MS = Number(process.env.EXPORT_UPLOAD_TTL_MS) || 2 * 60 * 60 * 1000;
/** Max. size of the project/settings/templates JSON that starts an uploaded export */
const START_BODY_LIMIT = 16 * 1024 * 1024;

await fs.mkdir(EXPORT_DIR, { recursive: true });
await fs.mkdir(TEMP_DIR, { recursive: true });

// ============================================
// Settings validation
// ============================================

const FORMATS = ['pdf', 'pdf-x1a', 'pdf-x4'] as const;
const TARGETS = ['cover', 'content', 'all'] as const;
const PROFILES = ['sRGB', 'AdobeRGB', 'CMYK'] as const;
const PDFX = ['none', 'PDF/X-1a:2001', 'PDF/X-1a:2003', 'PDF/X-3:2002', 'PDF/X-4:2010'] as const;

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.includes(value as T) ? (value as T) : undefined;
}

function num(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
}

/** Whitelist and clamp client supplied export settings */
export function sanitizeSettings(input: unknown): Partial<ExportSettings> {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: Partial<ExportSettings> = {
    format: pick(s.format, FORMATS),
    target: pick(s.target, TARGETS),
    colorProfile: pick(s.colorProfile, PROFILES),
    pdfXConformance: pick(s.pdfXConformance, PDFX),
    dpi: num(s.dpi, 72, 600),
    quality: num(s.quality, 50, 100),
    includeCropMarks: typeof s.includeCropMarks === 'boolean' ? s.includeCropMarks : undefined,
    includeBleedMarks: typeof s.includeBleedMarks === 'boolean' ? s.includeBleedMarks : undefined,
    paperStock: pick(s.paperStock, Object.keys(PAPER_STOCKS) as (keyof typeof PAPER_STOCKS)[]),
    coverType: pick(s.coverType, ['softcover', 'hardcover'] as const),
    spineWidthMm: num(s.spineWidthMm, 0, 200),
    coverWrapMm: num(s.coverWrapMm, 0, 50),
    coverPanelExtraMm: num(s.coverPanelExtraMm, 0, 30),
    printServiceId: pick(s.printServiceId, PRINT_SERVICE_PRESETS.map((p) => p.id)),
    outputConditionIdentifier:
      typeof s.outputConditionIdentifier === 'string' && /^[\w .()-]{1,64}$/.test(s.outputConditionIdentifier)
        ? s.outputConditionIdentifier
        : undefined,
    spineText: typeof s.spineText === 'string' ? s.spineText.slice(0, 200) : undefined,
    pageLayout: pick(s.pageLayout, ['single', 'spreads'] as const),
    safeMarginMm: num(s.safeMarginMm, 0, 50),
    gutterMarginMm: num(s.gutterMarginMm, 0, 50),
    proof: s.proof === true ? true : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

// ============================================
// Jobs (concurrency limit + queue)
// ============================================

/** Export jobs of this process (exports run as jobs: proxies cut long requests) */
export const exportJobs = new ExportJobs({
  maxConcurrent: MAX_CONCURRENT_EXPORTS,
  maxPerUser: MAX_JOBS_PER_USER,
  ttlMs: TEMP_TTL_MS,
});

/** Exports rendering right now and waiting for a slot (for /metrics) */
export function exportLoad(): { running: number; waiting: number } {
  return exportJobs.load();
}

// ============================================
// Helpers
// ============================================

async function cleanupDir(dirPath: string): Promise<void> {
  await fs.rm(dirPath, { recursive: true, force: true }).catch(() => {});
}

function fileUrl(prefix: string, id: string, filePath: string | undefined): string | null {
  return filePath ? `${prefix}/${encodeURIComponent(id)}/${encodeURIComponent(path.basename(filePath))}` : null;
}

function exportResponse(result: ExportResult, prefix: string, id: string) {
  return {
    success: true,
    pageCount: result.pageCount,
    report: result.report,
    downloadUrls: {
      cover: fileUrl(prefix, id, result.coverPath),
      content: fileUrl(prefix, id, result.contentPath),
      report: fileUrl(prefix, id, result.reportPath),
      proof: fileUrl(prefix, id, result.proofPath),
    },
  };
}

/** Error of a failed export job; null = cancelled */
export function describeExportError(error: unknown): ExportJobError | null {
  if (error instanceof ExportAbortedError) return null;
  if (error instanceof PreflightError) {
    return { status: 422, error: 'Preflight failed', message: error.message, report: error.report };
  }
  return { status: 500, error: 'Export failed', message: error instanceof Error ? error.message : 'Unknown error' };
}

function jobErrorHandler(fastify: FastifyInstance) {
  return (error: unknown) => {
    const described = describeExportError(error);
    if (described?.status === 500) fastify.log.error(error);
    return described;
  };
}

function tooManyJobs(reply: FastifyReply, error: TooManyJobsError) {
  return reply.status(429).send({ error: 'Too many exports', message: error.message });
}

const ID_PATTERN = /^[\w-]{1,64}$/;
const TMP_ID_PATTERN = /^tmp-\d+-[0-9a-f]{12}$/;
const JOB_ID_PATTERN = /^job-[0-9a-f]{24}$/;
/** File in a temporary export directory naming the user it belongs to */
const OWNER_FILE = 'owner';

/** Owner (users.id) of a temporary export, null if unknown/expired */
async function tmpExportOwner(sessionDir: string): Promise<string | null> {
  try {
    return (await fs.readFile(path.join(sessionDir, OWNER_FILE), 'utf-8')).trim() || null;
  } catch {
    return null;
  }
}

/** Serve a file from `dir` after validating that it stays inside it */
async function sendExportFile(reply: FastifyReply, dir: string, filename: string) {
  const resolvedDir = path.resolve(dir);
  const filePath = path.resolve(resolvedDir, filename);
  if (path.dirname(filePath) !== resolvedDir || !/\.(pdf|json)$/i.test(filename)) {
    return reply.status(400).send({ error: 'Invalid file name' });
  }
  try {
    await fs.access(filePath);
  } catch {
    return reply.status(404).send({ error: 'File not found or expired' });
  }
  const asciiName = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  reply.header(
    'Content-Disposition',
    `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  return reply.sendFile(path.basename(filePath), resolvedDir);
}

// ============================================
// Export uploads (local-first flow)
// ============================================
//
// The client uploads the originals in packages (proxies limit the request size, Cloudflare to
// 100 MB) into a temporary directory tmp-<time>-<random> and then starts the export job with
// project, settings and templates. The rendered files are served from the same directory
// (/tmp-exports/:id/:file) to the owner only, until the TTL expires.

interface UploadSession {
  ownerId: string;
  /** Job started — no more packages accepted */
  started: boolean;
  timer?: NodeJS.Timeout;
}

const uploads = new Map<string, UploadSession>();

function uploadDir(id: string): string {
  return path.join(TEMP_DIR, id);
}

/** (Re)schedule the deletion of a temporary export directory; ms = null keeps it (job running) */
function expireUpload(id: string, ms: number | null): void {
  const session = uploads.get(id);
  if (session?.timer) clearTimeout(session.timer);
  if (!session || ms === null) return;
  session.timer = setTimeout(() => {
    uploads.delete(id);
    void cleanupDir(uploadDir(id));
  }, ms).unref();
}

/** Remove a temporary export directory now */
async function dropUpload(id: string): Promise<void> {
  expireUpload(id, null);
  uploads.delete(id);
  await cleanupDir(uploadDir(id));
}

/** Upload session of `ownerId`, null if unknown/expired/someone else's */
function ownUpload(id: string, ownerId: string): UploadSession | null {
  if (!TMP_ID_PATTERN.test(id)) return null;
  const session = uploads.get(id);
  return session && session.ownerId === ownerId ? session : null;
}

/** Temporary exports left behind by an earlier process (their timers are gone) */
async function sweepTempDir(): Promise<void> {
  const cutoff = Date.now() - Math.max(TEMP_TTL_MS, UPLOAD_TTL_MS);
  for (const name of await fs.readdir(TEMP_DIR).catch(() => [] as string[])) {
    const m = /^tmp-(\d+)-/.exec(name);
    if (m && Number(m[1]) < cutoff && !uploads.has(name)) await cleanupDir(path.join(TEMP_DIR, name));
  }
}

/** Uploaded images of a session: image id → file */
async function uploadedImages(imageDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const name of await fs.readdir(imageDir).catch(() => [] as string[])) {
    const id = name.replace(/\.[^.]*$/, '');
    if (ID_PATTERN.test(id)) map.set(id, path.join(imageDir, name));
  }
  return map;
}

// ============================================
// Routes
// ============================================

export interface ExportRoutesOptions {
  /** Originals of synced projects (blobs, HEIC converted) — stage 5 */
  derivatives?: ImageDerivatives;
}

/**
 * Synced projects (stage 5): point each image to the owner's blob (HEIC converted), never to a
 * path from the client-written document. Images without a usable blob stay empty (IMAGE_MISSING).
 */
async function withBlobPaths(
  project: BookProject,
  ownerId: string,
  derivatives: ImageDerivatives | undefined,
  log: FastifyInstance['log'],
): Promise<BookProject> {
  const images = await Promise.all(
    project.images.map(async (img) => {
      let resolved = '';
      const sha256 = img.metadata?.sha256;
      const record = sha256 && derivatives ? blobs.getBlob(ownerId, sha256) : null;
      if (record && derivatives) {
        try {
          resolved = (await derivatives.decodablePath(record.sha256, record.mimeType)) ?? '';
        } catch (err) {
          if (!(err instanceof UnsupportedImageError)) throw err;
          log.warn({ sha256, err: err.message }, 'Bild für den Export nicht lesbar');
        }
      }
      return { ...img, metadata: { ...img.metadata, path: resolved } };
    }),
  );
  return { ...project, images };
}

export async function exportRoutes(fastify: FastifyInstance, opts: ExportRoutesOptions = {}) {
  const builtInTemplates = await loadPageTemplates();
  fastify.log.info(`Export: ${builtInTemplates.size} Seitenvorlagen geladen`);
  await sweepTempDir();
  const onJobError = jobErrorHandler(fastify);

  // Settings/capabilities for the UI
  fastify.get('/export/presets', async () => ({
    presets: PRINT_SERVICE_PRESETS,
    paperStocks: PAPER_STOCKS,
    capabilities: await exportCapabilities(),
  }));

  // ------------------------------------------
  // Export a server-stored (synced) project — answers 202 with the job
  // ------------------------------------------
  fastify.post<{
    Params: { id: string };
    Body: Partial<ExportSettings> & { strict?: boolean; templates?: unknown };
  }>('/projects/:id/export-jobs', async (request, reply) => {
    const projectId = request.params.id;
    if (!ID_PATTERN.test(projectId)) return reply.status(400).send({ error: 'Invalid project id' });

    const stored = projectService.getProject(projectId);
    if (!stored) {
      return reply.status(404).send({ error: 'Project not found' });
    }
    const ownerId = currentUser(request).id;
    const body = request.body ?? {};
    // Custom page templates of the client (as with uploaded exports)
    const templates = exportTemplates(builtInTemplates, stored.templates, body.templates);
    const settings = sanitizeSettings(body);

    try {
      const job = exportJobs.create(
        ownerId,
        async ({ signal, onProgress }) => {
          // The auth hook has checked that the project belongs to the current user; images come
          // from the user's uploaded originals (never from paths in the document)
          const project = await withBlobPaths(stored, ownerId, opts.derivatives, fastify.log);
          const projectExportDir = path.join(EXPORT_DIR, projectId);
          await fs.mkdir(projectExportDir, { recursive: true });
          const result = await exportToPdf(project, templates, projectExportDir, settings, {
            failOnErrors: body.strict === true,
            signal,
            onProgress,
          });
          return exportResponse(result, '/exports', projectId);
        },
        onJobError,
      );
      return reply.status(202).send(job);
    } catch (error) {
      if (error instanceof TooManyJobsError) return tooManyJobs(reply, error);
      throw error;
    }
  });

  // ------------------------------------------
  // Uploaded export (local-first flow): create → images (packages) → export-jobs
  // ------------------------------------------
  fastify.post('/export-uploads', async (request, reply) => {
    const id = `tmp-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const dir = uploadDir(id);
    await fs.mkdir(path.join(dir, 'images'), { recursive: true });
    await fs.mkdir(path.join(dir, 'output'), { recursive: true });
    // Uploads and downloads are only served to the user who created them
    const ownerId = currentUser(request).id;
    await fs.writeFile(path.join(dir, OWNER_FILE), ownerId);
    uploads.set(id, { ownerId, started: false });
    expireUpload(id, UPLOAD_TTL_MS);
    return reply.status(201).send({ id, maxImages: MAX_EXPORT_IMAGES });
  });

  fastify.post<{ Params: { id: string } }>(
    '/export-uploads/:id/images',
    { config: uploadRateLimit(fastify) },
    async (request, reply) => {
      const { id } = request.params;
      const session = ownUpload(id, currentUser(request).id);
      if (!session) return reply.status(404).send({ error: 'Upload not found or expired' });
      if (session.started) return reply.status(409).send({ error: 'Export already started' });
      expireUpload(id, UPLOAD_TTL_MS);

      const imageDir = path.join(uploadDir(id), 'images');
      let count = (await fs.readdir(imageDir)).length;
      let received = 0;
      for await (const part of request.parts({ limits: { files: MAX_EXPORT_IMAGES } })) {
        if (part.type !== 'file') continue;
        if (part.fieldname !== 'images') {
          part.file.resume();
          continue;
        }
        // Filename format: imageId__originalFilename.ext
        const filename = part.filename ?? 'unknown.jpg';
        const imageId = filename.split('__', 2)[0] ?? '';
        if (!ID_PATTERN.test(imageId)) {
          part.file.resume();
          continue;
        }
        if (count >= MAX_EXPORT_IMAGES) {
          part.file.resume();
          return reply.status(413).send({ error: 'Too many images', message: `Höchstens ${MAX_EXPORT_IMAGES} Bilder pro Export.` });
        }
        const ext = (path.extname(filename) || '.jpg').toLowerCase().replace(/[^.\w]/g, '').slice(0, 6);
        // one file per image id (a repeated package replaces it)
        for (const old of (await fs.readdir(imageDir)).filter((n) => n.replace(/\.[^.]*$/, '') === imageId)) {
          await fs.rm(path.join(imageDir, old), { force: true });
          count--;
        }
        const localPath = path.join(imageDir, `${imageId}${ext}`);
        await pipeline(part.file, createWriteStream(localPath));
        if (part.file.truncated) {
          await fs.rm(localPath, { force: true });
          return reply.status(413).send({ error: 'Image too large', message: `Bild ${filename} ist zu groß.` });
        }
        count++;
        received++;
      }
      return { received, total: count };
    },
  );

  fastify.post<{ Params: { id: string }; Body: { project?: unknown; settings?: unknown; templates?: unknown } }>(
    '/export-uploads/:id/export-jobs',
    { bodyLimit: START_BODY_LIMIT },
    async (request, reply) => {
      const { id } = request.params;
      const ownerId = currentUser(request).id;
      const session = ownUpload(id, ownerId);
      if (!session) return reply.status(404).send({ error: 'Upload not found or expired' });
      if (session.started) return reply.status(409).send({ error: 'Export already started' });

      const project = request.body?.project as BookProject | undefined;
      if (!project || typeof project !== 'object' || !Array.isArray(project.pages) || !project.cover || !project.size) {
        return reply.status(400).send({ error: 'Missing or invalid project data' });
      }
      const rawSettings = request.body?.settings ?? {};
      const strict = (rawSettings as { strict?: unknown })?.strict === true;
      const templates = exportTemplates(builtInTemplates, project.templates, parseClientTemplates(request.body?.templates));
      const dir = uploadDir(id);

      try {
        const job = exportJobs.create(
          ownerId,
          async ({ signal, onProgress }) => {
            // Only uploaded files may be used — never trust paths sent by the client
            const imagePaths = await uploadedImages(path.join(dir, 'images'));
            const withUploads: BookProject = {
              ...project,
              images: (project.images ?? []).map((img) => ({
                ...img,
                metadata: { ...img.metadata, path: imagePaths.get(img.id) ?? '' },
              })),
            };
            try {
              const result = await exportToPdf(withUploads, templates, path.join(dir, 'output'), sanitizeSettings(rawSettings), {
                failOnErrors: strict,
                signal,
                onProgress,
              });
              // Uploaded originals are no longer needed; the PDFs stay until the TTL
              await cleanupDir(path.join(dir, 'images'));
              expireUpload(id, TEMP_TTL_MS);
              return exportResponse(result, '/tmp-exports', id);
            } catch (error) {
              await dropUpload(id);
              throw error;
            }
          },
          onJobError,
        );
        session.started = true;
        expireUpload(id, null);
        return reply.status(202).send(job);
      } catch (error) {
        if (error instanceof TooManyJobsError) return tooManyJobs(reply, error);
        throw error;
      }
    },
  );

  // Cancel an upload before the export was started (the job is cancelled via /export-jobs)
  fastify.delete<{ Params: { id: string } }>('/export-uploads/:id', async (request, reply) => {
    const { id } = request.params;
    const session = ownUpload(id, currentUser(request).id);
    if (!session) return reply.status(404).send({ error: 'Upload not found or expired' });
    if (session.started) return reply.status(409).send({ error: 'Export already started' });
    await dropUpload(id);
    return reply.status(204).send();
  });

  // ------------------------------------------
  // Jobs: state and cancel
  // ------------------------------------------
  fastify.get<{ Params: { jobId: string } }>('/export-jobs/:jobId', async (request, reply) => {
    const { jobId } = request.params;
    const job = JOB_ID_PATTERN.test(jobId) ? exportJobs.get(jobId, currentUser(request).id) : null;
    if (!job) return reply.status(404).send({ error: 'Export job not found or expired' });
    reply.header('Cache-Control', 'no-store');
    return job;
  });

  fastify.delete<{ Params: { jobId: string } }>('/export-jobs/:jobId', async (request, reply) => {
    const { jobId } = request.params;
    const job = JOB_ID_PATTERN.test(jobId) ? exportJobs.cancel(jobId, currentUser(request).id) : null;
    if (!job) return reply.status(404).send({ error: 'Export job not found or expired' });
    return job;
  });

  // ------------------------------------------
  // Downloads (project ownership of /exports/:id is checked in plugins/auth.ts)
  // ------------------------------------------
  fastify.get<{ Params: { id: string; filename: string } }>(
    '/exports/:id/:filename',
    async (request, reply) => {
      const { id, filename } = request.params;
      if (!ID_PATTERN.test(id)) return reply.status(400).send({ error: 'Invalid id' });
      return sendExportFile(reply, path.join(EXPORT_DIR, id), filename);
    },
  );

  fastify.get<{ Params: { sessionId: string; filename: string } }>(
    '/tmp-exports/:sessionId/:filename',
    async (request, reply) => {
      const { sessionId, filename } = request.params;
      if (!TMP_ID_PATTERN.test(sessionId)) return reply.status(400).send({ error: 'Invalid id' });
      const sessionDir = path.join(TEMP_DIR, sessionId);
      if ((await tmpExportOwner(sessionDir)) !== currentUser(request).id) {
        return reply.status(404).send({ error: 'File not found or expired' });
      }
      return sendExportFile(reply, path.join(sessionDir, 'output'), filename);
    },
  );
}
