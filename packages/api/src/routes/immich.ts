import { FastifyInstance } from 'fastify';

function getImmichConfig(request: { headers: Record<string, string | string[] | undefined> }) {
  const url = request.headers['x-immich-url'] as string | undefined;
  const key = request.headers['x-immich-key'] as string | undefined;
  if (!url || !key) return null;
  // Remove trailing slash
  return { url: url.replace(/\/+$/, ''), key };
}

async function proxyJson(immichUrl: string, apiKey: string, path: string, body?: unknown) {
  const response = await fetch(`${immichUrl}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'x-api-key': apiKey,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw { statusCode: response.status, message: await response.text() };
  }
  return response.json();
}

/** immich ids are UUIDs; anything else must not reach the URL path */
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const THUMBNAIL_SIZES = new Set(['thumbnail', 'preview', 'fullsize']);
/** Upper bound of assets per album (search pages × page size) */
const SEARCH_PAGE_SIZE = 1000;
const MAX_SEARCH_PAGES = 20;

interface ImmichAssetLike {
  id: string;
  type?: string;
  [key: string]: unknown;
}

/**
 * All image assets of an album. Older immich versions list them in `GET /albums/:id`;
 * newer ones may omit them (or only return a part), then they come from `POST /search/metadata`
 * with `albumIds`, page by page.
 */
export async function fetchAlbumImageAssets(immichUrl: string, apiKey: string, albumId: string): Promise<ImmichAssetLike[]> {
  const album = (await proxyJson(immichUrl, apiKey, `/albums/${albumId}`)) as {
    assets?: ImmichAssetLike[];
    assetCount?: number;
  };
  const listed = Array.isArray(album.assets) ? album.assets : [];
  if (listed.length > 0 && listed.length >= (album.assetCount ?? 0)) {
    return listed.filter((a) => a.type === 'IMAGE');
  }
  if ((album.assetCount ?? 0) === 0 && Array.isArray(album.assets)) return [];

  const assets: ImmichAssetLike[] = [];
  let page: number | null = 1;
  try {
    for (let i = 0; page !== null && i < MAX_SEARCH_PAGES; i++) {
      const result = (await proxyJson(immichUrl, apiKey, '/search/metadata', {
        albumIds: [albumId],
        type: 'IMAGE',
        withExif: true,
        page,
        size: SEARCH_PAGE_SIZE,
      })) as { assets?: { items?: ImmichAssetLike[]; nextPage?: string | null } };
      assets.push(...(result.assets?.items ?? []));
      const nextPage: string | null | undefined = result.assets?.nextPage;
      page = nextPage ? Number(nextPage) || null : null;
    }
  } catch (err) {
    // Without a usable search the (partial) album listing is still better than nothing
    if (listed.length > 0) return listed.filter((a) => a.type === 'IMAGE');
    throw err;
  }
  const seen = new Set<string>();
  return assets.filter((a) => a.type !== 'VIDEO' && !seen.has(a.id) && seen.add(a.id));
}

export async function immichRoutes(fastify: FastifyInstance) {
  // List albums
  fastify.get('/api/immich/albums', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send({ error: 'Missing x-immich-url or x-immich-key headers' });

    try {
      const data = await proxyJson(config.url, config.key, '/albums');
      return data;
    } catch (err: any) {
      return reply.status(err.statusCode || 502).send({ error: err.message || 'immich request failed' });
    }
  });

  // All image assets of an album (album listing or search, depending on the immich version)
  fastify.get<{ Params: { id: string } }>('/api/immich/albums/:id/assets', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send({ error: 'Missing x-immich-url or x-immich-key headers' });
    if (!ID_PATTERN.test(request.params.id)) return reply.status(400).send({ error: 'Invalid album id' });

    try {
      return await fetchAlbumImageAssets(config.url, config.key, request.params.id);
    } catch (err: any) {
      return reply.status(err.statusCode || 502).send({ error: err.message || 'immich request failed' });
    }
  });

  // Proxy asset thumbnail (binary stream)
  fastify.get<{ Params: { id: string }; Querystring: { size?: string } }>(
    '/api/immich/assets/:id/thumbnail',
    async (request, reply) => {
      const config = getImmichConfig(request);
      if (!config) return reply.status(400).send({ error: 'Missing x-immich-url or x-immich-key headers' });

      if (!ID_PATTERN.test(request.params.id)) return reply.status(400).send({ error: 'Invalid asset id' });
      const size = request.query.size || 'preview';
      if (!THUMBNAIL_SIZES.has(size)) return reply.status(400).send({ error: 'Invalid size' });
      try {
        const response = await fetch(
          `${config.url}/api/assets/${request.params.id}/thumbnail?size=${size}`,
          { headers: { 'x-api-key': config.key } }
        );
        if (!response.ok) {
          return reply.status(response.status).send({ error: 'Failed to fetch thumbnail' });
        }
        const contentType = response.headers.get('content-type') || 'image/jpeg';
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'public, max-age=3600');
        return reply.send(Buffer.from(await response.arrayBuffer()));
      } catch (err: any) {
        return reply.status(502).send({ error: err.message || 'immich request failed' });
      }
    }
  );

  // Proxy asset original (binary stream)
  fastify.get<{ Params: { id: string } }>(
    '/api/immich/assets/:id/original',
    async (request, reply) => {
      const config = getImmichConfig(request);
      if (!config) return reply.status(400).send({ error: 'Missing x-immich-url or x-immich-key headers' });
      if (!ID_PATTERN.test(request.params.id)) return reply.status(400).send({ error: 'Invalid asset id' });

      try {
        const response = await fetch(
          `${config.url}/api/assets/${request.params.id}/original`,
          { headers: { 'x-api-key': config.key } }
        );
        if (!response.ok) {
          return reply.status(response.status).send({ error: 'Failed to fetch original' });
        }
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        reply.header('Content-Type', contentType);
        return reply.send(Buffer.from(await response.arrayBuffer()));
      } catch (err: any) {
        return reply.status(502).send({ error: err.message || 'immich request failed' });
      }
    }
  );
}
