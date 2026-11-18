import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';

// The DB module opens DATA_DIR/memoryink.db on import — point it to a temp dir first
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-syncdoc-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const { closeDb } = await import('./db/schema.js');
const { parseRevisionHeader } = await import('./routes/sync.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const MAX_DOC = 20_000;

let app: FastifyInstance;
let tokenA: string;
let tokenB: string;
let jpeg: Buffer;
let jpegSha: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function doc(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: 'Urlaub',
    createdAt: '2026-11-18T10:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
    bookTemplateId: 'classic-a4',
    size: { width: 210, height: 297, unit: 'mm' },
    bleed: 3,
    cover: { id: 'cover-1', templateId: 'full-bleed', content: [] },
    pages: [{ id: 'page-1', templateId: 'single', content: [{ slotId: 's1', type: 'text', text: 'Hallo' }] }],
    images: [],
    fonts: ['Lato'],
    exportSettings: { preset: 'generic' },
    ...overrides,
  };
}

function putDoc(token: string, id: string, document: unknown, baseRevision?: number, headers: Record<string, string> = {}) {
  return app.inject({
    method: 'PUT',
    url: `/sync/projects/${id}`,
    headers: { ...bearer(token), ...headers },
    payload: { document, ...(baseRevision === undefined ? {} : { baseRevision }) },
  });
}

function getDoc(token: string, id: string, headers: Record<string, string> = {}) {
  return app.inject({ method: 'GET', url: `/sync/projects/${id}`, headers: { ...bearer(token), ...headers } });
}

