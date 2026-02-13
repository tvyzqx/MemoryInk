import { FastifyInstance } from 'fastify';

function getImmichConfig(request: { headers: Record<string, string | string[] | undefined> }) {
  const url = request.headers['x-immich-url'] as string | undefined;
  const key = request.headers['x-immich-key'] as string | undefined;
  if (!url || !key) return null;
  // Remove trailing slash
  return { url: url.replace(/\/+$/, ''), key };
}

async function proxyJson(immichUrl: string, apiKey: string, path: string) {
  const response = await fetch(`${immichUrl}/api${path}`, {
    headers: { 'x-api-key': apiKey, Accept: 'application/json' },
  });
  if (!response.ok) {
    throw { statusCode: response.status, message: await response.text() };
  }
  return response.json();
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

  // Get album with assets
  fastify.get<{ Params: { id: string } }>('/api/immich/albums/:id', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send({ error: 'Missing x-immich-url or x-immich-key headers' });

    try {
      const data = await proxyJson(config.url, config.key, `/albums/${request.params.id}`);
      return data;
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

      const size = request.query.size || 'preview';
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
