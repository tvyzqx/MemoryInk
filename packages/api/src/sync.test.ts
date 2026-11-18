import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';

// The DB module opens DATA_DIR/memoryink.db on import — point it to a temp dir first
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-sync-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const { closeDb } = await import('./db/schema.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const CSRF = { 'x-memoryink-client': 'web' };
const blobDir = path.join(dataDir, 'blobs');
const store = new FsBlobStore(blobDir);
const MAX = 200_000;

let app: FastifyInstance;
let limited: FastifyInstance;
let tokenA: string;
let tokenB: string;
let jpeg: Buffer;
let png: Buffer;
let rotated: Buffer;

const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function put(a: FastifyInstance, token: string, hash: string, body: Buffer, type = 'image/jpeg') {
  return a.inject({
    method: 'PUT',
    url: `/sync/blobs/${hash}`,
    headers: { ...bearer(token), 'content-type': type },
    payload: body,
  });
}

function missing(a: FastifyInstance, token: string, hashes: string[]) {
  return a.inject({ method: 'POST', url: '/sync/blobs/missing', headers: bearer(token), payload: { sha256: hashes } });
}

/** Number of stored blob files (excluding temp files) */
function storedFiles(): number {
  let n = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name !== 'tmp') walk(path.join(dir, e.name));
      else if (e.isFile()) n++;
    }
  };
  walk(blobDir);
  return n;
}

beforeAll(async () => {
  jpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  png = await sharp({ create: { width: 8, height: 6, channels: 4, background: '#3c3' } }).png().toBuffer();
  // 40×30 pixels with EXIF orientation 6 (rotated 90°) → displayed as 30×40
  rotated = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#33c' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  tokenA = users.createUser('anna').token;
  tokenB = users.createUser('ben').token;
  const auth = parseAuthConfig({ MEMORYINK_AUTH: 'token' });
  app = await buildApp({ auth, sessionSecret: SECRET, blobStore: store, maxBlobBytes: MAX });
  await app.ready();
  limited = await buildApp({
    auth: parseAuthConfig({ MEMORYINK_AUTH: 'token', UPLOAD_RATE_LIMIT: '2' }),
    sessionSecret: SECRET,
    blobStore: new FsBlobStore(path.join(dataDir, 'blobs-limited')),
    maxBlobBytes: MAX,
  });
  await limited.ready();
});

