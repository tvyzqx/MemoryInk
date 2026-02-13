/**
 * Export API client.
 * Sends project + images to the server for PDF generation.
 * Images are sent as blobs from IndexedDB — they only leave
 * the browser when the user explicitly exports.
 */

import type { BookProject, ExportSettings } from '@memoryink/core';
import { getProjectImageBlobs } from '../store/local-db.js';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export interface ExportResult {
  success: boolean;
  coverPath?: string;
  contentPath?: string;
  downloadUrls: {
    cover: string | null;
    content: string | null;
  };
}

/**
 * Export a project to PDF.
 * Uploads the project JSON + all image blobs in a single multipart request.
 * The server generates the PDF and returns download URLs.
 * Temporary files are cleaned up server-side after download.
 */
export async function exportProject(
  project: BookProject,
  settings: Partial<ExportSettings> = {},
): Promise<ExportResult> {
  const formData = new FormData();

  // Attach project JSON
  formData.append(
    'project',
    new Blob([JSON.stringify(project)], { type: 'application/json' }),
    'project.json',
  );

  // Attach export settings
  formData.append(
    'settings',
    new Blob([JSON.stringify(settings)], { type: 'application/json' }),
    'settings.json',
  );

  // Attach all image blobs from IndexedDB
  const imageBlobs = await getProjectImageBlobs(project.id);
  for (const img of imageBlobs) {
    formData.append('images', img.blob, `${img.id}__${img.filename}`);
  }

  const response = await fetch(`${API_BASE}/export`, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Export failed' }));
    throw new Error(error.message || 'Export failed');
  }

  return response.json();
}

/**
 * Download an exported PDF file.
 */
export function getDownloadUrl(path: string): string {
  return `${API_BASE}${path}`;
}
