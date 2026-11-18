import type { FastifyInstance } from 'fastify';
import * as crypto from 'node:crypto';
import { currentUser } from '../plugins/auth.js';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI =
  process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001/api/google-photos/callback';

const SCOPES = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const PICKER_API = 'https://photospicker.googleapis.com/v1';

// ============================================
// Tokens per user (in memory, like before — lost on restart)
// ============================================

interface GoogleTokens {
  accessToken: string | null;
  refreshToken: string | null;
  expiresAt: number;
}

const tokensByUser = new Map<string, GoogleTokens>();

/** OAuth `state` → user who requested the auth URL (single use, 10 minutes) */
const pendingStates = new Map<string, { userId: string; expiresAt: number }>();
const STATE_TTL_MS = 10 * 60 * 1000;

function createState(userId: string): string {
  const now = Date.now();
  for (const [key, entry] of pendingStates) if (entry.expiresAt < now) pendingStates.delete(key);
  const state = crypto.randomBytes(24).toString('base64url');
  pendingStates.set(state, { userId, expiresAt: now + STATE_TTL_MS });
  return state;
}

/** Resolve and consume a state; null if unknown or expired */
function consumeState(state: string | undefined): string | null {
  if (!state) return null;
  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  return entry && entry.expiresAt >= Date.now() ? entry.userId : null;
}

/** For tests */
export function _resetGoogleTokens(): void {
  tokensByUser.clear();
  pendingStates.clear();
}

function isConfigured(): boolean {
  return !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET;
}

class GoogleAuthError extends Error {
  readonly statusCode = 401;
}

async function ensureAccessToken(userId: string): Promise<string> {
  const tokens = tokensByUser.get(userId);
  if (tokens?.accessToken && Date.now() < tokens.expiresAt) return tokens.accessToken;
  if (!tokens?.refreshToken) throw new GoogleAuthError('Not authenticated');

  // Refresh the token
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: tokens.refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!response.ok) {
    tokensByUser.delete(userId);
    throw new GoogleAuthError('Token refresh failed');
  }

  const data = (await response.json()) as { access_token: string; expires_in: number };
  tokens.accessToken = data.access_token;
  tokens.expiresAt = Date.now() + (data.expires_in - 60) * 1000;
  return data.access_token;
}

/** Only Google's photo hosts may be fetched with the user's token (no open proxy) */
export function isGooglePhotoUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && (url.hostname === 'googleusercontent.com' || url.hostname.endsWith('.googleusercontent.com'));
  } catch {
    return false;
  }
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

function popupResult(type: 'google-photos-connected' | 'google-photos-error', message: string): string {
  return `<html><body><script>window.opener?.postMessage({type:'${type}'},'*');window.close();</script>${escapeHtml(message)}</body></html>`;
}

