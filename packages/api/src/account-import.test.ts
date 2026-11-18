import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import yazl from 'yazl';
import type { FastifyInstance } from 'fastify';

// Account import (section 19): restore a ZIP from GET /account/export

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-import-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');
delete process.env.QUOTA_BYTES;
delete process.env.BLOB_DIR;

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const account = await import('./services/account-service.js');
const { importAccountZip, describeImportReport } = await import('./services/account-import.js');
const { detectImage } = await import('./services/image-inspect.js');
const { runCli } = await import('./cli.js');
const { closeDb } = await import('./db/schema.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const blobRoot = path.join(dataDir, 'blobs');
const previewDir = path.join(dataDir, 'previews');
const store = new FsBlobStore(blobRoot);
const auth = parseAuthConfig({ MEMORYINK_AUTH: 'token' });
const LIMITS = { maxBlobBytes: 50 * 1024 * 1024, maxDocumentBytes: 2 * 1024 * 1024 };

let app: FastifyInstance;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

async function png(color: string, size = 12): Promise<Buffer> {
  return sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
}

async function upload(token: string, body: Buffer) {
  const res = await app.inject({
    method: 'PUT',
    url: `/sync/blobs/${sha(body)}`,
    headers: { ...bearer(token), 'content-type': 'image/png' },
    payload: body,
  });
  expect(res.statusCode).toBeLessThan(300);
}

function doc(id: string, images: Array<{ id: string; sha256: string; filename?: string }>, name = 'Urlaub') {
  return {
    id,
    name,
    createdAt: '2026-11-18T10:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
    bookTemplateId: 'classic-a4',
    size: { width: 210, height: 297, unit: 'mm' },
    bleed: 3,
    cover: { id: `${id}-cover`, templateId: 'full-bleed', content: [] },
    pages: [],
    images: images.map((i) => ({
      id: i.id,
      used: false,
      metadata: { filename: i.filename ?? `${i.id}.png`, sha256: i.sha256, mimeType: 'image/png', width: 12, height: 12 },
    })),
    fonts: [],
  };
}

async function putDoc(token: string, document: { id: string }, baseRevision: number) {
  const res = await app.inject({
    method: 'PUT',
    url: `/sync/projects/${document.id}`,
    headers: bearer(token),
    payload: { document, baseRevision },
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as { revision: number };
}

async function exportZip(token: string): Promise<Buffer> {
  const res = await app.inject({ method: 'GET', url: '/account/export', headers: bearer(token) });
  expect(res.statusCode).toBe(200);
  return res.rawPayload;
}

async function importZip(token: string, zip: Buffer, a: FastifyInstance = app) {
  return a.inject({
    method: 'POST',
    url: '/account/import',
    headers: { ...bearer(token), 'content-type': 'application/zip' },
    payload: zip,
  });
}

/** Build a ZIP from name → content */
async function makeZip(files: Record<string, Buffer | string>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'memoryink-account-export', version: 1, user: { name: 'x' }, ...extra });

let tokenA: string;
let tokenB: string;
let red: Buffer;
let green: Buffer;
let blue: Buffer;
let exported: Buffer;

beforeAll(async () => {
  app = await buildApp({ auth, sessionSecret: SECRET, blobStore: store, previewDir, heicConverter: null });
  await app.ready();
  tokenA = users.createUser('anna').token;
  tokenB = users.createUser('ben').token;
  [red, green, blue] = await Promise.all([png('#f00'), png('#0f0'), png('#00f')]);

  // Anna: two projects (one with two revisions, duplicate file names), one unassigned original
  for (const b of [red, green, blue]) await upload(tokenA, b);
  await putDoc(tokenA, doc('proj-1', [{ id: 'i1', sha256: sha(red) }, { id: 'i2', sha256: sha(green), filename: 'i1.png' }]), 0);
  const p2 = doc('proj-2', [{ id: 'i3', sha256: sha(green) }], 'Sommer/Herbst');
  await putDoc(tokenA, p2, 0);
  await putDoc(tokenA, { ...p2, name: 'Sommer/Herbst 2026' }, 1);
  // Template library: one page template and a book template using it
  const library = {
    pageTemplates: [{ id: 'custom-t1', name: 'Rahmen', category: 'custom', background: '#eeeeee', slots: [{ id: 's', type: 'image', x: 10, y: 10, width: 80, height: 80 }] }],
    bookTemplates: [
      { id: 'custom-book-1', name: 'Reise', category: 'custom', defaultSize: { width: 210, height: 210, unit: 'mm' }, bleed: 3, coverTemplateId: 'custom-t1', pageSequence: [] },
    ],
  };
  const lib = await app.inject({ method: 'PUT', url: '/sync/library', headers: bearer(tokenA), payload: { library, baseRevision: 0 } });
  expect(lib.statusCode).toBe(200);
  exported = await exportZip(tokenA);
});

afterAll(async () => {
  await app.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('POST /account/import', () => {
  it('restores projects (with their revision) and originals after „Cloud-Daten löschen“', async () => {
    const del = await app.inject({ method: 'DELETE', url: '/account/data', headers: bearer(tokenA), payload: { confirm: 'anna' } });
    expect(del.statusCode).toBe(200);
    expect(account.storageInfo(users.getUserByName('anna')!.id, null)).toMatchObject({ blobs: 0, projects: 0 });

    const res = await importZip(tokenA, exported);
    expect(res.statusCode, res.body).toBe(200);
    const report = res.json();
    expect(report.sourceUser).toBe('anna');
    expect(report.projects.map((p: { id: string; result: string }) => [p.id, p.result]).sort()).toEqual([
      ['proj-1', 'created'],
      ['proj-2', 'created'],
    ]);
    expect(report.images).toMatchObject({ imported: 3, existing: 0, invalid: 0 });
    expect(report.templates).toEqual({ pageTemplates: 1, bookTemplates: 1, skipped: 0 });
    const lib = (await app.inject({ method: 'GET', url: '/sync/library', headers: bearer(tokenA) })).json();
    expect(lib.library.pageTemplates.map((t: { name: string; background: string }) => [t.name, t.background])).toEqual([['Rahmen', '#eeeeee']]);
    expect(lib.library.bookTemplates[0].name).toBe('Reise');

    const p2 = await app.inject({ method: 'GET', url: '/sync/projects/proj-2', headers: bearer(tokenA) });
    expect(p2.json()).toMatchObject({ revision: 2, document: { name: 'Sommer/Herbst 2026' } });
    for (const b of [red, green, blue]) {
      const got = await app.inject({ method: 'GET', url: `/sync/blobs/${sha(b)}`, headers: bearer(tokenA) });
      expect(got.statusCode).toBe(200);
      expect(got.rawPayload.equals(b)).toBe(true);
      expect(got.headers['content-type']).toBe('image/png');
    }
    // Shown in the list for other devices
    const list = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(tokenA) });
    expect(list.json().projects.map((p: { id: string }) => p.id).sort()).toEqual(['proj-1', 'proj-2']);
  });

  it('leaves existing projects alone, so importing twice is harmless', async () => {
    const res = await importZip(tokenA, exported);
    expect(res.statusCode).toBe(200);
    expect(res.json().projects.every((p: { result: string }) => p.result === 'exists')).toBe(true);
    expect(res.json().images).toMatchObject({ imported: 0, existing: 3 });
    expect(res.json().templates).toEqual({ pageTemplates: 0, bookTemplates: 0, skipped: 2 });
  });

  it('revives a deleted project above its tombstone revision', async () => {
    const del = await app.inject({
      method: 'DELETE',
      url: '/sync/projects/proj-1',
      headers: { ...bearer(tokenA), 'if-match': '"1"' },
    });
    expect(del.json()).toMatchObject({ deleted: true, revision: 2 });
    const res = await importZip(tokenA, exported);
    expect(res.json().projects.find((p: { id: string }) => p.id === 'proj-1')).toMatchObject({ result: 'revived' });
    const p1 = await app.inject({ method: 'GET', url: '/sync/projects/proj-1', headers: bearer(tokenA) });
    expect(p1.json().revision).toBe(3);
  });

  it('gives projects a new ID when another account owns theirs', async () => {
    const res = await importZip(tokenB, exported);
    expect(res.statusCode).toBe(200);
    const projects = res.json().projects as Array<{ id: string; result: string; newId?: string }>;
    expect(projects.every((p) => p.result === 'renamed' && p.newId && p.newId !== p.id)).toBe(true);
    const copy = await app.inject({ method: 'GET', url: `/sync/projects/${projects[0]!.newId}`, headers: bearer(tokenB) });
    expect(copy.json()).toMatchObject({ revision: 1, document: { id: projects[0]!.newId } });
    // Anna's projects are untouched; the originals are shared on disk but owned by both
    const own = await app.inject({ method: 'GET', url: `/sync/projects/${projects[0]!.id}`, headers: bearer(tokenA) });
    expect(own.statusCode).toBe(200);
    expect(account.storageInfo(users.getUserByName('ben')!.id, null).blobs).toBe(3);
  });

  it('refuses the import with 507 when the new originals exceed the quota (nothing imported)', async () => {
    const { user, token } = users.createUser('clara');
    account.setQuota(user.id, 100);
    const res = await importZip(token, exported);
    expect(res.statusCode).toBe(507);
    expect(res.json()).toMatchObject({ error: 'quota_exceeded', usedBytes: 0, quotaBytes: 100 });
    expect(res.json().neededBytes).toBe(red.length + green.length + blue.length);
    expect(account.storageInfo(user.id, null)).toMatchObject({ blobs: 0, projects: 0 });
  });

  it('rejects files that are not an account export', async () => {
    const notZip = await importZip(tokenB, Buffer.from('hallo'));
    expect(notZip.statusCode).toBe(400);
    expect(notZip.json().error).toBe('invalid_zip');
    const noManifest = await importZip(tokenB, await makeZip({ 'x.txt': 'x' }));
    expect(noManifest.json().error).toBe('not_an_export');
    const foreign = await importZip(tokenB, await makeZip({ 'account.json': '{"format":"other"}' }));
    expect(foreign.json().error).toBe('not_an_export');
    const newer = await importZip(tokenB, await makeZip({ 'account.json': manifest({ version: 99 }) }));
    expect(newer.json().error).toBe('unsupported_version');
    const wrongType = await app.inject({
      method: 'POST',
      url: '/account/import',
      headers: { ...bearer(tokenB), 'content-type': 'application/json' },
      payload: {},
    });
    expect(wrongType.statusCode).toBe(415);
  });

  it('needs a login and the CSRF header for browsers', async () => {
    const headers = { 'content-type': 'application/zip' };
    const noCsrf = await app.inject({ method: 'POST', url: '/account/import', headers, payload: exported });
    expect(noCsrf.statusCode).toBe(403);
    const anon = await app.inject({
      method: 'POST',
      url: '/account/import',
      headers: { ...headers, 'x-memoryink-client': 'web' },
      payload: exported,
    });
    expect(anon.statusCode).toBe(401);
  });

  it('skips broken entries and reports images without an original', async () => {
    const { token, user } = users.createUser('dora');
    const yellow = await png('#ff0');
    const missingSha = sha(Buffer.from('nicht da'));
    const zip = await makeZip({
      'account.json': manifest(),
      'projects/A-pa/project.json': JSON.stringify({
        id: 'dora-1',
        revision: 4,
        document: doc('dora-1', [{ id: 'y', sha256: sha(yellow) }, { id: 'm', sha256: missingSha }]),
      }),
      'projects/A-pa/images/y.jpg': yellow, // wrong extension: the content decides
      'projects/A-pa/images/kaputt.png': 'kein Bild',
      'projects/B-pb/project.json': JSON.stringify({ id: 'dora-2', document: { id: 'dora-2' } }),
      'projects/C-pc/project.json': '{kaputt',
    });
    const res = await importZip(token, zip);
    expect(res.statusCode, res.body).toBe(200);
    const report = res.json();
    expect(report.images).toMatchObject({ imported: 1, invalid: 1 });
    expect(report.projects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'dora-1', result: 'created', missingImages: 1 }),
        expect.objectContaining({ id: 'dora-2', result: 'invalid' }),
        expect.objectContaining({ id: 'C-pc', result: 'invalid' }),
      ]),
    );
    const blob = await app.inject({ method: 'GET', url: `/sync/blobs/${sha(yellow)}`, headers: bearer(token) });
    expect(blob.headers['content-type']).toBe('image/png');
    const p = await app.inject({ method: 'GET', url: '/sync/projects/dora-1', headers: bearer(token) });
    expect(p.json().revision).toBe(4);
    expect(account.storageInfo(user.id, null).blobs).toBe(1);
    expect(describeImportReport(report)).toContain('Ohne Original: 1 Bild');
  });

  it('limits the upload size (IMPORT_MAX_BYTES)', async () => {
    const small = await buildApp({
      auth,
      sessionSecret: SECRET,
      blobStore: store,
      previewDir,
      heicConverter: null,
      ops: { importMaxBytes: 100, gcIntervalMs: 0 },
    });
    await small.ready();
    try {
      const res = await importZip(tokenB, exported, small);
      expect(res.statusCode).toBe(413);
    } finally {
      await small.close();
    }
    // No temp files left behind
    const tmp = path.join(blobRoot, 'tmp');
    expect(fs.existsSync(tmp) ? fs.readdirSync(tmp) : []).toEqual([]);
  });
});

