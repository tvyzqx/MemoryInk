import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';

// Stage 5: previews, HEIC conversion and the server-side export of synced projects

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-preview-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const { closeDb } = await import('./db/schema.js');
const { previewWidth, resolveHeicConverter, heicArgs } = await import('./services/image-derivatives.js');
const { closeBrowser } = await import('@memoryink/pdf-exporter');
// Chromium for the real export (Puppeteer's download or a system browser)
const chrome =
  fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH ?? '') || fs.existsSync(path.join(os.homedir(), '.cache/puppeteer'));

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const HEIC_FIXTURE = fileURLToPath(new URL('../test-fixtures/red-blue.heic', import.meta.url));

const store = new FsBlobStore(path.join(dataDir, 'blobs'));
const previewDir = path.join(dataDir, 'previews');
const realConverter = await resolveHeicConverter('auto');

/** Stand-in for heif-dec: writes a JPEG of the right size */
const fakeConverter = {
  name: 'fake',
  calls: 0,
  async convert(_src: string, dest: string) {
    this.calls++;
    await sharp({ create: { width: 96, height: 64, channels: 3, background: '#0a0' } }).jpeg().toFile(dest);
  },
};

let app: FastifyInstance; // fake HEIC converter
let noHeic: FastifyInstance; // without converter
let realHeic: FastifyInstance | null = null;
let tokenA: string;
let tokenB: string;
let rotated: Buffer;
let big: Buffer;
let heic: Buffer;

const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function upload(a: FastifyInstance, token: string, body: Buffer, type: string) {
  const res = await a.inject({
    method: 'PUT',
    url: `/sync/blobs/${sha(body)}`,
    headers: { ...bearer(token), 'content-type': type },
    payload: body,
  });
  expect([200, 201]).toContain(res.statusCode);
}

function preview(a: FastifyInstance, token: string, hash: string, query = '', headers: Record<string, string> = {}) {
  return a.inject({ method: 'GET', url: `/sync/blobs/${hash}/preview${query}`, headers: { ...bearer(token), ...headers } });
}

beforeAll(async () => {
  // 40×30 with EXIF orientation 6 and GPS → displayed as 30×40
  rotated = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#33c' } })
    .withMetadata({ orientation: 6 })
    .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 8/1 0/1' } })
    .jpeg()
    .toBuffer();
  big = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } })
    .png()
    .toBuffer();
  heic = fs.readFileSync(HEIC_FIXTURE);
  tokenA = users.createUser('anna').token;
  tokenB = users.createUser('ben').token;
  const common = { auth: parseAuthConfig({ MEMORYINK_AUTH: 'token' }), sessionSecret: SECRET, blobStore: store };
  app = await buildApp({ ...common, previewDir, heicConverter: fakeConverter });
  noHeic = await buildApp({ ...common, previewDir: path.join(dataDir, 'previews-none'), heicConverter: null });
  await app.ready();
  await noHeic.ready();
  if (realConverter) {
    realHeic = await buildApp({ ...common, previewDir: path.join(dataDir, 'previews-real'), heicConverter: realConverter });
    await realHeic.ready();
  }
  await upload(app, tokenA, rotated, 'image/jpeg');
  await upload(app, tokenA, big, 'image/png');
  await upload(app, tokenA, heic, 'image/heic');
});