beforeAll(async () => {
  jpeg = await sharp({ create: { width: 20, height: 10, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  jpegSha = crypto.createHash('sha256').update(jpeg).digest('hex');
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

describe('parseRevisionHeader', () => {
  it('accepts quoted, weak and bare revisions', () => {
    expect(parseRevisionHeader('"3"')).toBe(3);
    expect(parseRevisionHeader('W/"12"')).toBe(12);
    expect(parseRevisionHeader('7')).toBe(7);
    expect(parseRevisionHeader('"abc"')).toBeNull();
    expect(parseRevisionHeader(undefined)).toBeNull();
  });
});

describe('PUT /sync/projects/:id', () => {
  it('creates a project with the client id (201, revision 1)', async () => {
    const res = await putDoc(tokenA, 'p-1', doc('p-1'), 0);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: 'p-1', revision: 1 });
    expect(res.headers.etag).toBe('"1"');
  });

  it('fast-forwards with the matching base revision (200)', async () => {
    const res = await putDoc(tokenA, 'p-1', doc('p-1', { name: 'Urlaub 2026' }), 1);
    expect(res.statusCode).toBe(200);
    expect(res.json().revision).toBe(2);
  });

  it('accepts If-Match instead of baseRevision', async () => {
    const res = await putDoc(tokenA, 'p-1', doc('p-1', { name: 'Urlaub (If-Match)' }), undefined, { 'if-match': '"2"' });
    expect(res.statusCode).toBe(200);
    expect(res.json().revision).toBe(3);
  });

  it('answers a stale base revision with 409 and the server document', async () => {
    const res = await putDoc(tokenA, 'p-1', doc('p-1', { name: 'veraltet' }), 1);
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.error).toBe('conflict');
    expect(body.revision).toBe(3);
    expect(body.document.name).toBe('Urlaub (If-Match)');
  });

  it('requires a base revision (428) and a consistent If-Match (400)', async () => {
    expect((await putDoc(tokenA, 'p-1', doc('p-1'))).statusCode).toBe(428);
    expect((await putDoc(tokenA, 'p-1', doc('p-1'), 3, { 'if-match': '"2"' })).statusCode).toBe(400);
  });

  it('validates the document (400)', async () => {
    const cases = [
      doc('other-id'),
      doc('p-1', { pages: [{ id: 'bad id!', templateId: 'single', content: [] }] }),
      doc('p-1', { pages: [{ id: 'cover-1', templateId: 'single', content: [] }] }), // duplicate page id
      doc('p-1', { pages: [{ id: 'x', templateId: '../evil', content: [] }] }),
      doc('p-1', { pages: [{ id: 'x', templateId: 'single', content: [{ slotId: 's', type: 'video' }] }] }),
      doc('p-1', { size: { width: -1, height: 1, unit: 'mm' } }),
      doc('p-1', { name: '' }),
      doc('p-1', { pages: [{ id: 'x', templateId: 'single', content: [], background: 'url(evil)' }] }),
      doc('p-1', { cover: { id: 'cover-1', templateId: 'full-bleed', content: [], background: 123 } }),
      doc('p-1', { images: [{ id: 'i1', metadata: { sha256: 'nope' }, used: false }] }),
      'not an object',
    ];
    for (const d of cases) {
      const res = await putDoc(tokenA, 'p-1', d, 3);
      expect(res.statusCode, JSON.stringify(d).slice(0, 80)).toBe(400);
    }
    expect((await putDoc(tokenA, 'bad id', doc('bad id'), 0)).statusCode).toBe(400);
  });

  it('refuses documents with images whose blobs are missing (422 missingBlobs)', async () => {
    const images = [{ id: 'img-1', metadata: { filename: 'a.jpg', path: '', sha256: jpegSha }, used: true }];
    const res = await putDoc(tokenA, 'p-1', doc('p-1', { images }), 3);
    expect(res.statusCode).toBe(422);
    expect(res.json().missingBlobs).toEqual([jpegSha]);

    const up = await app.inject({
      method: 'PUT',
      url: `/sync/blobs/${jpegSha}`,
      headers: { ...bearer(tokenA), 'content-type': 'image/jpeg' },
      payload: jpeg,
    });
    expect(up.statusCode).toBe(201);
    const ok = await putDoc(tokenA, 'p-1', doc('p-1', { images }), 3);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().revision).toBe(4);
  });

  it('allows images without hash (cloud imports that could not be loaded)', async () => {
    const images = [{ id: 'img-x', metadata: { filename: 'x.jpg', path: 'https://example.org/x.jpg' }, used: false }];
    const res = await putDoc(tokenA, 'p-nohash', doc('p-nohash', { images }), 0);
    expect(res.statusCode).toBe(201);
  });

  it('rejects documents above the size limit (413)', async () => {
    const res = await putDoc(tokenA, 'p-big', doc('p-big', { name: 'x', fonts: ['y'.repeat(MAX_DOC)] }), 0);
    expect(res.statusCode).toBe(413);
  });

  it("does not let another user overwrite or learn the document (409 id_taken, no content)", async () => {
    const res = await putDoc(tokenB, 'p-1', doc('p-1', { name: 'gekapert' }), 0);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'id_taken', message: expect.any(String) });
    expect(JSON.stringify(res.json())).not.toContain('Urlaub');
    const again = await putDoc(tokenB, 'p-1', doc('p-1', { name: 'gekapert' }), 4);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('id_taken');
  });
});

describe('GET /sync/projects/:id', () => {
  it('returns the document with the revision as ETag', async () => {
    const res = await getDoc(tokenA, 'p-1');
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"4"');
    const body = res.json();
    expect(body.revision).toBe(4);
    expect(body.document.images[0].metadata.sha256).toBe(jpegSha);
    expect(body.document.exportSettings).toEqual({ preset: 'generic' });
  });

  it('answers If-None-Match with 304', async () => {
    expect((await getDoc(tokenA, 'p-1', { 'if-none-match': '"4"' })).statusCode).toBe(304);
    expect((await getDoc(tokenA, 'p-1', { 'if-none-match': '"3"' })).statusCode).toBe(200);
  });

  it('hides projects of other users and unknown ids (404)', async () => {
    expect((await getDoc(tokenB, 'p-1')).statusCode).toBe(404);
    expect((await getDoc(tokenA, 'unknown')).statusCode).toBe(404);
  });

  it('requires authentication (401)', async () => {
    expect((await app.inject({ method: 'GET', url: '/sync/projects/p-1' })).statusCode).toBe(401);
  });
});

