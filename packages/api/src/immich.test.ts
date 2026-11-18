import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { immichRoutes, fetchAlbumImageAssets } from './routes/immich.js';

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
});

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