afterAll(async () => {
  await app.close();
  await noHeic.close();
  await realHeic?.close();
  await closeBrowser();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('previewWidth', () => {
  it('rounds up to the allowed steps', () => {
    expect(previewWidth(undefined)).toBe(1024);
    expect(previewWidth('')).toBe(1024);
    expect(previewWidth('abc')).toBe(1024);
    expect(previewWidth('-5')).toBe(1024);
    expect(previewWidth('1')).toBe(256);
    expect(previewWidth('256')).toBe(256);
    expect(previewWidth('300')).toBe(512);
    expect(previewWidth('1024')).toBe(1024);
    expect(previewWidth('99999')).toBe(2048);
  });
});

describe('HEIC converter', () => {
  it('builds argument lists without a shell', () => {
    expect(heicArgs('heif-dec', '/a.heic', '/b.jpg')).toEqual(['-q', '92', '/a.heic', '/b.jpg']);
    expect(heicArgs('convert', '/a.heic', '/b.jpg')).toEqual(['/a.heic[0]', '-strip', '-quality', '92', 'jpeg:/b.jpg']);
  });

  it('can be switched off and rejects unknown tools', async () => {
    expect(await resolveHeicConverter('none')).toBeNull();
    await expect(resolveHeicConverter('rm')).rejects.toThrow(/unbekanntes Werkzeug/);
    await expect(resolveHeicConverter('/nonexistent/heif-dec')).rejects.toThrow(/nicht gefunden/);
  });
});

describe('GET /sync/blobs/:sha256/preview', () => {
  it('returns a WebP with the EXIF orientation applied and without metadata', async () => {
    const res = await preview(app, tokenA, sha(rotated), '?w=300');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers.etag).toBe(`"${sha(rotated)}-w512"`);
    expect(res.headers['cache-control']).toContain('private');
    const meta = await sharp(res.rawPayload).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([30, 40]); // not enlarged, rotated
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });

  it('scales down to the width, keeps transparency and caches the file', async () => {
    const res = await preview(app, tokenA, sha(big), '?w=1024');
    expect(res.statusCode).toBe(200);
    const meta = await sharp(res.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 683]);
    expect(meta.hasAlpha).toBe(true);
    const cached = path.join(previewDir, sha(big).slice(0, 2), `${sha(big)}-w1024.webp`);
    expect(fs.existsSync(cached)).toBe(true);

    const again = await preview(app, tokenA, sha(big));
    expect(again.statusCode).toBe(200);
    expect(again.rawPayload.equals(res.rawPayload)).toBe(true);
  });

  it('creates a preview once for concurrent requests', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => preview(app, tokenA, sha(big), '?w=256')));
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    const dir = path.join(previewDir, sha(big).slice(0, 2));
    expect(fs.readdirSync(dir).filter((f) => f.includes('.part'))).toEqual([]);
  });

  it('answers If-None-Match with 304', async () => {
    const res = await preview(app, tokenA, sha(rotated), '?w=512', { 'if-none-match': `"${sha(rotated)}-w512"` });
    expect(res.statusCode).toBe(304);
  });

  it('is only available to the owner', async () => {
    expect((await preview(app, tokenB, sha(rotated))).statusCode).toBe(404);
    expect((await preview(app, tokenA, 'a'.repeat(64))).statusCode).toBe(404);
    expect((await preview(app, tokenA, 'not-a-hash')).statusCode).toBe(404);
    const anon = await app.inject({ method: 'GET', url: `/sync/blobs/${sha(rotated)}/preview` });
    expect(anon.statusCode).toBe(401);
  });

  it('converts HEIC with the configured tool (once)', async () => {
    const res = await preview(app, tokenA, sha(heic), '?w=256');
    expect(res.statusCode).toBe(200);
    expect(fakeConverter.calls).toBe(1);
    const meta = await sharp(res.rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([96, 64]);
    await preview(app, tokenA, sha(heic), '?w=512');
    expect(fakeConverter.calls).toBe(1); // the converted full-size JPEG is cached
  });

  it('answers 415 for HEIC without a converter', async () => {
    const res = await preview(noHeic, tokenA, sha(heic));
    expect(res.statusCode).toBe(415);
    expect(res.json().error).toBe('heic_unsupported');
    expect(res.headers.etag).toBeUndefined();
  });

  it.skipIf(!realConverter)('converts a real HEVC-coded HEIC', async () => {
    const res = await preview(realHeic!, tokenA, sha(heic), '?w=256');
    expect(res.statusCode).toBe(200);
    const { data } = await sharp(res.rawPayload).extract({ left: 5, top: 5, width: 1, height: 1 }).raw().toBuffer({
      resolveWithObject: true,
    });
    expect(data[0]).toBeGreaterThan(150); // left half red
    expect(data[2]).toBeLessThan(100);
  });
});

