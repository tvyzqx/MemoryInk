import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';

// The DB module (stored connections) opens DATA_DIR/memoryink.db on import
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-immich-'));
process.env.DATA_DIR = dataDir;

const { immichRoutes, fetchAlbumImageAssets, parseSearchInput, searchImmichAssets } = await import('./routes/immich.js');
const { db, closeDb } = await import('./db/schema.js');
db.prepare("INSERT INTO users (id, name, created_at) VALUES ('u1', 'u1', '2026-11-19T00:00:00.000Z')").run();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const img = (id: string) => ({ id, type: 'IMAGE', originalFileName: `${id}.jpg` });
const vid = (id: string) => ({ id, type: 'VIDEO', originalFileName: `${id}.mp4` });

let handler: (url: string, init?: RequestInit) => Response = () => json({});
const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => handler(String(input), init));

let app: FastifyInstance;
const headers = { 'x-immich-url': 'https://immich.test/', 'x-immich-key': 'key' };

beforeAll(async () => {
  vi.stubGlobal('fetch', fetchMock);
  app = Fastify();
  await app.register(immichRoutes);
  await app.ready();
});

afterEach(() => fetchMock.mockClear());

afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await userApp?.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** App whose requests belong to a user (like after the auth hook) */
let userApp: FastifyInstance | undefined;
async function appForUser(): Promise<FastifyInstance> {
  if (userApp) return userApp;
  userApp = Fastify();
  userApp.decorateRequest('user', null);
  userApp.addHook('onRequest', async (request) => {
    (request as unknown as { user: { id: string } }).user = { id: 'u1' };
  });
  await userApp.register(immichRoutes);
  await userApp.ready();
  return userApp;
}

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_P = '22222222-2222-4222-8222-222222222222';

