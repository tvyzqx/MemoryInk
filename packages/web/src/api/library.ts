/**
 * Template library of the account (`/sync/library`): own page templates and book templates.
 */
import { sanitizeLibrary, type TemplateLibrary } from '@memoryink/core';
import { apiFetch, AuthRequiredError } from './client.js';

export interface RemoteLibrary {
  revision: number;
  library: TemplateLibrary;
  /** Server time of the answer (compare with resetAt, never the device clock) */
  serverTime: string | null;
  /** Last „Cloud-Daten löschen“ of the account */
  resetAt: string | null;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string };
    return body.message ?? body.error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

function fromBody(body: Record<string, unknown>): RemoteLibrary {
  return {
    revision: typeof body.revision === 'number' ? body.revision : 0,
    library: sanitizeLibrary(body.library).library,
    serverTime: typeof body.serverTime === 'string' ? body.serverTime : null,
    resetAt: typeof body.resetAt === 'string' ? body.resetAt : null,
  };
}

export type GetLibraryResult = { kind: 'ok'; remote: RemoteLibrary } | { kind: 'unchanged' };

/** Current library; `unchanged` if the server still has `knownRevision` */
export async function getLibrary(knownRevision?: number): Promise<GetLibraryResult> {
  const res = await apiFetch('/sync/library', {
    headers: knownRevision !== undefined ? { 'If-None-Match': `"${knownRevision}"` } : {},
    cache: 'no-store',
  });
  if (res.status === 304) return { kind: 'unchanged' };
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Vorlagen konnten nicht geladen werden: ${await errorMessage(res)}`);
  return { kind: 'ok', remote: fromBody((await res.json()) as Record<string, unknown>) };
}

export type PutLibraryResult = { kind: 'ok'; revision: number; serverTime: string | null } | { kind: 'conflict'; remote: RemoteLibrary };

/** Write the library as the successor of `baseRevision` (0: first library of the account) */
export async function putLibrary(library: TemplateLibrary, baseRevision: number, deviceId?: string): Promise<PutLibraryResult> {
  const res = await apiFetch('/sync/library', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'If-Match': `"${baseRevision}"` },
    body: JSON.stringify({ library, baseRevision, ...(deviceId ? { deviceId } : {}) }),
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.status === 409) return { kind: 'conflict', remote: fromBody((await res.json()) as Record<string, unknown>) };
  if (!res.ok) throw new Error(`Vorlagen konnten nicht gesichert werden: ${await errorMessage(res)}`);
  const body = (await res.json()) as { revision: number; serverTime?: string };
  return { kind: 'ok', revision: body.revision, serverTime: body.serverTime ?? null };
}
