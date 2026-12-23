/**
 * Export on this device (no upload): collects the originals and runs the export in a worker.
 */

import type { BookProject, ExportSettings, PageTemplate } from '@memoryink/core';
import { ExportCancelledError, ExportError, originalImages, usedImageIds, usedTemplates, type ExportProgress, type ExportResult } from '../api/export.js';
import type { LocalExportMessage, LocalExportRequest } from './messages.js';

/** Where the PDF is made — a property of the device, not of the project */
export type ExportPlace = 'server' | 'device';

const PLACE_KEY = 'memoryink:export-place';

/** Worker and canvas in the worker: Chrome/Edge, Firefox ≥ 114, Safari ≥ 16.4 */
export function localExportSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';
}

/** The place the user chose on this device; null = not chosen yet */
export function readExportPlace(): ExportPlace | null {
  try {
    const stored = localStorage.getItem(PLACE_KEY);
    return stored === 'device' || stored === 'server' ? stored : null;
  } catch {
    return null;
  }
}

/**
 * Where an export runs: as chosen, otherwise on this device if the browser can do it — that
 * needs neither a login nor an upload.
 */
export function exportPlaceFor(chosen: ExportPlace | null): ExportPlace {
  return localExportSupported() ? (chosen ?? 'device') : 'server';
}

export function storeExportPlace(place: ExportPlace): void {
  try {
    localStorage.setItem(PLACE_KEY, place);
  } catch {
    /* private mode — the choice lasts until the step is left */
  }
}

/** The download links are object URLs — free them with revokeLocalResult() */
export async function exportProjectLocally(
  project: BookProject,
  settings: Partial<ExportSettings>,
  templates: PageTemplate[],
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<ExportResult> {
  const total = usedImageIds(project).size;
  onProgress?.({ phase: 'images', done: 0, total });
  const originals = new Map<string, Blob>();
  for await (const { id, blob } of originalImages(project, signal)) originals.set(id, blob);
  if (signal?.aborted) throw new ExportCancelledError();

  const request: LocalExportRequest = { project, settings, templates: usedTemplates(project, templates), originals };
  // a phone that locks its screen stops the worker: keep it on while the export runs
  const wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
  const done = await runWorker(request, total, onProgress, signal).finally(() => void wakeLock?.release().catch(() => undefined));
  const url = (name: string | undefined) => (name ? URL.createObjectURL(done.blobs.get(name)!) : null);
  return {
    success: true,
    pageCount: done.pageCount,
    report: done.report,
    downloadUrls: {
      cover: url(done.files.cover),
      content: url(done.files.content),
      proof: url(done.files.proof),
      report: url(done.files.report),
    },
    fileNames: done.files,
  };
}

/** Free the files of an export made on this device */
export function revokeLocalResult(result: ExportResult | null): void {
  if (!result?.fileNames) return;
  for (const url of Object.values(result.downloadUrls)) if (url) URL.revokeObjectURL(url);
}

type DoneMessage = Extract<LocalExportMessage, { type: 'done' }>;

function runWorker(
  request: LocalExportRequest,
  total: number,
  onProgress?: (p: ExportProgress) => void,
  signal?: AbortSignal,
): Promise<DoneMessage> {
  return new Promise<DoneMessage>((resolve, reject) => {
    const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
    // terminate() stops at once and frees the memory, also after a finished export
    const end = (settle: () => void) => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const onAbort = () => end(() => reject(new ExportCancelledError()));
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = ({ data }: MessageEvent<LocalExportMessage>) => {
      switch (data.type) {
        case 'images':
          onProgress?.({ phase: 'images', done: data.done, total });
          break;
        case 'load':
          onProgress?.({ phase: 'load' });
          break;
        case 'step':
          // the layout step prepares the images, their count says more
          onProgress?.(data.step.step === 'layout' ? { phase: 'images', done: 0, total } : { phase: 'render', step: data.step });
          break;
        case 'done':
          end(() => resolve(data));
          break;
        case 'error':
          end(() => reject(new ExportError(data.message)));
          break;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      end(() =>
        reject(
          new ExportError(
            'Der Export auf diesem Gerät ist abgebrochen (zu wenig Speicher oder veraltete Seite). Bitte neu laden oder auf dem Server exportieren.',
          ),
        ),
      );
    };
    worker.postMessage(request);
  });
}
