/**
 * Export API client.
 * Sends project + images to the server for PDF generation.
 * Images only leave the browser when the user explicitly exports, and only
 * the images that are actually placed in the book are uploaded.
 *
 * The API sits behind a proxy (Cloudflare) that cuts requests after 100 s and refuses
 * bodies over 100 MB. So the images go up in packages, and the export runs as a job on
 * the server that is polled until it is done.
 */

import { allPages, masterImageIds, type BookProject, type ExportReport, type ExportSettings, type Page, type PageTemplate } from '@memoryink/core';
import { getProjectImageBlobs } from '../store/local-db.js';
import { API_BASE, apiFetch, AuthRequiredError, isApiUrl, type AuthMode } from './client.js';

export interface ExportResult {
  success: boolean;
  pageCount: number;
  report: ExportReport;
  downloadUrls: {
    cover: string | null;
    content: string | null;
    report: string | null;
    /** Proof PDF (Korrekturabzug) — only for `proof: true` */
    proof?: string | null;
  };
  /** Set for exports made on this device: the URLs are object URLs and carry no file name */
  fileNames?: { cover?: string; content?: string; proof?: string; report: string };
}

/** Step of a running export on the server (mirrors ExportStepProgress in pdf-exporter) */
export type ServerExportStep =
  | { step: 'layout' }
  | { step: 'render'; part: 'cover' | 'content' | 'proof' }
  | { step: 'convert'; part: 'cover' | 'content' };

export type ExportProgress =
  | { phase: 'sync' }
  /** Images collected and uploaded (local export) */
  | { phase: 'upload'; done: number; total: number }
  | { phase: 'queued'; position: number }
  /** Ghostscript is loaded (CMYK and PDF/X on this device) */
  | { phase: 'load' }
  /** Images cropped and scaled (export on this device) */
  | { phase: 'images'; done: number; total: number }
  | { phase: 'render'; step?: ServerExportStep };

/** The user cancelled the export („Abbrechen“) */
export class ExportCancelledError extends Error {
  constructor() {
    super('Export abgebrochen.');
    this.name = 'ExportCancelledError';
  }
}

function checkCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ExportCancelledError();
}

export class ExportError extends Error {
  constructor(
    message: string,
    public readonly report?: ExportReport,
  ) {
    super(message);
    this.name = 'ExportError';
  }
}

/** IDs of all images placed on the cover, a content page or as background of a master page */
export function usedImageIds(project: BookProject): Set<string> {
  const ids = new Set<string>(masterImageIds(project));
  const collect = (page: Page) => {
    for (const c of page.content) {
      if (c.type === 'image' && c.imageId) ids.add(c.imageId);
    }
  };
  allPages(project).forEach(collect);
  return ids;
}

/** Page templates used by the project (sent along so custom templates work) */
export function usedTemplates(project: BookProject, templates: PageTemplate[]): PageTemplate[] {
  const ids = new Set(allPages(project).map((p) => p.templateId));
  return templates.filter((t) => ids.has(t.id));
}

function safeName(name: string): string {
  return name.replace(/[^\w.\-]/g, '_').slice(0, 80) || 'image.jpg';
}

/** Max. bytes of images per upload request (Cloudflare refuses bodies over 100 MB) */
export const UPLOAD_PACKAGE_BYTES = 80 * 1000 * 1000;
/** How often a running job is polled */
export const JOB_POLL_MS = 2000;
/** Failed polls in a row before the export counts as unreachable */
const MAX_POLL_FAILURES = 5;

function unreachable(): ExportError {
  return new ExportError(`Der Export-Server (${API_BASE}) ist nicht erreichbar. Läuft die MemoryInk-API?`);
}

/** fetch against the API; network errors become ExportError (or ExportCancelledError) */
async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    return await apiFetch(path, { ...init, signal });
  } catch {
    checkCancelled(signal);
    throw unreachable();
  }
}