export async function googlePhotosRoutes(fastify: FastifyInstance) {
  // Check if Google Photos is configured
  fastify.get('/api/google-photos/configured', async () => {
    return { configured: isConfigured() };
  });

  // Get OAuth2 authorization URL
  fastify.get('/api/google-photos/auth-url', async (request, reply) => {
    if (!isConfigured()) {
      return reply.status(503).send({ error: 'Google Photos not configured' });
    }

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: GOOGLE_REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      state: createState(currentUser(request).id),
    });

    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  });

  // OAuth2 callback — exchange code for tokens. Public route (see plugins/auth.ts): the user is
  // identified by the `state` issued with the auth URL, not by a cookie.
  fastify.get<{ Querystring: { code?: string; error?: string; state?: string } }>(
    '/api/google-photos/callback',
    async (request, reply) => {
      const userId = consumeState(request.query.state);
      if (request.query.error) {
        return reply.type('text/html').send(popupResult('google-photos-error', `Fehler: ${request.query.error}`));
      }
      if (!userId) {
        return reply
          .status(400)
          .type('text/html')
          .send(popupResult('google-photos-error', 'Anmeldung abgelaufen oder ungültig. Bitte erneut verbinden.'));
      }

      const code = request.query.code;
      if (!code) {
        return reply.status(400).send({ error: 'Missing code' });
      }

      const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          code,
          redirect_uri: GOOGLE_REDIRECT_URI,
          grant_type: 'authorization_code',
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        fastify.log.error(`Token exchange failed: ${text}`);
        return reply.type('text/html').send(popupResult('google-photos-error', 'Token-Austausch fehlgeschlagen.'));
      }

      const data = (await response.json()) as { access_token: string; refresh_token?: string; expires_in: number };
      tokensByUser.set(userId, {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? tokensByUser.get(userId)?.refreshToken ?? null,
        expiresAt: Date.now() + (data.expires_in - 60) * 1000,
      });

      // Close the popup and notify the opener
      return reply
        .type('text/html')
        .send(popupResult('google-photos-connected', 'Verbunden! Dieses Fenster schließt sich automatisch.'));
    }
  );

  // Check auth status
  fastify.get('/api/google-photos/status', async (request) => {
    const tokens = tokensByUser.get(currentUser(request).id);
    return {
      authenticated: !!tokens?.accessToken || !!tokens?.refreshToken,
      configured: isConfigured(),
    };
  });

  // Disconnect
  fastify.post('/api/google-photos/disconnect', async (request) => {
    tokensByUser.delete(currentUser(request).id);
    return { ok: true };
  });

  // Create a Picker session
  fastify.post('/api/google-photos/sessions', async (request, reply) => {
    try {
      const token = await ensureAccessToken(currentUser(request).id);
      const response = await fetch(`${PICKER_API}/sessions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });

      if (!response.ok) {
        const text = await response.text();
        return reply.status(response.status).send({ error: text });
      }

      return response.json();
    } catch (err) {
      return reply.status(err instanceof GoogleAuthError ? 401 : 502).send({ error: (err as Error).message });
    }
  });

  // Poll session status
  fastify.get<{ Params: { id: string } }>(
    '/api/google-photos/sessions/:id',
    async (request, reply) => {
      try {
        const token = await ensureAccessToken(currentUser(request).id);
        const response = await fetch(`${PICKER_API}/sessions/${request.params.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: await response.text() });
        }

        return response.json();
      } catch (err) {
        return reply.status(err instanceof GoogleAuthError ? 401 : 502).send({ error: (err as Error).message });
      }
    }
  );

  // List media items from a session
  fastify.get<{ Params: { id: string }; Querystring: { pageToken?: string } }>(
    '/api/google-photos/sessions/:id/media-items',
    async (request, reply) => {
      try {
        const token = await ensureAccessToken(currentUser(request).id);
        const params = new URLSearchParams({ sessionId: request.params.id });
        if (request.query.pageToken) params.set('pageToken', request.query.pageToken);

        const response = await fetch(`${PICKER_API}/mediaItems?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: await response.text() });
        }

        return response.json();
      } catch (err) {
        return reply.status(err instanceof GoogleAuthError ? 401 : 502).send({ error: (err as Error).message });
      }
    }
  );

  // Proxy image from baseUrl (requires auth)
  fastify.get<{ Querystring: { url: string; w?: string; h?: string; download?: string } }>(
    '/api/google-photos/proxy-image',
    async (request, reply) => {
      const { url, w, h, download } = request.query;
      if (!url) return reply.status(400).send({ error: 'Missing url parameter' });
      if (!isGooglePhotoUrl(url)) return reply.status(400).send({ error: 'Only Google Photos URLs are allowed' });
      const size = (v: string | undefined) => (v && /^\d{1,5}$/.test(v) ? v : '800');

      try {
        const token = await ensureAccessToken(currentUser(request).id);
        // Append size parameters to baseUrl
        // `=d` = original file with metadata (EXIF); otherwise a scaled version
        let imageUrl = url;
        if (download === '1') {
          imageUrl += '=d';
        } else if (w || h) {
          imageUrl += `=w${size(w)}-h${size(h)}`;
        }

        const response = await fetch(imageUrl, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: 'Failed to fetch image' });
        }

        const contentType = response.headers.get('content-type') || 'image/jpeg';
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'private, max-age=1800');
        return reply.send(Buffer.from(await response.arrayBuffer()));
      } catch (err) {
        return reply.status(err instanceof GoogleAuthError ? 401 : 502).send({ error: (err as Error).message });
      }
    }
  );
}
