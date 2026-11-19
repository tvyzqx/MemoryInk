/**
 * Export API client.
 * Sends project + images to the server for PDF generation.
 * Images only leave the browser when the user explicitly exports, and only
 * the images that are actually placed in the book are uploaded.
 */

import { allPages, type BookProject, type ExportReport, type ExportSettings, type Page, type PageTemplate } from '@memoryink/core';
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
}

export type ExportProgress =
  | { phase: 'sync' }
  | { phase: 'collect'; done: number; total: number }
  | { phase: 'upload' }
  | { phase: 'render' };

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

/** IDs of all images placed on the cover or a content page */
export function usedImageIds(project: BookProject): Set<string> {
  const ids = new Set<string>();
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

/**
 * Export a project to print-ready PDFs.
 * Uploads project JSON, settings, used templates and the used image blobs in one
 * multipart request. Images imported from cloud services (stored as URLs) are
 * downloaded in the browser first.
 */
export async function exportProject(
  project: BookProject,
  settings: Partial<ExportSettings> & { strict?: boolean },
  templates: PageTemplate[],
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const formData = new FormData();
  const used = usedImageIds(project);

  formData.append('project', new Blob([JSON.stringify(project)], { type: 'application/json' }), 'project.json');
  formData.append('settings', new Blob([JSON.stringify(settings)], { type: 'application/json' }), 'settings.json');
  formData.append(
    'templates',
    new Blob([JSON.stringify(usedTemplates(project, templates))], { type: 'application/json' }),
    'templates.json',
  );

  // 1. Local originals from IndexedDB (previews of synced projects are never exported)
  const stored = await getProjectImageBlobs(project.id);
  const attached = new Set<string>();
  const previews = new Set(stored.filter((img) => img.preview).map((img) => img.id));
  let done = 0;
  onProgress?.({ phase: 'collect', done, total: used.size });

  for (const img of stored) {
    checkCancelled(signal);
    if (!used.has(img.id) || img.preview) continue;
    formData.append('images', img.blob, `${img.id}__${safeName(img.filename)}`);
    attached.add(img.id);
    onProgress?.({ phase: 'collect', done: ++done, total: used.size });
  }

  // 2. Remote images (immich, Google Photos, Dropbox, WebDAV …)
  for (const image of project.images) {
    // An image with a preview only shows the preview's object URL — reported as missing instead
    if (!used.has(image.id) || attached.has(image.id) || previews.has(image.id)) continue;
    checkCancelled(signal);
    const url = image.metadata.path;
    if (!url || !/^(https?:|blob:|data:)/.test(url)) continue;
    try {
      const res = isApiUrl(url) ? await apiFetch(url, { signal }) : await fetch(url, { credentials: 'include', signal });
      if (res.ok) {
        formData.append('images', await res.blob(), `${image.id}__${safeName(image.metadata.filename)}`);
        attached.add(image.id);
      }
    } catch {
      checkCancelled(signal);
      // Reported by the server preflight as IMAGE_MISSING
    }
    onProgress?.({ phase: 'collect', done: ++done, total: used.size });
  }

  checkCancelled(signal);
  onProgress?.({ phase: 'upload' });
  const request = apiFetch('/export', { method: 'POST', body: formData, signal });
  onProgress?.({ phase: 'render' });
  return readExportResponse(request, signal);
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
  const request = apiFetch(`/projects/${encodeURIComponent(project.id)}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...settings, templates: usedTemplates(project, templates) }),
    signal,
  });
  return readExportResponse(request, signal);
}

async function readExportResponse(request: Promise<Response>, signal?: AbortSignal): Promise<ExportResult> {
  let response: Response;
  try {
    response = await request;
  } catch {
    // closing the connection also stops the export on the server
    checkCancelled(signal);
    throw new ExportError(
      `Der Export-Server (${API_BASE}) ist nicht erreichbar. Läuft die MemoryInk-API?`,
    );
  }

  const body = await response.json().catch(() => ({}));
  checkCancelled(signal);
  if (response.status === 401) {
    throw new AuthRequiredError((body.authMode as AuthMode | undefined) ?? 'token');
  }
  if (!response.ok) {
    throw new ExportError(body.message || `Export fehlgeschlagen (HTTP ${response.status})`, body.report);
  }
  return body as ExportResult;
}

/** Absolute download URL for a path returned by the API */
export function getDownloadUrl(path: string): string {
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