/** JSON body of an API answer; errors become AuthRequiredError / ExportError */
async function readBody<T>(response: Response, signal?: AbortSignal): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  checkCancelled(signal);
  if (response.status === 401) {
    throw new AuthRequiredError((body.authMode as AuthMode | undefined) ?? 'token');
  }
  if (!response.ok) {
    const message = typeof body.message === 'string' && body.message ? body.message : null;
    throw new ExportError(
      message ??
        (response.status === 413
          ? 'Die Anfrage ist zu groß für den Server.'
          : response.status === 524 || response.status === 504
            ? 'Der Server hat zu lange nicht geantwortet.'
            : `Export fehlgeschlagen (HTTP ${response.status})`),
      body.report as ExportReport | undefined,
    );
  }
  return body as T;
}

/** State of an export job (GET /export-jobs/:id) */
interface ExportJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  queuePosition?: number;
  progress?: ServerExportStep;
  result?: ExportResult;
  error?: { status: number; error: string; message: string; report?: ExportReport };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

function reportJob(job: ExportJob, onProgress?: (p: ExportProgress) => void): void {
  if (job.status === 'queued') onProgress?.({ phase: 'queued', position: job.queuePosition ?? 1 });
  else if (job.status === 'running') onProgress?.({ phase: 'render', ...(job.progress ? { step: job.progress } : {}) });
}

/**
 * Poll an export job until it ends. „Abbrechen“ (signal) cancels the job on the server.
 * Short network failures are tolerated; a job the server no longer knows (API restarted)
 * ends the export with a hint to start it again.
 */
export async function waitForExportJob(
  started: ExportJob,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
  pollMs = JOB_POLL_MS,
): Promise<ExportResult> {
  let job = started;
  let failures = 0;
  const url = `/export-jobs/${encodeURIComponent(started.id)}`;
  try {
    for (;;) {
      checkCancelled(signal);
      if (job.status === 'done') return job.result!;
      if (job.status === 'cancelled') throw new ExportCancelledError();
      if (job.status === 'failed') {
        throw new ExportError(job.error?.message || 'Export fehlgeschlagen', job.error?.report);
      }
      reportJob(job, onProgress);
      await wait(pollMs, signal);
      checkCancelled(signal);

      let response: Response;
      try {
        response = await apiFetch(url, { signal });
      } catch {
        checkCancelled(signal);
        if (++failures >= MAX_POLL_FAILURES) throw unreachable();
        continue;
      }
      if (response.status === 404) {
        throw new ExportError('Der Export wurde auf dem Server unterbrochen (z. B. durch einen Neustart). Bitte erneut starten.');
      }
      if (response.status >= 500) {
        // proxy hiccup (502/503/524 …) — try again, the job keeps running
        // (readBody throws the server's error after too many failures in a row)
        if (++failures >= MAX_POLL_FAILURES) await readBody(response, signal);
        continue;
      }
      job = await readBody<ExportJob>(response, signal);
      failures = 0;
    }
  } catch (error) {
    if (signal?.aborted) {
      // best effort: stop the work on the server too
      void apiFetch(url, { method: 'DELETE' }).catch(() => {});
      throw new ExportCancelledError();
    }
    throw error;
  }
}

/**
 * Originals of the images used in the book. Previews of synced projects are never exported;
 * images without an original are left out — the preflight reports them as IMAGE_MISSING.
 */
export async function* originalImages(
  project: BookProject,
  signal?: AbortSignal,
): AsyncGenerator<{ id: string; blob: Blob; filename: string }> {
  const used = usedImageIds(project);

  // 1. Local originals from IndexedDB
  const stored = await getProjectImageBlobs(project.id);
  const attached = new Set<string>();
  const previews = new Set(stored.filter((img) => img.preview).map((img) => img.id));
  for (const img of stored) {
    checkCancelled(signal);
    if (!used.has(img.id) || img.preview) continue;
    attached.add(img.id);
    yield { id: img.id, blob: img.blob, filename: img.filename };
  }

  // 2. Remote images (immich, Google Photos, Dropbox, WebDAV …)
  for (const image of project.images) {
    // An image with a preview only shows the preview's object URL — reported as missing instead
    if (!used.has(image.id) || attached.has(image.id) || previews.has(image.id)) continue;
    checkCancelled(signal);
    const url = image.metadata.path;
    if (!url || !/^(https?:|blob:|data:)/.test(url)) continue;
    let blob: Blob | null = null;
    try {
      const res = isApiUrl(url) ? await apiFetch(url, { signal }) : await fetch(url, { credentials: 'include', signal });
      if (res.ok) blob = await res.blob();
    } catch {
      checkCancelled(signal);
    }
    if (blob) yield { id: image.id, blob, filename: image.metadata.filename };
  }
}