afterAll(async () => {
  await app.close();
  await limited.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('PUT /sync/blobs/:sha256', () => {
  it('stores a verified upload and reports its dimensions', async () => {
    const res = await put(app, tokenA, sha(jpeg), jpeg);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ sha256: sha(jpeg), size: jpeg.length, mimeType: 'image/jpeg', width: 40, height: 30 });
    expect(await store.has(sha(jpeg))).toBe(true);
    expect(fs.readFileSync(store.pathFor(sha(jpeg))).equals(jpeg)).toBe(true);
  });

  it('is idempotent for the same user (200, stored once)', async () => {
    const before = storedFiles();
    const res = await put(app, tokenA, sha(jpeg), jpeg);
    expect(res.statusCode).toBe(200);
    expect(storedFiles()).toBe(before);
  });

  it('rejects a body whose hash does not match (422) and leaves nothing behind', async () => {
    const wrong = sha(Buffer.from('something else'));
    const res = await put(app, tokenA, wrong, jpeg);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain(sha(jpeg));
    expect(await store.has(wrong)).toBe(false);
    expect(fs.readdirSync(path.join(blobDir, 'tmp'))).toEqual([]);
  });

  it('validates the hash format (400)', async () => {
    expect((await put(app, tokenA, 'ABC', jpeg)).statusCode).toBe(400);
    expect((await put(app, tokenA, sha(jpeg).toUpperCase(), jpeg)).statusCode).toBe(400);
  });

  it('rejects other content types (415)', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/sync/blobs/${sha(jpeg)}`,
      headers: { ...bearer(tokenA), 'content-type': 'application/octet-stream' },
      payload: jpeg,
    });
    expect(res.statusCode).toBe(415);
    expect((await put(app, tokenA, sha(jpeg), jpeg, 'image/svg+xml')).statusCode).toBe(415);
  });

  it('rejects content that is no image or does not match the type (415)', async () => {
    const text = Buffer.from('not an image at all');
    expect((await put(app, tokenA, sha(text), text)).statusCode).toBe(415);
    expect((await put(app, tokenA, sha(png), png, 'image/jpeg')).statusCode).toBe(415);
    const ok = await put(app, tokenA, sha(png), png, 'image/png');
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ width: 8, height: 6, mimeType: 'image/png' });
  });

  it('accepts HEIC containers sharp cannot decode, without dimensions', async () => {
    // Minimal ISO-BMFF header with brand "heic" — not decodable, but a HEIC container
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic', 'latin1'),
      Buffer.from([0, 0, 0, 0]),
      Buffer.from('mif1heic', 'latin1'),
      crypto.randomBytes(64),
    ]);
    const res = await put(app, tokenA, sha(heic), heic, 'image/heic');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ mimeType: 'image/heic', width: null, height: null });
  });

  it('swaps the dimensions for rotated EXIF orientations', async () => {
    const res = await put(app, tokenA, sha(rotated), rotated);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ width: 30, height: 40 });
  });

  it('limits the size (413), by Content-Length and while streaming', async () => {
    const big = Buffer.concat([jpeg, crypto.randomBytes(MAX)]);
    const res = await put(app, tokenA, sha(big), big);
    expect(res.statusCode).toBe(413);
    expect(await store.has(sha(big))).toBe(false);
  });

  it('requires authentication (401) and the CSRF header with a session cookie', async () => {
    const anon = await app.inject({
      method: 'PUT',
      url: `/sync/blobs/${sha(jpeg)}`,
      headers: { 'content-type': 'image/jpeg', ...CSRF },
      payload: jpeg,
    });
    expect(anon.statusCode).toBe(401);

    const login = await app.inject({ method: 'POST', url: '/session', headers: CSRF, payload: { token: tokenA } });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((c) => c.name === 'memoryink.sid')!;
    const noCsrf = await app.inject({
      method: 'PUT',
      url: `/sync/blobs/${sha(jpeg)}`,
      headers: { 'content-type': 'image/jpeg' },
      cookies: { 'memoryink.sid': cookie.value },
      payload: jpeg,
    });
    expect(noCsrf.statusCode).toBe(403);
    const withCsrf = await app.inject({
      method: 'PUT',
      url: `/sync/blobs/${sha(jpeg)}`,
      headers: { 'content-type': 'image/jpeg', ...CSRF },
      cookies: { 'memoryink.sid': cookie.value },
      payload: jpeg,
    });
    expect(withCsrf.statusCode).toBe(200);
  });
});

describe('POST /sync/blobs/missing', () => {
  it('lists the hashes the user does not have, deduplicated', async () => {
    const unknown = sha(Buffer.from('unknown'));
    const res = await missing(app, tokenA, [sha(jpeg), unknown, unknown]);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ missing: [unknown] });
    expect((await missing(app, tokenA, [])).json()).toEqual({ missing: [] });
  });

  it('validates the input', async () => {
    expect((await missing(app, tokenA, ['xyz'])).statusCode).toBe(400);
    const tooMany = Array.from({ length: 1001 }, (_, i) => sha(Buffer.from(String(i))));
    expect((await missing(app, tokenA, tooMany)).statusCode).toBe(400);
    const many = Array.from({ length: 1000 }, (_, i) => sha(Buffer.from(String(i))));
    expect((await missing(app, tokenA, many)).json().missing).toHaveLength(1000);
  });
});

describe('ownership and dedupe across users', () => {
  it('hides blobs of other users (404) and still reports them missing', async () => {
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(jpeg)}`, headers: bearer(tokenB) })).statusCode).toBe(404);
    expect((await missing(app, tokenB, [sha(jpeg)])).json()).toEqual({ missing: [sha(jpeg)] });
  });

  it('lets a second user upload the same content without storing it twice', async () => {
    const before = storedFiles();
    const res = await put(app, tokenB, sha(jpeg), jpeg);
    expect(res.statusCode).toBe(201);
    expect(storedFiles()).toBe(before);
    expect((await missing(app, tokenB, [sha(jpeg)])).json()).toEqual({ missing: [] });
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(jpeg)}`, headers: bearer(tokenB) })).statusCode).toBe(200);
  });

  it('does not grant access by a mismatching upload of a known hash', async () => {
    const res = await put(app, tokenB, sha(png), jpeg, 'image/png');
    expect(res.statusCode).toBe(422);
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(png)}`, headers: bearer(tokenB) })).statusCode).toBe(404);
  });
});

describe('GET /sync/blobs/:sha256', () => {
  it('returns the original with caching headers', async () => {
    const res = await app.inject({ method: 'GET', url: `/sync/blobs/${sha(jpeg)}`, headers: bearer(tokenA) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers.etag).toBe(`"${sha(jpeg)}"`);
    expect(res.headers['cache-control']).toContain('private');
    expect(res.rawPayload.equals(jpeg)).toBe(true);
  });

  it('answers If-None-Match with 304 and supports HEAD', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/sync/blobs/${sha(jpeg)}`,
      headers: { ...bearer(tokenA), 'if-none-match': `"${sha(jpeg)}"` },
    });
    expect(res.statusCode).toBe(304);
    const head = await app.inject({ method: 'HEAD', url: `/sync/blobs/${sha(jpeg)}`, headers: bearer(tokenA) });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe(String(jpeg.length));
  });

  it('404 for unknown or malformed hashes and 401 without login', async () => {
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(Buffer.from('x'))}`, headers: bearer(tokenA) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/sync/blobs/..%2F..%2Fetc', headers: bearer(tokenA) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(jpeg)}` })).statusCode).toBe(401);
  });
});

describe('upload rate limit', () => {
  it('limits uploads per user and minute (UPLOAD_RATE_LIMIT)', async () => {
    const img = await sharp({ create: { width: 5, height: 5, channels: 3, background: '#999' } }).jpeg().toBuffer();
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await put(limited, tokenA, sha(img), img)).statusCode);
    expect(codes).toEqual([201, 200, 429]);
    // Another user has their own budget
    expect((await put(limited, tokenB, sha(img), img)).statusCode).toBe(201);
  });
});
