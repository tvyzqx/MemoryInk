/**
 * Sync API client — stage 2: content-addressed image blobs (`/sync/blobs/*`).
 * Used by the sync worker from stage 3 on.
 */
import { apiFetch, AuthRequiredError } from './client.js';

/** Max. hashes per `missing` request (server limit) */
export const MISSING_BATCH = 1000;

/** The server refused the blob for good (413/415/422) — retrying does not help */
export class BlobRejectedError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BlobRejectedError';
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string };
    return body.message ?? body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** Which of these hashes are not on the server yet (for the logged-in user)? */
export async function findMissingBlobs(hashes: string[]): Promise<string[]> {
  const unique = [...new Set(hashes)];
  const missing: string[] = [];
  for (let i = 0; i < unique.length; i += MISSING_BATCH) {
    const res = await apiFetch('/sync/blobs/missing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256: unique.slice(i, i + MISSING_BATCH) }),
    });
    if (res.status === 401) throw new AuthRequiredError();
    if (!res.ok) throw new Error(`Abgleich der Bilder fehlgeschlagen: ${await errorMessage(res)}`);
    missing.push(...((await res.json()) as { missing: string[] }).missing);
  }
  return missing;
}

export interface UploadedBlob {
  sha256: string;
  size: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  /** false if the server already had the blob for this user */
  created: boolean;
}

/** Upload an original. The server verifies the hash. */
export async function uploadBlob(sha256: string, blob: Blob, mimeType = blob.type): Promise<UploadedBlob> {
  const res = await apiFetch(`/sync/blobs/${sha256}`, {
    method: 'PUT',
    headers: { 'Content-Type': mimeType || 'application/octet-stream' },
    body: blob,
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.status === 413 || res.status === 415 || res.status === 422 || res.status === 400) {
    throw new BlobRejectedError(res.status, await errorMessage(res));
  }
  if (!res.ok) throw new Error(`Upload fehlgeschlagen: ${await errorMessage(res)}`);
  const body = (await res.json()) as Omit<UploadedBlob, 'created'>;
  return { ...body, created: res.status === 201 };
}

/** Download an original (null if the user has no such blob) */
export async function downloadBlob(sha256: string): Promise<Blob | null> {
  const res = await apiFetch(`/sync/blobs/${sha256}`);
  if (res.status === 404) return null;
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Download fehlgeschlagen: ${await errorMessage(res)}`);
  return res.blob();
}
