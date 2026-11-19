/**
 * Shared API client: base URL, cookies and the CSRF header.
 *
 * The API (MEMORYINK_AUTH=token|proxy) only accepts state-changing requests with
 * the header `X-MemoryInk-Client: web`; cookies are sent cross-origin via
 * `credentials: 'include'` (the API allows the web origin in CORS_ORIGINS).
 */

export const API_BASE: string = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export const CSRF_HEADER = 'X-MemoryInk-Client';
export const CSRF_VALUE = 'web';

/** fetch() against the API with session cookie and CSRF header */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(CSRF_HEADER, CSRF_VALUE);
  return fetch(path.startsWith('http') ? path : `${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });
}

/** Whether a URL points to the MemoryInk API (needs cookie + CSRF header) */
export function isApiUrl(url: string): boolean {
  return url.startsWith(`${API_BASE}/`);
}

// ============================================
// Session / login
// ============================================

export type AuthMode = 'none' | 'token' | 'proxy';

export interface SessionInfo {
  authMode: AuthMode;
  authenticated: boolean;
  user?: { id: string; name: string } | null;
}

export class AuthRequiredError extends Error {
  constructor(public readonly authMode: AuthMode = 'token') {
    super('Anmeldung erforderlich');
    this.name = 'AuthRequiredError';
  }
}

/** Current session; null if the API is unreachable */
export async function getSession(): Promise<SessionInfo | null> {
  try {
    const res = await apiFetch('/session');
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<SessionInfo>;
    return {
      // Servers before stage 1 did not report a mode — they were open
      authMode: body.authMode ?? 'none',
      authenticated: body.authMode ? body.authenticated === true : true,
      user: body.user ?? null,
    };
  } catch {
    return null;
  }
}

/** Log in with an access token (MEMORYINK_AUTH=token) */
export async function loginWithToken(token: string): Promise<SessionInfo> {
  let res: Response;
  try {
    res = await apiFetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token.trim() }),
    });
  } catch {
    throw new Error(`Der Server (${API_BASE}) ist nicht erreichbar.`);
  }
  if (res.status === 401) throw new Error('Das Token ist ungültig oder wurde widerrufen.');
  if (res.status === 429) throw new Error('Zu viele Versuche. Bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Anmeldung fehlgeschlagen (HTTP ${res.status})`);
  return (await res.json()) as SessionInfo;
}

/** Log in with the code of a one-time login link (from another, logged-in device) */
export async function loginWithLink(code: string): Promise<SessionInfo> {
  let res: Response;
  try {
    res = await apiFetch('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link: code }),
    });
  } catch {
    throw new Error(`Der Server (${API_BASE}) ist nicht erreichbar.`);
  }
  if (res.status === 401) throw new Error('Der Anmeldelink ist abgelaufen oder wurde schon benutzt.');
  if (res.status === 429) throw new Error('Zu viele Versuche. Bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Anmeldung fehlgeschlagen (HTTP ${res.status})`);
  return (await res.json()) as SessionInfo;
}

/** One-time login link for another device (valid 15 minutes) */
export async function createLoginLink(): Promise<{ url: string; expiresAt: string }> {
  const res = await apiFetch('/session/link', { method: 'POST' });
  if (res.status === 401) throw new AuthRequiredError();
  if (!res.ok) throw new Error(`Anmeldelink nicht verfügbar (HTTP ${res.status})`);
  const { code, expiresAt } = (await res.json()) as { code: string; expiresAt: string };
  // In the fragment: never sent to a server, not in access logs
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = `login=${code}`;
  return { url: url.toString(), expiresAt };
}

/** Code of a login link in the current URL (#login=…) */
export function loginCodeFromUrl(hash = window.location.hash): string | null {
  const match = /^#login=([A-Za-z0-9_-]{16,128})$/.exec(hash);
  return match ? match[1]! : null;
}

export async function logout(): Promise<void> {
  await apiFetch('/session', { method: 'DELETE' }).catch(() => {});
}