describe('immich album assets', () => {
  it('uses the album listing when it is complete (images only)', async () => {
    handler = () => json({ id: 'a1', assetCount: 3, assets: [img('1'), vid('2'), img('3')] });
    const assets = await fetchAlbumImageAssets('https://immich.test', 'key', 'a1');
    expect(assets.map((a) => a.id)).toEqual(['1', '3']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the paged metadata search when the album omits its assets', async () => {
    const bodies: unknown[] = [];
    handler = (url, init) => {
      if (url.endsWith('/api/albums/a2')) return json({ id: 'a2', assetCount: 3 });
      if (url.endsWith('/api/search/metadata')) {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        return body.page === 1
          ? json({ assets: { items: [img('1'), img('2')], nextPage: '2' } })
          : json({ assets: { items: [img('2'), img('3')], nextPage: null } });
      }
      return json({}, 404);
    };
    const assets = await fetchAlbumImageAssets('https://immich.test', 'key', 'a2');
    expect(assets.map((a) => a.id)).toEqual(['1', '2', '3']);
    expect(bodies).toEqual([
      expect.objectContaining({ albumIds: ['a2'], type: 'IMAGE', page: 1 }),
      expect.objectContaining({ albumIds: ['a2'], type: 'IMAGE', page: 2 }),
    ]);
    const searchCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/search/metadata'))!;
    expect(searchCall[1]!.method).toBe('POST');
    expect((searchCall[1]!.headers as Record<string, string>)['x-api-key']).toBe('key');
  });

  it('keeps a partial listing if the search is not available', async () => {
    handler = (url) =>
      url.endsWith('/api/albums/a3') ? json({ id: 'a3', assetCount: 5, assets: [img('1')] }) : json({ message: 'nope' }, 404);
    const assets = await fetchAlbumImageAssets('https://immich.test', 'key', 'a3');
    expect(assets.map((a) => a.id)).toEqual(['1']);
  });

  it('serves the assets through the proxy route and rejects odd ids and sizes', async () => {
    handler = () => json({ id: 'a1', assetCount: 1, assets: [img('x1')] });
    const ok = await app.inject({ method: 'GET', url: '/api/immich/albums/a1/assets', headers });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual([img('x1')]);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://immich.test/api/albums/a1');

    const badId = await app.inject({ method: 'GET', url: '/api/immich/albums/..%2Fusers/assets', headers });
    expect(badId.statusCode).toBe(400);
    const badSize = await app.inject({ method: 'GET', url: '/api/immich/assets/x1/thumbnail?size=huge', headers });
    expect(badSize.statusCode).toBe(400);
    const noConfig = await app.inject({ method: 'GET', url: '/api/immich/albums/a1/assets' });
    expect(noConfig.statusCode).toBe(400);
  });

  it('passes the immich status through', async () => {
    handler = () => json({ message: 'Unauthorized' }, 401);
    const res = await app.inject({ method: 'GET', url: '/api/immich/albums/a1/assets', headers });
    expect(res.statusCode).toBe(401);
  });
});

describe('immich search', () => {
  it('validates the search input', () => {
    expect(() => parseSearchInput({})).toThrow(/Suchkriterium/);
    expect(() => parseSearchInput({ albumIds: ['../x'] })).toThrow(/albumIds/);
    expect(() => parseSearchInput({ takenAfter: '2024-13' })).toThrow(/takenAfter/);
    expect(parseSearchInput({ query: ' Strand ', limit: 5000, takenAfter: '2024-06-01T00:00:00+02:00' })).toEqual(
      expect.objectContaining({ query: 'Strand', limit: 1000, takenAfter: '2024-05-31T22:00:00.000Z' }),
    );
  });

  it('uses the metadata search for text, place and time filters (all pages, oldest first)', async () => {
    const bodies: any[] = [];
    handler = (url, init) => {
      expect(url).toBe('https://immich.test/api/search/metadata');
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return body.page === 1
        ? json({ assets: { items: [img('1'), vid('v')], nextPage: '2' } })
        : json({ assets: { items: [img('2')], nextPage: null } });
    };
    const result = await searchImmichAssets('https://immich.test', 'key', {
      description: 'Hochzeit',
      city: 'Berlin',
      takenAfter: '2024-01-01T00:00:00.000Z',
      takenBefore: '2024-12-31T23:59:59.999Z',
      personIds: [UUID_P],
      albumIds: [UUID_A],
    });
    expect(result).toEqual({ assets: [img('1'), img('2')], truncated: false, mode: 'metadata' });
    expect(bodies[0]).toEqual(
      expect.objectContaining({
        type: 'IMAGE',
        order: 'asc',
        description: 'Hochzeit',
        city: 'Berlin',
        takenAfter: '2024-01-01T00:00:00.000Z',
        personIds: [UUID_P],
        albumIds: [UUID_A],
        page: 1,
      }),
    );
  });

  it('uses the smart search for free text and stops at the limit', async () => {
    let calls = 0;
    handler = (url, init) => {
      expect(url).toBe('https://immich.test/api/search/smart');
      calls++;
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual(expect.objectContaining({ query: 'Strand', size: 3 }));
      expect(body.description).toBeUndefined();
      const n = (body.page - 1) * 2;
      return json({ assets: { items: [img(`s${n}`), img(`s${n + 1}`)], nextPage: String(body.page + 1) } });
    };
    const result = await searchImmichAssets('https://immich.test', 'key', { query: 'Strand', limit: 3 });
    expect(result.assets.map((a) => a.id)).toEqual(['s0', 's1', 's2']);
    expect(result.truncated).toBe(true);
    expect(calls).toBe(2);
  });

  it('filters smart results by description and file name', async () => {
    handler = () =>
      json({
        assets: {
          items: [
            { ...img('a'), exifInfo: { description: 'Am Strand mit Oma' } },
            { ...img('b'), exifInfo: { description: 'Berge' } },
          ],
          nextPage: null,
        },
      });
    const result = await searchImmichAssets('https://immich.test', 'key', { query: 'Meer', description: 'oma' });
    expect(result.assets.map((a) => a.id)).toEqual(['a']);
  });

  it('serves the search route and passes missing rights through', async () => {
    handler = () => json({ message: 'Missing required permission: asset.read' }, 403);
    const res = await app.inject({ method: 'POST', url: '/api/immich/search', headers, payload: { query: 'x' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Missing required permission: asset.read');
    const bad = await app.inject({ method: 'POST', url: '/api/immich/search', headers, payload: {} });
    expect(bad.statusCode).toBe(400);
  });
});

describe('immich connection in the account', () => {
  it('checks, stores and uses the key without returning it', async () => {
    const a = await appForUser();
    const seenKeys: string[] = [];
    handler = (url, init) => {
      seenKeys.push((init?.headers as Record<string, string>)['x-api-key']);
      if (url.endsWith('/api/api-keys/me')) return json({ name: 'MemoryInk', permissions: ['asset.read', 'album.read'] });
      if (url.endsWith('/api/albums')) return json([{ id: 'a1', albumName: 'Urlaub' }]);
      return json({}, 404);
    };

    expect((await a.inject({ method: 'GET', url: '/api/immich/connection' })).json()).toEqual({ stored: null });
    expect((await a.inject({ method: 'GET', url: '/api/immich/albums' })).statusCode).toBe(400);

    const saved = await a.inject({
      method: 'PUT',
      url: '/api/immich/connection',
      payload: { url: 'foto.example.de/api/', apiKey: 'secretKey1234' },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual(
      expect.objectContaining({
        url: 'https://foto.example.de',
        keyHint: '…1234',
        keyName: 'MemoryInk',
        missing: ['asset.view', 'asset.download'],
        missingOptional: ['person.read'],
      }),
    );
    expect(saved.body).not.toContain('secretKey');

    const stored = await a.inject({ method: 'GET', url: '/api/immich/connection' });
    expect(stored.json()).toEqual({ stored: { url: 'https://foto.example.de', keyHint: '…1234' } });

    // Without headers the stored connection is used
    const albums = await a.inject({ method: 'GET', url: '/api/immich/albums' });
    expect(albums.json()).toEqual([{ id: 'a1', albumName: 'Urlaub' }]);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toBe('https://foto.example.de/api/albums');
    expect(seenKeys.at(-1)).toBe('secretKey1234');

    // Headers of a browser-held connection win
    await a.inject({ method: 'GET', url: '/api/immich/albums', headers });
    expect(String(fetchMock.mock.calls.at(-1)![0])).toBe('https://immich.test/api/albums');

    const status = await a.inject({ method: 'GET', url: '/api/immich/status' });
    expect(status.json()).toEqual(expect.objectContaining({ source: 'account', keyName: 'MemoryInk' }));

    await a.inject({ method: 'DELETE', url: '/api/immich/connection' });
    expect((await a.inject({ method: 'GET', url: '/api/immich/connection' })).json()).toEqual({ stored: null });
  });

  it('rejects invalid URLs and keys immich refuses', async () => {
    const a = await appForUser();
    handler = () => json({ message: 'Invalid API key' }, 401);
    const badUrl = await a.inject({ method: 'PUT', url: '/api/immich/connection', payload: { url: 'ftp://x', apiKey: 'abcdefgh1' } });
    expect(badUrl.json().error).toBe('invalid_url');
    const refused = await a.inject({
      method: 'PUT',
      url: '/api/immich/connection',
      payload: { url: 'https://foto.example.de', apiKey: 'abcdefgh1' },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toBe('invalid_key');
    expect((await a.inject({ method: 'GET', url: '/api/immich/connection' })).json()).toEqual({ stored: null });
  });
});
