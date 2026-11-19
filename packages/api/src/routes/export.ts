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
/** Max. images per export request */
const MAX_EXPORT_IMAGES = Number(process.env.MAX_EXPORT_IMAGES) || 2000;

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
// Concurrency limit
// ============================================

let running = 0;
const waiting: (() => void)[] = [];

/** Exports rendering right now and waiting for a slot (for /metrics) */
export function exportLoad(): { running: number; waiting: number } {
  return { running, waiting: waiting.length };
}

async function withExportSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_EXPORTS) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

// ============================================
// Helpers
// ============================================

async function cleanupDir(dirPath: string): Promise<void> {
  await fs.rm(dirPath, { recursive: true, force: true }).catch(() => {});
}

function scheduleCleanup(dirPath: string): void {
  setTimeout(() => void cleanupDir(dirPath), TEMP_TTL_MS).unref();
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

/**
 * Abort signal for an export request: fires when the client closes the connection before the
 * response was sent (fetch aborted with „Abbrechen“, tab closed)
 */
export function clientGone(reply: Pick<FastifyReply, 'raw'>): AbortSignal {
  const controller = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

function sendError(fastify: FastifyInstance, reply: FastifyReply, error: unknown) {
  if (error instanceof ExportAbortedError) {
    // nobody is listening any more; 499 = client closed request (nginx convention)
    return reply.status(499).send({ error: 'Export aborted', message: error.message });
  }
  if (error instanceof PreflightError) {
    return reply.status(422).send({ error: 'Preflight failed', message: error.message, report: error.report });
  }
  fastify.log.error(error);
  return reply.status(500).send({
    error: 'Export failed',
    message: error instanceof Error ? error.message : 'Unknown error',
  });
}

const ID_PATTERN = /^[\w-]{1,64}$/;
const TMP_ID_PATTERN = /^tmp-\d+-[0-9a-f]{12}$/;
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

  // Settings/capabilities for the UI
  fastify.get('/export/presets', async () => ({
    presets: PRINT_SERVICE_PRESETS,
    paperStocks: PAPER_STOCKS,
    capabilities: await exportCapabilities(),
  }));

  // ------------------------------------------
  // Export a server-stored project
  // ------------------------------------------
  fastify.post<{
    Params: { id: string };
    Body: Partial<ExportSettings> & { strict?: boolean; templates?: unknown };
  }>('/projects/:id/export', async (request, reply) => {
    const projectId = request.params.id;
    if (!ID_PATTERN.test(projectId)) return reply.status(400).send({ error: 'Invalid project id' });

    let project = projectService.getProject(projectId);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    const signal = clientGone(reply);
    try {
      // The auth hook has checked that the project belongs to the current user; images come
      // from the user's uploaded originals (never from paths in the document)
      project = await withBlobPaths(project, currentUser(request).id, opts.derivatives, request.log);
      // Custom page templates of the client (as with POST /export)
      const templates = exportTemplates(builtInTemplates, project.templates, request.body?.templates);
      const projectExportDir = path.join(EXPORT_DIR, projectId);
      await fs.mkdir(projectExportDir, { recursive: true });
      const result = await withExportSlot(() =>
        exportToPdf(project!, templates, projectExportDir, sanitizeSettings(request.body), {
          failOnErrors: request.body?.strict === true,
          signal,
        }),
      );
      return exportResponse(result, '/exports', projectId);
    } catch (error) {
      return sendError(fastify, reply, error);
    }
  });

  // ------------------------------------------
  // Temporary export (local-first flow)
  // The client sends project JSON + image blobs (+ custom templates),
  // the server renders the PDFs; files are deleted after the TTL.
  // ------------------------------------------
  fastify.post('/export', { config: uploadRateLimit(fastify) }, async (request, reply) => {
    const sessionId = `tmp-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const sessionDir = path.join(TEMP_DIR, sessionId);
    const imageDir = path.join(sessionDir, 'images');
    const outputDir = path.join(sessionDir, 'output');

    await fs.mkdir(imageDir, { recursive: true });
    await fs.mkdir(outputDir, { recursive: true });
    // Downloads are only served to the user who started the export
    await fs.writeFile(path.join(sessionDir, OWNER_FILE), currentUser(request).id);
    scheduleCleanup(sessionDir);
    const signal = clientGone(reply);

    try {
      let project: BookProject | null = null;
      let rawSettings: unknown = {};
      let clientTemplates: PageTemplate[] = [];
      const imagePathMap = new Map<string, string>();

      const readJson = async (file: AsyncIterable<Buffer>) => {
        const chunks: Buffer[] = [];
        for await (const chunk of file) chunks.push(chunk);
        return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as unknown;
      };

      for await (const part of request.parts({ limits: { files: MAX_EXPORT_IMAGES + 3 } })) {
        if (part.type !== 'file') continue;
        if (part.fieldname === 'project') {
          project = (await readJson(part.file)) as BookProject;
        } else if (part.fieldname === 'settings') {
          rawSettings = await readJson(part.file);
        } else if (part.fieldname === 'templates') {
          clientTemplates = parseClientTemplates(await readJson(part.file));
        } else if (part.fieldname === 'images') {
          // Filename format: imageId__originalFilename.ext
          const filename = part.filename ?? 'unknown.jpg';
          const imageId = filename.split('__', 2)[0] ?? '';
          if (!ID_PATTERN.test(imageId)) {
            part.file.resume();
            continue;
          }
          const ext = (path.extname(filename) || '.jpg').toLowerCase().replace(/[^.\w]/g, '').slice(0, 6);
          const localPath = path.join(imageDir, `${imageId}${ext}`);
          await pipeline(part.file, createWriteStream(localPath));
          if (part.file.truncated) {
            throw new Error(`Bild ${filename} ist zu groß.`);
          }
          imagePathMap.set(imageId, localPath);
        } else {
          part.file.resume();
        }
      }

      if (!project || !Array.isArray(project.pages) || !project.cover || !project.size) {
        await cleanupDir(sessionDir);
        return reply.status(400).send({ error: 'Missing or invalid project data' });
      }

      // Only uploaded files may be used — never trust paths sent by the client
      project.images = (project.images ?? []).map((img) => ({
        ...img,
        metadata: { ...img.metadata, path: imagePathMap.get(img.id) ?? '' },
      }));

      const templates = exportTemplates(builtInTemplates, project.templates, clientTemplates);

      const strict = (rawSettings as { strict?: unknown })?.strict === true;
      const result = await withExportSlot(() =>
        exportToPdf(project!, templates, outputDir, sanitizeSettings(rawSettings), { failOnErrors: strict, signal }),
      );

      // Uploaded originals are no longer needed
      await cleanupDir(imageDir);
      return exportResponse(result, '/tmp-exports', sessionId);
    } catch (error) {
      await cleanupDir(sessionDir);
      return sendError(fastify, reply, error);
    }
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