/** Start an export job for a synced project and wait for its end state */
async function runExportJob(token: string, projectId: string, payload: Record<string, unknown>) {
  const started = await app.inject({ method: 'POST', url: `/projects/${projectId}/export-jobs`, headers: bearer(token), payload });
  expect(started.statusCode).toBe(202);
  const id = (started.json() as { id: string }).id;
  for (;;) {
    const job = (await app.inject({ method: 'GET', url: `/export-jobs/${id}`, headers: bearer(token) })).json();
    if (job.status !== 'queued' && job.status !== 'running') return job;
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('POST /projects/:id/export-jobs for synced projects', () => {
  it.skipIf(!chrome)('uses the blobs, ignores client paths and accepts custom templates', async () => {
    const image = (id: string, extra: Record<string, unknown>) => ({
      id,
      metadata: { filename: `${id}.jpg`, width: 40, height: 30, mimeType: 'image/jpeg', path: '', ...extra },
      used: true,
    });
    const document = {
      id: 'exp-1',
      name: 'Export',
      createdAt: '2026-11-18T10:00:00.000Z',
      updatedAt: '2026-11-18T10:00:00.000Z',
      bookTemplateId: 'classic-a4',
      size: { width: 210, height: 297, unit: 'mm' },
      bleed: 3,
      cover: { id: 'cover-1', templateId: 'full-bleed', content: [{ slotId: 'main', type: 'image', imageId: 'img-1' }] },
      pages: [
        { id: 'page-1', templateId: 'full-bleed', content: [{ slotId: 'main', type: 'image', imageId: 'img-2' }] },
        { id: 'page-2', templateId: 'my-own', content: [{ slotId: 'pic', type: 'image', imageId: 'img-3' }] },
      ],
      images: [
        image('img-1', { sha256: sha(rotated) }),
        // A path written by a client must never be read on the server
        image('img-2', { path: '/etc/passwd' }),
        image('img-3', { sha256: sha(heic), mimeType: 'image/heic', width: 96, height: 64 }),
      ],
      fonts: [],
    };
    const put = await app.inject({
      method: 'PUT',
      url: '/sync/projects/exp-1',
      headers: bearer(tokenA),
      payload: { document, baseRevision: 0 },
    });
    expect(put.statusCode).toBe(201);
    const templates = [
      { id: 'my-own', name: 'Eigen', category: 'custom', slots: [{ id: 'pic', type: 'image', x: 10, y: 10, width: 80, height: 80 }] },
    ];

    const job = await runExportJob(tokenA, 'exp-1', { format: 'pdf', target: 'all', templates });
    expect(job.status).toBe('done');
    const body = job.result;
    const issues = body.report.issues as Array<{ code: string; imageId?: string; message: string }>;
    const missing = issues.filter((i) => i.code === 'IMAGE_MISSING').map((i) => i.imageId);
    expect(missing).toEqual(['img-2']);
    expect(issues.some((i) => i.code === 'TEMPLATE_MISSING' || /my-own/.test(i.message))).toBe(false);
    expect(body.downloadUrls.content).toMatch(/^\/exports\/exp-1\//);

    // Another user cannot export it
    const other = await app.inject({ method: 'POST', url: '/projects/exp-1/export-jobs', headers: bearer(tokenB), payload: {} });
    expect(other.statusCode).toBe(404);
  }, 60_000);

  it.skipIf(!chrome)('uses the own templates stored in the project (`templates`) and rejects invalid ones', async () => {
    const document = {
      id: 'exp-2',
      name: 'Eigene Vorlage',
      createdAt: '2026-11-18T10:00:00.000Z',
      updatedAt: '2026-11-18T10:00:00.000Z',
      bookTemplateId: 'classic-a4',
      size: { width: 210, height: 297, unit: 'mm' },
      bleed: 3,
      cover: { id: 'cover-2', templateId: 'full-bleed', content: [] },
      pages: [{ id: 'page-21', templateId: 'custom-x1', content: [{ slotId: 't', type: 'text', text: 'Hallo' }] }],
      images: [],
      fonts: [],
      templates: [{ id: 'custom-x1', name: 'Eigen', category: 'custom', slots: [{ id: 't', type: 'text', x: 10, y: 10, width: 80, height: 20 }] }],
    };
    const bad = await app.inject({
      method: 'PUT',
      url: '/sync/projects/exp-2',
      headers: bearer(tokenA),
      payload: { document: { ...document, templates: [{ id: 'kaputt id!', slots: [] }] }, baseRevision: 0 },
    });
    expect(bad.statusCode).toBe(400);
    const put = await app.inject({ method: 'PUT', url: '/sync/projects/exp-2', headers: bearer(tokenA), payload: { document, baseRevision: 0 } });
    expect(put.statusCode).toBe(201);

    const job = await runExportJob(tokenA, 'exp-2', { format: 'pdf', target: 'content' });
    expect(job.status).toBe('done');
    const issues = job.result.report.issues as Array<{ code: string; message: string }>;
    expect(issues.some((i) => i.code === 'TEMPLATE_MISSING' || /custom-x1/.test(i.message))).toBe(false);
  }, 60_000);
});