describe('GET /sync/projects', () => {
  it('lists only own synced projects and supports since', async () => {
    const all = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(tokenA) });
    expect(all.statusCode).toBe(200);
    const body = all.json();
    expect(body.projects.map((p: { id: string }) => p.id).sort()).toEqual(['p-1', 'p-nohash']);
    expect(Date.parse(body.serverTime)).not.toBeNaN();

    const none = await app.inject({
      method: 'GET',
      url: `/sync/projects?since=${encodeURIComponent(body.serverTime)}`,
      headers: bearer(tokenA),
    });
    expect(none.json().projects).toEqual([]);

    await putDoc(tokenA, 'p-nohash', doc('p-nohash', { name: 'geändert' }), 1);
    const changed = await app.inject({
      method: 'GET',
      url: `/sync/projects?since=${encodeURIComponent(body.serverTime)}`,
      headers: bearer(tokenA),
    });
    expect(changed.json().projects).toEqual([
      expect.objectContaining({ id: 'p-nohash', name: 'geändert', revision: 2, deleted: false }),
    ]);

    const other = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(tokenB) });
    expect(other.json().projects).toEqual([]);
    const bad = await app.inject({ method: 'GET', url: '/sync/projects?since=gestern', headers: bearer(tokenA) });
    expect(bad.statusCode).toBe(400);
  });
});

describe('fine-grained /projects routes for synced projects (decision 10)', () => {
  it('reads the document and refuses writes with 409', async () => {
    const get = await app.inject({ method: 'GET', url: '/projects/p-1', headers: bearer(tokenA) });
    expect(get.statusCode).toBe(200);
    expect(get.json().name).toBe('Urlaub');
    expect(get.json().pages[0].id).toBe('page-1');

    const list = await app.inject({ method: 'GET', url: '/projects', headers: bearer(tokenA) });
    expect(list.json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'p-1', pageCount: 1, imageCount: 1 })]),
    );

    const patch = await app.inject({
      method: 'PATCH',
      url: '/projects/p-1',
      headers: bearer(tokenA),
      payload: { name: 'am Sync vorbei' },
    });
    expect(patch.statusCode).toBe(409);
    expect(patch.headers.deprecation).toBe('true');
    const del = await app.inject({ method: 'DELETE', url: '/projects/p-1', headers: bearer(tokenA) });
    expect(del.statusCode).toBe(409);
  });

  it('keeps writes for legacy projects, marked as deprecated', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects',
      headers: bearer(tokenA),
      payload: { name: 'Alt', bookTemplateId: 'classic-a4', size: { width: 210, height: 297, unit: 'mm' } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers.deprecation).toBe('true');
    const patch = await app.inject({
      method: 'PATCH',
      url: `/projects/${res.json().id}`,
      headers: bearer(tokenA),
      payload: { name: 'Alt 2' },
    });
    expect(patch.statusCode).toBe(200);
    // never synced: not part of the sync list and not readable via /sync
    expect((await getDoc(tokenA, res.json().id)).statusCode).toBe(404);
  });
});

describe('DELETE /sync/projects/:id', () => {
  it('needs If-Match, checks the revision and leaves a tombstone', async () => {
    const del = (token: string, rev?: number) =>
      app.inject({
        method: 'DELETE',
        url: '/sync/projects/p-nohash',
        headers: { ...bearer(token), ...(rev === undefined ? {} : { 'if-match': `"${rev}"` }) },
      });
    expect((await del(tokenA)).statusCode).toBe(428);
    expect((await del(tokenA, 1)).statusCode).toBe(409);
    expect((await del(tokenB, 2)).statusCode).toBe(404);
    const ok = await del(tokenA, 2);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ deleted: true, revision: 3 });

    const get = await getDoc(tokenA, 'p-nohash');
    expect(get.statusCode).toBe(410);
    expect(get.json()).toMatchObject({ deleted: true, revision: 3 });
    const list = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(tokenA) });
    expect(list.json().projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'p-nohash', deleted: true, revision: 3 })]),
    );
    expect((await app.inject({ method: 'GET', url: '/projects/p-nohash', headers: bearer(tokenA) })).statusCode).toBe(404);

    // stale write against the tombstone: 409 with deleted flag; with its revision: restored
    const stale = await putDoc(tokenA, 'p-nohash', doc('p-nohash'), 2);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ deleted: true, revision: 3, document: null });
    const revived = await putDoc(tokenA, 'p-nohash', doc('p-nohash'), 3);
    expect(revived.statusCode).toBe(200);
    expect((await getDoc(tokenA, 'p-nohash')).statusCode).toBe(200);
  });
});