describe('importAccountZip / CLI', () => {
  it('imports over the quota from the CLI with a warning', async () => {
    const { user } = users.createUser('emil');
    account.setQuota(user.id, 100);
    const file = path.join(dataDir, 'export.zip');
    fs.writeFileSync(file, exported);
    const report = await importAccountZip(user.id, file, { blobStore: store, defaultQuotaBytes: null, enforceQuota: false, ...LIMITS });
    expect(report.overQuota).toBe(true);
    expect(report.images.imported).toBe(3);
  });

  it('user import (also into the implicit user "local")', async () => {
    const file = path.join(dataDir, 'export.zip');
    const out: string[] = [];
    const err: string[] = [];
    expect(await runCli(['user', 'import', 'local', file], (s) => out.push(s), (s) => err.push(s))).toBe(0);
    expect(out.join('\n')).toContain('Projekte: 2 importiert');
    expect(out.join('\n')).toContain('Originale: 3 importiert');
    expect(await runCli(['user', 'import', 'local', path.join(dataDir, 'fehlt.zip')], () => {}, (s) => err.push(s))).toBe(1);
    expect(await runCli(['user', 'import', 'niemand', file], () => {}, (s) => err.push(s))).toBe(1);
    const bad = path.join(dataDir, 'bad.zip');
    fs.writeFileSync(bad, 'kein zip');
    expect(await runCli(['user', 'import', 'local', bad], () => {}, (s) => err.push(s))).toBe(1);
    expect(err.join('\n')).toContain('Import fehlgeschlagen');
  });
});

describe('detectImage', () => {
  it('tells AVIF, HEIC and PNG apart by content', async () => {
    const dir = fs.mkdtempSync(path.join(dataDir, 'detect-'));
    const avif = path.join(dir, 'a.heic');
    fs.writeFileSync(avif, await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } }).avif().toBuffer());
    expect((await detectImage(avif, '.heic')).mimeType).toBe('image/avif');
    const pngFile = path.join(dir, 'p.jpg');
    fs.writeFileSync(pngFile, red);
    expect(await detectImage(pngFile, '.jpg')).toEqual({ mimeType: 'image/png', width: 12, height: 12 });
    const heic = path.join(dir, 'h.HEIF');
    fs.copyFileSync(path.join(import.meta.dirname, '..', 'test-fixtures', 'red-blue.heic'), heic);
    expect((await detectImage(heic, '.HEIF')).mimeType).toBe('image/heif');
    expect((await detectImage(heic, '')).mimeType).toBe('image/heic');
    const text = path.join(dir, 't.png');
    fs.writeFileSync(text, 'nein');
    await expect(detectImage(text, '.png')).rejects.toThrow();
  });
});
