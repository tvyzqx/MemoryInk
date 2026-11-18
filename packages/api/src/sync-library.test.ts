import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FastifyInstance } from 'fastify';

// The DB module opens DATA_DIR/memoryink.db on import — point it to a temp dir first
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-library-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const { closeDb } = await import('./db/schema.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const MAX_DOC = 20_000;

let app: FastifyInstance;
let tokenA: string;
let tokenB: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const page = (id: string, name = 'Vorlage') => ({
  id,
  name,
  category: 'custom',
  background: '#f0e8d8',
  margin: 5,
  slots: [{ id: 'img', type: 'image', x: 5, y: 5, width: 90, height: 90, rotation: 10 }],
});
const book = (id: string, coverTemplateId: string) => ({
  id,
  name: 'Mein Buch',
  category: 'custom',
  defaultSize: { width: 210, height: 210, unit: 'mm' },
  bleed: 3,
  coverTemplateId,
  backCoverTemplateId: coverTemplateId,
  pageSequence: [{ templateId: coverTemplateId, repeat: 'auto' }],
});

const put = (token: string, library: unknown, baseRevision?: number, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'PUT',
    url: '/sync/library',
    headers: { ...bearer(token), ...headers },
    payload: { library, ...(baseRevision === undefined ? {} : { baseRevision }) },
  });
const get = (token: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: '/sync/library', headers: { ...bearer(token), ...headers } });

beforeAll(async () => {
  tokenA = users.createUser('anna').token;
  tokenB = users.createUser('ben').token;
  app = await buildApp({
    auth: parseAuthConfig({ MEMORYINK_AUTH: 'token' }),
    sessionSecret: SECRET,
    blobStore: new FsBlobStore(path.join(dataDir, 'blobs')),
    maxDocumentBytes: MAX_DOC,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('/sync/library', () => {
  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/sync/library' })).statusCode).toBe(401);
  });

  it('starts empty with revision 0', async () => {
    const res = await get(tokenA);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"0"');
    expect(res.json()).toMatchObject({ revision: 0, library: { pageTemplates: [], bookTemplates: [] }, resetAt: null });
  });

  it('writes revisions with optimistic concurrency', async () => {
    const lib = { pageTemplates: [page('custom-a')], bookTemplates: [book('custom-book-a', 'custom-a')] };
    expect((await put(tokenA, lib)).statusCode).toBe(428);
    const first = await put(tokenA, lib, 0);
    expect(first.statusCode).toBe(200);
    expect(first.json().revision).toBe(1);

    const read = await get(tokenA);
    expect(read.json().library).toEqual(lib);
    expect((await get(tokenA, { 'if-none-match': '"1"' })).statusCode).toBe(304);

    // stale base: 409 with the current library
    const stale = await put(tokenA, { pageTemplates: [], bookTemplates: [] }, 0);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'conflict', revision: 1, library: lib });

    const viaIfMatch = await put(tokenA, { pageTemplates: [page('custom-a', 'Neu')] }, undefined, { 'if-match': '"1"' });
    expect(viaIfMatch.statusCode).toBe(200);
    expect(viaIfMatch.json().revision).toBe(2);
    expect((await put(tokenA, lib, 1, { 'if-match': '"2"' })).statusCode).toBe(400);
  });

  it('keeps the libraries of the users apart', async () => {
    expect((await get(tokenB)).json()).toMatchObject({ revision: 0, library: { pageTemplates: [] } });
  });

  it('rejects invalid templates, duplicates and oversized libraries', async () => {
    const bad = await put(tokenB, { pageTemplates: [{ id: 'x', slots: [{ id: 's', type: 'video', x: 0, y: 0, width: 1, height: 1 }] }] }, 0);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors[0]).toContain('pageTemplates[0]');
    expect((await put(tokenB, { pageTemplates: [page('custom-a'), page('custom-a')] }, 0)).statusCode).toBe(400);
    expect((await put(tokenB, { bookTemplates: [{ id: 'b' }] }, 0)).statusCode).toBe(400);
    expect((await put(tokenB, { pageTemplates: 'nein' }, 0)).statusCode).toBe(400);
    const many = Array.from({ length: 200 }, (_, i) => page(`custom-${i}`, 'x'.repeat(100)));
    expect((await put(tokenB, { pageTemplates: many }, 0)).statusCode).toBe(413);
  });

  it('counts the templates in the account overview, removes them with the cloud data and keeps resetAt', async () => {
    const info = await app.inject({ method: 'GET', url: '/account', headers: bearer(tokenA) });
    expect(info.json().storage).toMatchObject({ pageTemplates: 1, bookTemplates: 0 });
    const del = await app.inject({ method: 'DELETE', url: '/account/data', headers: bearer(tokenA), payload: { confirm: 'anna' } });
    expect(del.statusCode).toBe(200);
    const after = (await get(tokenA)).json();
    expect(after).toMatchObject({ revision: 3, library: { pageTemplates: [], bookTemplates: [] } });
    expect((await get(tokenA, { 'if-none-match': '"2"' })).statusCode).toBe(200);
    expect(typeof after.resetAt).toBe('string');
  });
});
