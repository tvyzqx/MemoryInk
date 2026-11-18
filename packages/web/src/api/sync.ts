/**
 * Sync API client — image blobs (`/sync/blobs/*`, stage 2) and project documents (`/sync/projects`, stage 3).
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

/** The cloud storage of the account is full (507, stage 6) — the upload stays in the outbox */
export class QuotaExceededError extends Error {
  constructor(
    message: string,
    public readonly usedBytes?: number,
    public readonly quotaBytes?: number | null,
  ) {
    super(message);
    this.name = 'QuotaExceededError';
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
  if (res.status === 507) {
    const body = (await res.json().catch(() => ({}))) as { usedBytes?: number; quotaBytes?: number | null };
    throw new QuotaExceededError('Der Cloud-Speicher ist voll.', body.usedBytes, body.quotaBytes);
  }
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

/** Preview width the editor loads on devices without the original (stage 5) */
export const PREVIEW_WIDTH = 1024;

/** Download a reduced preview (WebP); null if the user has no such blob or the server cannot render it */
export async function downloadPreview(sha256: string, width = PREVIEW_WIDTH): Promise<Blob | null> {
  const res = await apiFetch(`/sync/blobs/${sha256}/preview?w=${width}`);
  if (res.status === 404 || res.status === 415 || res.status === 422) return null;
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Vorschau konnte nicht geladen werden: ${await errorMessage(res)}`);
  return res.blob();
}

// ============================================
// Project documents (stage 3)
// ============================================

export interface RemoteProjectInfo {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  deleted: boolean;
}

/** A unit another device's merge overwrote (stored on the server for the other devices) */
export interface RemoteConflict {
  id: number;
  revision: number;
  deviceId: string | null;
  at: string;
  /** MergeConflict of @memoryink/core */
  conflict: unknown;
}

export interface RemoteDocument {
  id: string;
  revision: number;
  /** BookProject as JSON (dates as ISO strings) */
  document: Record<string, unknown>;
  updatedAt: string;
  /** Overwritten units newer than `conflictsAfter` (servers before this feature: missing) */
  conflicts?: RemoteConflict[];
}

/** The server refused the document for good (400/413) */
export class DocumentRejectedError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DocumentRejectedError';
  }
}

/** Own synced projects changed since `since` (server time of the previous call), incl. tombstones */
export interface RemoteProjectList {
  projects: RemoteProjectInfo[];
  serverTime: string;
  /** Last „Cloud-Daten löschen“ of the account (stage 6); copies synced before are detached */
  resetAt?: string | null;
}

export async function listRemoteProjects(since?: string): Promise<RemoteProjectList> {
  const res = await apiFetch(`/sync/projects${since ? `?since=${encodeURIComponent(since)}` : ''}`);
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Cloud-Projekte konnten nicht geladen werden: ${await errorMessage(res)}`);
  return res.json();
}

export type GetRemoteResult =
  | { kind: 'ok'; doc: RemoteDocument }
  | { kind: 'unchanged' }
  | { kind: 'deleted'; revision: number }
  | { kind: 'not_found'; resetAt?: string | null };

/** Current document; `unchanged` if the server still has `knownRevision` */
export async function getRemoteProject(id: string, knownRevision?: number, conflictsAfter?: number): Promise<GetRemoteResult> {
  const query = conflictsAfter ? `?conflictsAfter=${conflictsAfter}` : '';
  const res = await apiFetch(`/sync/projects/${encodeURIComponent(id)}${query}`, {
    headers: knownRevision ? { 'If-None-Match': `"${knownRevision}"` } : {},
    cache: 'no-store',
  });
  if (res.status === 304) return { kind: 'unchanged' };
  if (res.status === 404) {
    const body = (await res.json().catch(() => ({}))) as { resetAt?: string | null };
    return { kind: 'not_found', resetAt: body.resetAt ?? null };
  }
  if (res.status === 410) return { kind: 'deleted', revision: ((await res.json()) as { revision: number }).revision };
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Projekt konnte nicht geladen werden: ${await errorMessage(res)}`);
  return { kind: 'ok', doc: (await res.json()) as RemoteDocument };
}

export type PutRemoteResult =
  | { kind: 'ok'; revision: number; created: boolean }
  | {
      kind: 'conflict';
      revision: number;
      deleted: boolean;
      document: Record<string, unknown> | null;
      /** Last „Cloud-Daten löschen“ of the account (stage 6) */
      resetAt?: string | null;
      /** Overwritten units of the project (all kept ones) */
      conflicts?: RemoteConflict[];
    }
  | { kind: 'missing_blobs'; missing: string[] }
  | { kind: 'id_taken' };

/**
 * Write the document as the successor of `baseRevision` (0: new project). `overwritten`: units the
 * merge on this device overwrote, so that the other devices can show them.
 */
export async function putRemoteProject(
  id: string,
  document: unknown,
  baseRevision: number,
  deviceId?: string,
  overwritten?: unknown[],
): Promise<PutRemoteResult> {
  const res = await apiFetch(`/sync/projects/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': `"${baseRevision}"` },
    body: JSON.stringify({
      document,
      baseRevision,
      ...(deviceId ? { deviceId } : {}),
      ...(overwritten?.length ? { overwritten } : {}),
    }),
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.ok) {
    const body = (await res.json()) as { revision: number };
    return { kind: 'ok', revision: body.revision, created: res.status === 201 };
  }
  if (res.status === 409) {
    const body = (await res.json()) as {
      error: string;
      revision?: number;
      deleted?: boolean;
      document?: Record<string, unknown> | null;
      resetAt?: string | null;
      conflicts?: RemoteConflict[];
    };
    if (body.error === 'id_taken') return { kind: 'id_taken' };
    return {
      kind: 'conflict',
      revision: body.revision ?? 0,
      deleted: body.deleted === true,
      document: body.document ?? null,
      resetAt: body.resetAt ?? null,
      conflicts: body.conflicts ?? [],
    };
  }
  if (res.status === 422) {
    const body = (await res.json()) as { missingBlobs?: string[] };
    return { kind: 'missing_blobs', missing: body.missingBlobs ?? [] };
  }
  if (res.status === 400 || res.status === 413) throw new DocumentRejectedError(res.status, await errorMessage(res));
  throw new Error(`Speichern in der Cloud fehlgeschlagen: ${await errorMessage(res)}`);
}

export type DeleteRemoteResult = { kind: 'ok' } | { kind: 'conflict'; revision: number };

/**
 * Delete in the cloud (tombstone). `conflict`: the project changed meanwhile (current revision).
 * Already deleted or unknown counts as done.
 */
export async function deleteRemoteProject(id: string, revision: number): Promise<DeleteRemoteResult> {
  const res = await apiFetch(`/sync/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'If-Match': `"${revision}"` },
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { revision?: number };
    return { kind: 'conflict', revision: body.revision ?? 0 };
  }
  if (!res.ok && res.status !== 404) throw new Error(`Löschen fehlgeschlagen: ${await errorMessage(res)}`);
  return { kind: 'ok' };
}
