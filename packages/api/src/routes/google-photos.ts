import { FastifyInstance } from 'fastify';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_REDIRECT_URI =
  process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3001/api/google-photos/callback';

const SCOPES = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const PICKER_API = 'https://photospicker.googleapis.com/v1';

// In-memory token storage (per-process, single user for now)
let accessToken: string | null = null;
let refreshToken: string | null = null;
let tokenExpiry: number = 0;

function isConfigured(): boolean {
  return !!GOOGLE_CLIENT_ID && !!GOOGLE_CLIENT_SECRET;
}

async function ensureAccessToken(): Promise<string> {
  if (accessToken && Date.now() < tokenExpiry) return accessToken;
  if (!refreshToken) throw { statusCode: 401, message: 'Not authenticated' };

  // Refresh the token
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!response.ok) {
    accessToken = null;
    refreshToken = null;
    throw { statusCode: 401, message: 'Token refresh failed' };
  }

  const data = await response.json();
  accessToken = data.access_token;
  tokenExpiry = Date.now() + (data.expires_in - 60) * 1000;
  return accessToken!;
}

export async function googlePhotosRoutes(fastify: FastifyInstance) {
  // Check if Google Photos is configured
  fastify.get('/api/google-photos/configured', async () => {
    return { configured: isConfigured() };
  });

  // Get OAuth2 authorization URL
  fastify.get('/api/google-photos/auth-url', async (_request, reply) => {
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
    });

    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  });

  // OAuth2 callback — exchange code for tokens
  fastify.get<{ Querystring: { code?: string; error?: string } }>(
    '/api/google-photos/callback',
    async (request, reply) => {
      if (request.query.error) {
        return reply.type('text/html').send(
          `<html><body><script>window.opener?.postMessage({type:'google-photos-error'},'*');window.close();</script>Fehler: ${request.query.error}</body></html>`
        );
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
        return reply.type('text/html').send(
          `<html><body><script>window.opener?.postMessage({type:'google-photos-error'},'*');window.close();</script>Token-Austausch fehlgeschlagen.</body></html>`
        );
      }

      const data = await response.json();
      accessToken = data.access_token;
      refreshToken = data.refresh_token ?? refreshToken;
      tokenExpiry = Date.now() + (data.expires_in - 60) * 1000;

      // Close the popup and notify the opener
      return reply.type('text/html').send(
        `<html><body><script>window.opener?.postMessage({type:'google-photos-connected'},'*');window.close();</script>Verbunden! Dieses Fenster schließt sich automatisch.</body></html>`
      );
    }
  );

  // Check auth status
  fastify.get('/api/google-photos/status', async () => {
    return {
      authenticated: !!accessToken || !!refreshToken,
      configured: isConfigured(),
    };
  });

  // Disconnect
  fastify.post('/api/google-photos/disconnect', async () => {
    accessToken = null;
    refreshToken = null;
    tokenExpiry = 0;
    return { ok: true };
  });

  // Create a Picker session
  fastify.post('/api/google-photos/sessions', async (_request, reply) => {
    try {
      const token = await ensureAccessToken();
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
    } catch (err: any) {
      return reply.status(err.statusCode || 502).send({ error: err.message });
    }
  });

  // Poll session status
  fastify.get<{ Params: { id: string } }>(
    '/api/google-photos/sessions/:id',
    async (request, reply) => {
      try {
        const token = await ensureAccessToken();
        const response = await fetch(`${PICKER_API}/sessions/${request.params.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: await response.text() });
        }

        return response.json();
      } catch (err: any) {
        return reply.status(err.statusCode || 502).send({ error: err.message });
      }
    }
  );

  // List media items from a session
  fastify.get<{ Params: { id: string }; Querystring: { pageToken?: string } }>(
    '/api/google-photos/sessions/:id/media-items',
    async (request, reply) => {
      try {
        const token = await ensureAccessToken();
        const params = new URLSearchParams({ sessionId: request.params.id });
        if (request.query.pageToken) params.set('pageToken', request.query.pageToken);

        const response = await fetch(`${PICKER_API}/mediaItems?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: await response.text() });
        }

        return response.json();
      } catch (err: any) {
        return reply.status(err.statusCode || 502).send({ error: err.message });
      }
    }
  );

  // Proxy image from baseUrl (requires auth)
  fastify.get<{ Querystring: { url: string; w?: string; h?: string } }>(
    '/api/google-photos/proxy-image',
    async (request, reply) => {
      const { url, w, h } = request.query;
      if (!url) return reply.status(400).send({ error: 'Missing url parameter' });

      try {
        const token = await ensureAccessToken();
        // Append size parameters to baseUrl
        let imageUrl = url;
        if (w || h) {
          imageUrl += `=w${w || '800'}-h${h || '800'}`;
        }

        const response = await fetch(imageUrl, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!response.ok) {
          return reply.status(response.status).send({ error: 'Failed to fetch image' });
        }

        const contentType = response.headers.get('content-type') || 'image/jpeg';
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'public, max-age=1800');
        return reply.send(Buffer.from(await response.arrayBuffer()));
      } catch (err: any) {
        return reply.status(502).send({ error: err.message });
      }
    }
  );
}