/**
 * Export a project to print-ready PDFs (local-first flow).
 * Creates an upload on the server, sends the used image blobs in packages below the proxy
 * limit, then starts the export job with project JSON, settings and the used templates.
 * Images imported from cloud services (stored as URLs) are downloaded in the browser first.
 */
export async function exportProject(
  project: BookProject,
  settings: Partial<ExportSettings> & { strict?: boolean },
  templates: PageTemplate[],
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
  packageBytes = UPLOAD_PACKAGE_BYTES,
): Promise<ExportResult> {
  checkCancelled(signal);
  const used = usedImageIds(project);
  const total = used.size;
  let done = 0;
  onProgress?.({ phase: 'upload', done, total });

  const upload = await readBody<{ id: string }>(await request('/export-uploads', { method: 'POST' }, signal), signal);
  const base = `/export-uploads/${encodeURIComponent(upload.id)}`;
  let started = false;

  try {
    let batch = new FormData();
    let batchBytes = 0;
    let batchCount = 0;
    const flush = async () => {
      if (batchCount === 0) return;
      await readBody(await request(`${base}/images`, { method: 'POST', body: batch }, signal), signal);
      done += batchCount;
      onProgress?.({ phase: 'upload', done, total });
      batch = new FormData();
      batchBytes = 0;
      batchCount = 0;
    };
    const add = async (id: string, blob: Blob, filename: string) => {
      if (batchCount > 0 && batchBytes + blob.size > packageBytes) await flush();
      batch.append('images', blob, `${id}__${safeName(filename)}`);
      batchBytes += blob.size;
      batchCount++;
    };

    for await (const { id, blob, filename } of originalImages(project, signal)) await add(id, blob, filename);
    await flush();
    // images that could not be read count as handled (the preflight reports them)
    onProgress?.({ phase: 'upload', done: total, total });

    checkCancelled(signal);
    const job = await readBody<ExportJob>(
      await request(
        `${base}/export-jobs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project, settings, templates: usedTemplates(project, templates) }),
        },
        signal,
      ),
      signal,
    );
    started = true;
    return await waitForExportJob(job, onProgress, signal);
  } finally {
    // an upload that never became a job is removed right away
    if (!started) void apiFetch(base, { method: 'DELETE' }).catch(() => {});
  }
}

/**
 * Export a synced project on the server from its uploaded originals (stage 5) — the device
 * needs no originals. The caller makes sure the server has the current state first.
 */
export async function exportProjectOnServer(
  project: BookProject,
  settings: Partial<ExportSettings> & { strict?: boolean },
  templates: PageTemplate[],
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  checkCancelled(signal);
  onProgress?.({ phase: 'render' });
  const job = await readBody<ExportJob>(
    await request(
      `/projects/${encodeURIComponent(project.id)}/export-jobs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...settings, templates: usedTemplates(project, templates) }),
      },
      signal,
    ),
    signal,
  );
  return waitForExportJob(job, onProgress, signal);
}

/** Absolute download URL for a path returned by the API (object URLs stay as they are) */
export function getDownloadUrl(path: string): string {
  if (path.startsWith('blob:')) return path;
  return `${API_BASE}${path}`;
}

/** Server capabilities for the export UI (mirrors ExportCapabilities in pdf-exporter) */
export interface ExportCapabilities {
  ghostscript: string | null;
  cmyk: boolean;
  pdfx4: boolean;
  fogra39: boolean;
}

/** Ask the export server what it can produce; null if it is unreachable */
export async function fetchExportCapabilities(): Promise<ExportCapabilities | null> {
  try {
    const res = await apiFetch('/export/presets');
    if (!res.ok) return null;
    const body = (await res.json()) as { capabilities?: ExportCapabilities };
    return body.capabilities ?? null;
  } catch {
    return null;
  }
}
