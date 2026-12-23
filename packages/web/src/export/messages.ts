/** Messages between the export step and the export worker */

import type { BookProject, ExportReport, ExportSettings, PageTemplate } from '@memoryink/core';
import type { ExportStepProgress } from '@memoryink/pdf-exporter/browser';

export interface LocalExportRequest {
  project: BookProject;
  settings: Partial<ExportSettings>;
  templates: PageTemplate[];
  /** Image id → original */
  originals: Map<string, Blob>;
}

export type LocalExportMessage =
  | { type: 'step'; step: ExportStepProgress }
  /** Ghostscript is loaded (CMYK and PDF/X, a download only the first time) */
  | { type: 'load' }
  /** Images cropped and scaled so far */
  | { type: 'images'; done: number }
  | {
      type: 'done';
      pageCount: number;
      report: ExportReport;
      /** File name per part, see `blobs` */
      files: { cover?: string; content?: string; proof?: string; report: string };
      blobs: Map<string, Blob>;
    }
  | { type: 'error'; message: string };
