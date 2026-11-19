import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  deleteImmichConnection,
  getImmichConnection,
  isPlausibleImmichKey,
  keyHint,
  normalizeImmichUrl,
  saveImmichConnection,
  type ImmichConnection,
} from '../services/immich-connection.js';

type ConfigSource = 'headers' | 'account';

/**
 * immich server and key of a request: the headers of a browser-held connection win; otherwise
 * the connection stored in the user's account.
 */
function getImmichConfig(request: FastifyRequest): (ImmichConnection & { source: ConfigSource }) | null {
  const rawUrl = request.headers['x-immich-url'];
  const rawKey = request.headers['x-immich-key'];
  if (typeof rawUrl === 'string' && typeof rawKey === 'string' && rawUrl && rawKey) {
    const url = normalizeImmichUrl(rawUrl);
    return url ? { url, key: rawKey, source: 'headers' } : null;
  }
  const userId = (request as { user?: { id: string } | null }).user?.id;
  const stored = userId ? getImmichConnection(userId) : null;
  return stored ? { ...stored, source: 'account' } : null;
}

const NOT_CONNECTED = { error: 'immich_not_connected', message: 'Keine immich-Verbindung (URL und API-Key fehlen).' };

function sendImmichError(reply: FastifyReply, err: any) {
  return reply.status(err?.statusCode || 502).send({ error: err?.message || 'immich request failed' });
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
    const text = await response.text();
    let message = text;
    try {
      message = (JSON.parse(text) as { message?: string }).message || text;
    } catch {
      // not JSON
    }
    throw { statusCode: response.status, message };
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

/** Rights the import needs (`person.read` only for the person filter) */
export const REQUIRED_PERMISSIONS = ['asset.read', 'asset.view', 'asset.download', 'album.read'] as const;
export const OPTIONAL_PERMISSIONS = ['person.read'] as const;

export interface KeyStatus {
  /** Name of the key in immich (null: immich too old for `GET /api-keys/me`) */
  keyName: string | null;
  /** Granted rights (null: unknown) */
  permissions: string[] | null;
  missing: string[];
  missingOptional: string[];
}

/** Check a key: 401 → invalid; otherwise its name and rights (`GET /api-keys/me` needs no right) */
export async function checkImmichKey(immichUrl: string, apiKey: string): Promise<KeyStatus> {
  try {
    const me = (await proxyJson(immichUrl, apiKey, '/api-keys/me')) as { name?: string; permissions?: string[] };
    const permissions = Array.isArray(me.permissions) ? me.permissions : [];
    const has = (p: string) => permissions.includes('all') || permissions.includes(p);
    return {
      keyName: me.name ?? null,
      permissions,
      missing: REQUIRED_PERMISSIONS.filter((p) => !has(p)),
      missingOptional: OPTIONAL_PERMISSIONS.filter((p) => !has(p)),
    };
  } catch (err: any) {
    if (err?.statusCode === 401 || err?.statusCode === 403) throw err;
    // Older immich without /api-keys/me: a working album list is proof enough
    await proxyJson(immichUrl, apiKey, '/albums');
    return { keyName: null, permissions: null, missing: [], missingOptional: [] };
  }
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;
/** Smart search ranks the whole library by similarity — only the best matches are useful */
const SMART_DEFAULT_LIMIT = 300;
const SMART_MAX_LIMIT = 1000;
const SMART_PAGE_SIZE = 100;
const METADATA_MAX_RESULTS = SEARCH_PAGE_SIZE * MAX_SEARCH_PAGES;

export interface ImmichSearchInput {
  /** Free text for immich's smart (content) search */
  query?: string;
  description?: string;
  ocr?: string;
  fileName?: string;
  city?: string;
  takenAfter?: string;
  takenBefore?: string;
  albumIds?: string[];
  personIds?: string[];
  isFavorite?: boolean;
  /** Max. results of a content search (default 300) */
  limit?: number;
}

function text(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 500) throw new SearchInputError(`${field}: Text erwartet`);
  return value.trim() || undefined;
}

function ids(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 100 || !value.every((v) => typeof v === 'string' && UUID.test(v))) {
    throw new SearchInputError(`${field}: Liste von IDs erwartet`);
  }
  return value.length ? (value as string[]) : undefined;
}

function date(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new SearchInputError(`${field}: ISO-Zeitpunkt erwartet`);
  }
  return new Date(value).toISOString();
}

export class SearchInputError extends Error {}

