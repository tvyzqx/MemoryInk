import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FastifyInstance } from 'fastify';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-gphotos-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');
process.env.GOOGLE_CLIENT_ID = 'client-id';
process.env.GOOGLE_CLIENT_SECRET = 'client-secret';

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const users = await import('./services/user-service.js');
const { isGooglePhotoUrl, _resetGoogleTokens } = await import('./routes/google-photos.js');
const { closeDb } = await import('./db/schema.js');

let app: FastifyInstance;
let tokenA: string;
let tokenB: string;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** fetch stub: token endpoint answers with an access token, everything else records the call */
const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('https://oauth2.googleapis.com/token')) {
    return new Response(JSON.stringify({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ id: 'picker-session' }), { status: 200, headers: { 'content-type': 'application/json' } });
});

beforeAll(async () => {
  vi.stubGlobal('fetch', fetchMock);
  tokenA = users.createUser('gina').token;
  tokenB = users.createUser('gustav').token;
  app = await buildApp({ auth: parseAuthConfig({ MEMORYINK_AUTH: 'token' }), sessionSecret: 'x'.repeat(40) });
  await app.ready();
});

afterEach(() => fetchMock.mockClear());

afterAll(async () => {
  vi.unstubAllGlobals();
  _resetGoogleTokens();
  await app.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function connect(token: string): Promise<void> {
  const res = await app.inject({ method: 'GET', url: '/api/google-photos/auth-url', headers: bearer(token) });
  expect(res.statusCode).toBe(200);
  const state = new URL(res.json().url).searchParams.get('state');
  expect(state).toBeTruthy();
  const cb = await app.inject({ method: 'GET', url: `/api/google-photos/callback?code=abc&state=${state}` });
  expect(cb.statusCode).toBe(200);
  expect(cb.body).toContain('google-photos-connected');
}

const status = async (token: string) =>
  (await app.inject({ method: 'GET', url: '/api/google-photos/status', headers: bearer(token) })).json().authenticated;

describe('Google Photos tokens per user', () => {
  it('connects only the user who requested the auth URL', async () => {
    await connect(tokenA);
    expect(await status(tokenA)).toBe(true);
    expect(await status(tokenB)).toBe(false);

    const asB = await app.inject({ method: 'POST', url: '/api/google-photos/sessions', headers: bearer(tokenB) });
    expect(asB.statusCode).toBe(401);
    const asA = await app.inject({ method: 'POST', url: '/api/google-photos/sessions', headers: bearer(tokenA) });
    expect(asA.statusCode).toBe(200);
    const pickerCall = fetchMock.mock.calls.find(([u]) => String(u).includes('photospicker'));
    expect((pickerCall![1]!.headers as Record<string, string>).Authorization).toBe('Bearer google-access');
  });

  it('rejects unknown, reused and missing states', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/google-photos/auth-url', headers: bearer(tokenB) });
    const state = new URL(res.json().url).searchParams.get('state')!;
    expect((await app.inject({ method: 'GET', url: '/api/google-photos/callback?code=abc&state=forged' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/google-photos/callback?code=abc' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/google-photos/callback?code=abc&state=${state}` })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/google-photos/callback?code=abc&state=${state}` })).statusCode).toBe(400);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('oauth2')).length).toBe(1);
  });

  it('disconnect affects only the calling user', async () => {
    await connect(tokenB);
    const res = await app.inject({ method: 'POST', url: '/api/google-photos/disconnect', headers: bearer(tokenB) });
    expect(res.statusCode).toBe(200);
    expect(await status(tokenB)).toBe(false);
    expect(await status(tokenA)).toBe(true);
  });

  it('escapes the error parameter in the callback page', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/google-photos/callback?error=%3Cscript%3Ealert(1)%3C%2Fscript%3E' });
    expect(res.body).not.toContain('<script>alert(1)');
    expect(res.body).toContain('&lt;script&gt;');
  });
});

describe('proxy-image', () => {
  it('only fetches Google photo hosts', async () => {
    expect(isGooglePhotoUrl('https://lh3.googleusercontent.com/abc')).toBe(true);
    expect(isGooglePhotoUrl('http://lh3.googleusercontent.com/abc')).toBe(false);
    expect(isGooglePhotoUrl('https://evil.example/googleusercontent.com')).toBe(false);
    expect(isGooglePhotoUrl('https://googleusercontent.com.evil.example/')).toBe(false);
    expect(isGooglePhotoUrl('not a url')).toBe(false);

    const res = await app.inject({
      method: 'GET',
      url: `/api/google-photos/proxy-image?url=${encodeURIComponent('https://attacker.example/x')}`,
      headers: bearer(tokenA),
    });
    expect(res.statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks Google for the original file with download=1, otherwise for a scaled version', async () => {
    await connect(tokenA);
    fetchMock.mockClear();
    const base = 'https://lh3.googleusercontent.com/photo';
    for (const [query, expected] of [
      ['&download=1', `${base}=d`],
      ['&w=200&h=300', `${base}=w200-h300`],
    ] as const) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/google-photos/proxy-image?url=${encodeURIComponent(base)}${query}`,
        headers: bearer(tokenA),
      });
      expect(res.statusCode).toBe(200);
      expect(String(fetchMock.mock.calls.at(-1)![0])).toBe(expected);
    }
  });
});