describe('overwritten units for the other devices', () => {
  const conflict = (path: string, overwritten: unknown) => ({
    unit: { kind: 'field', path: [path] },
    winner: 'local',
    kept: 'B',
    overwritten,
  });

  it('stores the units sent with a PUT and returns them with GET and 409', async () => {
    const id = 'conf-1';
    expect((await putDoc(tokenA, id, doc(id), 0)).statusCode).toBe(201);
    const put = await app.inject({
      method: 'PUT',
      url: `/sync/projects/${id}`,
      headers: bearer(tokenA),
      payload: {
        document: doc(id, { name: 'B' }),
        baseRevision: 1,
        deviceId: 'device-b',
        overwritten: [conflict('name', 'A'), 'kein Objekt', { ohne: 'unit' }, conflict('big', 'x'.repeat(70_000))],
      },
    });
    expect(put.statusCode).toBe(200);

    const got = (await getDoc(tokenA, id)).json();
    expect(got.conflicts).toHaveLength(1);
    expect(got.conflicts[0]).toMatchObject({ revision: 2, deviceId: 'device-b', conflict: conflict('name', 'A') });
    const after = await app.inject({ method: 'GET', url: `/sync/projects/${id}?conflictsAfter=${got.conflicts[0].id}`, headers: bearer(tokenA) });
    expect(after.json().conflicts).toEqual([]);

    const stale = await putDoc(tokenA, id, doc(id, { name: 'C' }), 1);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().conflicts).toHaveLength(1);
    // Other accounts see nothing (404)
    expect((await getDoc(tokenB, id)).statusCode).toBe(404);
  });

  it('keeps at most 50 per project and drops them with the project', async () => {
    const id = 'conf-2';
    await putDoc(tokenA, id, doc(id), 0);
    const many = Array.from({ length: 60 }, (_, i) => conflict(`f${i}`, i));
    await app.inject({
      method: 'PUT',
      url: `/sync/projects/${id}`,
      headers: bearer(tokenA),
      payload: { document: doc(id, { name: 'X' }), baseRevision: 1, overwritten: many.slice(0, 30) },
    });
    await app.inject({
      method: 'PUT',
      url: `/sync/projects/${id}`,
      headers: bearer(tokenA),
      payload: { document: doc(id, { name: 'Y' }), baseRevision: 2, overwritten: many.slice(30) },
    });
    const list = (await getDoc(tokenA, id)).json().conflicts as Array<{ conflict: { overwritten: number } }>;
    expect(list).toHaveLength(50);
    expect(list[0]!.conflict.overwritten).toBe(10);
    expect(list.at(-1)!.conflict.overwritten).toBe(59);

    const { listConflicts, pruneConflicts, CONFLICT_TTL_MS } = await import('./services/document-service.js');
    expect(pruneConflicts(Date.now() + CONFLICT_TTL_MS + 1000, true)).toBeGreaterThanOrEqual(50);
    expect(listConflicts(id, 0, Date.now() + CONFLICT_TTL_MS + 1000)).toEqual([]);

    const del = await app.inject({ method: 'DELETE', url: `/sync/projects/${id}`, headers: { ...bearer(tokenA), 'if-match': '"3"' } });
    expect(del.statusCode).toBe(200);
    expect(listConflicts(id)).toEqual([]);
  });
});

describe('optional page fields (editor extensions)', () => {
  let tokenC: string;
  beforeAll(() => {
    tokenC = users.createUser('carla').token;
  });

  it('accepts optional page colours and keeps them', async () => {
    const d = doc('p-bg', {
      cover: { id: 'cover-bg', templateId: 'full-bleed', content: [], background: '#1a2b3c' },
      pages: [{ id: 'page-bg', templateId: 'single', content: [], background: '#fff' }],
    });
    expect((await putDoc(tokenC, 'p-bg', d, 0)).statusCode).toBe(201);
    const stored = (await getDoc(tokenC, 'p-bg')).json();
    expect(stored.document.cover.background).toBe('#1a2b3c');
    expect(stored.document.pages[0].background).toBe('#fff');
  });
});