/** Validate the body of `POST /api/immich/search` */
export function parseSearchInput(body: unknown): ImmichSearchInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const input: ImmichSearchInput = {
    query: text(b.query, 'query'),
    description: text(b.description, 'description'),
    ocr: text(b.ocr, 'ocr'),
    fileName: text(b.fileName, 'fileName'),
    city: text(b.city, 'city'),
    takenAfter: date(b.takenAfter, 'takenAfter'),
    takenBefore: date(b.takenBefore, 'takenBefore'),
    albumIds: ids(b.albumIds, 'albumIds'),
    personIds: ids(b.personIds, 'personIds'),
    isFavorite: b.isFavorite === true ? true : undefined,
  };
  if (b.limit !== undefined) {
    const limit = Number(b.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new SearchInputError('limit: positive Zahl erwartet');
    input.limit = Math.min(limit, SMART_MAX_LIMIT);
  }
  const hasFilter = Object.entries(input).some(([k, v]) => k !== 'limit' && v !== undefined);
  if (!hasFilter) throw new SearchInputError('Mindestens ein Suchkriterium angeben.');
  return input;
}

export interface ImmichSearchResult {
  assets: ImmichAssetLike[];
  /** More matches than returned (limit reached) */
  truncated: boolean;
  mode: 'smart' | 'metadata';
}

/**
 * Search the library: with a free text immich's smart search (best matches first, at most
 * `limit`), otherwise the metadata search (all matches, oldest first). Images only.
 */
export async function searchImmichAssets(immichUrl: string, apiKey: string, input: ImmichSearchInput): Promise<ImmichSearchResult> {
  const filters: Record<string, unknown> = {
    type: 'IMAGE',
    withExif: true,
    ...(input.city ? { city: input.city } : {}),
    ...(input.ocr ? { ocr: input.ocr } : {}),
    ...(input.takenAfter ? { takenAfter: input.takenAfter } : {}),
    ...(input.takenBefore ? { takenBefore: input.takenBefore } : {}),
    ...(input.albumIds ? { albumIds: input.albumIds } : {}),
    ...(input.personIds ? { personIds: input.personIds } : {}),
    ...(input.isFavorite ? { isFavorite: true } : {}),
  };
  const smart = !!input.query;
  const limit = smart ? (input.limit ?? SMART_DEFAULT_LIMIT) : METADATA_MAX_RESULTS;
  const pageSize = smart ? Math.min(SMART_PAGE_SIZE, limit) : SEARCH_PAGE_SIZE;
  const body = smart
    ? {
        ...filters,
        query: input.query,
        // description and file name are no smart-search filters; they are applied below
      }
    : {
        ...filters,
        order: 'asc',
        ...(input.description ? { description: input.description } : {}),
        ...(input.fileName ? { originalFileName: input.fileName } : {}),
      };

  const seen = new Set<string>();
  const assets: ImmichAssetLike[] = [];
  let page: number | null = 1;
  let more = false;
  while (page !== null) {
    const result = (await proxyJson(immichUrl, apiKey, smart ? '/search/smart' : '/search/metadata', {
      ...body,
      page,
      size: pageSize,
    })) as { assets?: { items?: ImmichAssetLike[]; nextPage?: string | null } };
    for (const a of result.assets?.items ?? []) {
      if (a.type === 'VIDEO' || seen.has(a.id)) continue;
      seen.add(a.id);
      assets.push(a);
    }
    const nextPage: string | null | undefined = result.assets?.nextPage;
    page = nextPage ? Number(nextPage) || null : null;
    if (assets.length >= limit) {
      more = page !== null || assets.length > limit;
      break;
    }
  }
  let list = assets.slice(0, limit);
  if (smart) {
    const contains = (value: unknown, needle?: string) =>
      !needle || (typeof value === 'string' && value.toLowerCase().includes(needle.toLowerCase()));
    list = list.filter(
      (a) =>
        contains((a.exifInfo as { description?: string } | undefined)?.description, input.description) &&
        contains(a.originalFileName, input.fileName),
    );
  }
  return { assets: list, truncated: more, mode: smart ? 'smart' : 'metadata' };
}

interface ImmichPerson {
  id: string;
  name?: string;
  isHidden?: boolean;
}

/** Named, visible people (immich pages `GET /people`) */
export async function fetchNamedPeople(immichUrl: string, apiKey: string): Promise<Array<{ id: string; name: string }>> {
  const people: Array<{ id: string; name: string }> = [];
  for (let page = 1; page <= 20; page++) {
    const result = (await proxyJson(immichUrl, apiKey, `/people?page=${page}&size=500&withHidden=false`)) as {
      people?: ImmichPerson[];
      hasNextPage?: boolean;
    };
    for (const p of result.people ?? []) {
      if (p.name && !p.isHidden) people.push({ id: p.id, name: p.name });
    }
    if (!result.hasNextPage) break;
  }
  return people.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/** Distinct city names of the library (`GET /search/cities` returns one asset per city) */
export async function fetchCities(immichUrl: string, apiKey: string): Promise<string[]> {
  const assets = (await proxyJson(immichUrl, apiKey, '/search/cities')) as Array<{ exifInfo?: { city?: string | null } }>;
  const cities = new Set<string>();
  for (const a of Array.isArray(assets) ? assets : []) if (a.exifInfo?.city) cities.add(a.exifInfo.city);
  return [...cities].sort((a, b) => a.localeCompare(b, 'de'));
}

export async function immichRoutes(fastify: FastifyInstance) {
  // Connection stored in the account (the key itself is never returned)
  fastify.get('/api/immich/connection', async (request) => {
    const userId = (request as { user?: { id: string } | null }).user?.id;
    const stored = userId ? getImmichConnection(userId) : null;
    return { stored: stored ? { url: stored.url, keyHint: keyHint(stored.key) } : null };
  });

  // Store URL and key in the account after checking them against immich
  fastify.put<{ Body: { url?: unknown; apiKey?: unknown } | undefined }>('/api/immich/connection', async (request, reply) => {
    const userId = (request as { user?: { id: string } | null }).user?.id;
    if (!userId) return reply.status(401).send({ error: 'Unauthorized' });
    const url = normalizeImmichUrl(request.body?.url);
    const key = request.body?.apiKey;
    if (!url) return reply.status(400).send({ error: 'invalid_url', message: 'Ungültige Server-URL.' });
    if (!isPlausibleImmichKey(key)) return reply.status(400).send({ error: 'invalid_key', message: 'Ungültiger API-Key.' });
    let status: KeyStatus;
    try {
      status = await checkImmichKey(url, key);
    } catch (err: any) {
      if (err?.statusCode === 401) {
        return reply.status(400).send({ error: 'invalid_key', message: 'immich lehnt den API-Key ab.' });
      }
      return reply.status(502).send({ error: 'unreachable', message: `immich nicht erreichbar: ${err?.message ?? err}` });
    }
    saveImmichConnection(userId, { url, key });
    return { url, keyHint: keyHint(key), source: 'account', ...status };
  });

  fastify.delete('/api/immich/connection', async (request) => {
    const userId = (request as { user?: { id: string } | null }).user?.id;
    if (userId) deleteImmichConnection(userId);
    return { ok: true };
  });

  // Which connection is used and what the key may do
  fastify.get('/api/immich/status', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);
    try {
      const status = await checkImmichKey(config.url, config.key);
      return { url: config.url, keyHint: keyHint(config.key), source: config.source, ...status };
    } catch (err: any) {
      return sendImmichError(reply, err);
    }
  });

  // Search the whole library (or some albums): content, text, place, time, people
  fastify.post('/api/immich/search', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);
    let input: ImmichSearchInput;
    try {
      input = parseSearchInput(request.body);
    } catch (err) {
      if (err instanceof SearchInputError) return reply.status(400).send({ error: 'invalid_search', message: err.message });
      throw err;
    }
    try {
      return await searchImmichAssets(config.url, config.key, input);
    } catch (err: any) {
      return sendImmichError(reply, err);
    }
  });

  fastify.get('/api/immich/people', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);
    try {
      return await fetchNamedPeople(config.url, config.key);
    } catch (err: any) {
      return sendImmichError(reply, err);
    }
  });

  fastify.get('/api/immich/cities', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);
    try {
      return await fetchCities(config.url, config.key);
    } catch (err: any) {
      return sendImmichError(reply, err);
    }
  });

  // Face thumbnail of a person
  fastify.get<{ Params: { id: string } }>('/api/immich/people/:id/thumbnail', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);
    if (!ID_PATTERN.test(request.params.id)) return reply.status(400).send({ error: 'Invalid person id' });
    try {
      const response = await fetch(`${config.url}/api/people/${request.params.id}/thumbnail`, {
        headers: { 'x-api-key': config.key },
      });
      if (!response.ok) return reply.status(response.status).send({ error: 'Failed to fetch thumbnail' });
      reply.header('Content-Type', response.headers.get('content-type') || 'image/jpeg');
      reply.header('Cache-Control', 'private, max-age=3600');
      return reply.send(Buffer.from(await response.arrayBuffer()));
    } catch (err: any) {
      return reply.status(502).send({ error: err.message || 'immich request failed' });
    }
  });

  // List albums
  fastify.get('/api/immich/albums', async (request, reply) => {
    const config = getImmichConfig(request);
    if (!config) return reply.status(400).send(NOT_CONNECTED);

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
    if (!config) return reply.status(400).send(NOT_CONNECTED);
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
      if (!config) return reply.status(400).send(NOT_CONNECTED);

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
        reply.header('Cache-Control', 'private, max-age=3600');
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
      if (!config) return reply.status(400).send(NOT_CONNECTED);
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
