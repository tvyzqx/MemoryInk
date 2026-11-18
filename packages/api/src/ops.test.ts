import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';

// Stage 6: cleanup job, quota, account export/deletion, monitoring

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-ops-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');
delete process.env.QUOTA_BYTES;
delete process.env.METRICS_TOKEN;

const { buildApp } = await import('./app.js');
const { parseAuthConfig } = await import('./auth/config.js');
const { FsBlobStore } = await import('./storage/blob-store.js');
const users = await import('./services/user-service.js');
const account = await import('./services/account-service.js');
const { runGc } = await import('./services/gc.js');
const { parseSize, parseOpsConfig } = await import('./services/ops-config.js');
const { db, closeDb } = await import('./db/schema.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const blobRoot = path.join(dataDir, 'blobs');
const previewDir = path.join(dataDir, 'previews');
const store = new FsBlobStore(blobRoot);
const auth = parseAuthConfig({ MEMORYINK_AUTH: 'token' });

let app: FastifyInstance;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

/** Distinct small PNGs */
async function png(color: string, size = 12): Promise<Buffer> {
  return sharp({ create: { width: size, height: size, channels: 3, background: color } }).png().toBuffer();
}

async function upload(a: FastifyInstance, token: string, body: Buffer) {
  return a.inject({
    method: 'PUT',
    url: `/sync/blobs/${sha(body)}`,
    headers: { ...bearer(token), 'content-type': 'image/png' },
    payload: body,
  });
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

async function putDoc(a: FastifyInstance, token: string, document: { id: string }, baseRevision: number) {
  return a.inject({
    method: 'PUT',
    url: `/sync/projects/${document.id}`,
    headers: bearer(token),
    payload: { document, baseRevision },
  });
}

function gcOptions(overrides: Partial<Parameters<typeof runGc>[0]> = {}) {
  return {
    blobStore: store,
    previewDir,
    blobGraceMs: 72 * HOUR,
    tombstoneTtlMs: 90 * DAY,
    previewCacheMaxBytes: 0,
    ...overrides,
  };
}

function rowCount(sql: string, ...params: unknown[]): number {
  return (db.prepare(sql).get(...params) as { n: number }).n;
}

beforeAll(async () => {
  app = await buildApp({ auth, sessionSecret: SECRET, blobStore: store, previewDir, heicConverter: null });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('ops config', () => {
  it('parses sizes and environment settings', () => {
    expect(parseSize('10G')).toBe(10 * 1024 ** 3);
    expect(parseSize('1.5 M')).toBe(1.5 * 1024 ** 2);
    expect(parseSize('2048')).toBe(2048);
    expect(parseSize('5GiB')).toBe(5 * 1024 ** 3);
    expect(parseSize('viel')).toBeNull();
    const c = parseOpsConfig({ QUOTA_BYTES: '1G', GC_INTERVAL_HOURS: '0', TOMBSTONE_TTL_DAYS: '30', METRICS_TOKEN: ' t ' });
    expect(c).toMatchObject({ defaultQuotaBytes: 1024 ** 3, gcIntervalMs: 0, tombstoneTtlMs: 30 * DAY, metricsToken: 't' });
    expect(parseOpsConfig({}).defaultQuotaBytes).toBeNull();
    expect(parseOpsConfig({}).previewCacheMaxBytes).toBe(2 * 1024 ** 3);
    expect(() => parseOpsConfig({ QUOTA_BYTES: 'x' })).toThrow(/QUOTA_BYTES/);
    expect(() => parseOpsConfig({ GC_INTERVAL_HOURS: '-1' })).toThrow(/GC_INTERVAL_HOURS/);
  });
});

describe('cleanup job', () => {
  let token: string;
  let other: string;
  let userId: string;
  const blobs: Record<string, Buffer> = {};

  beforeAll(async () => {
    const created = users.createUser('gc-anna');
    token = created.token;
    userId = created.user.id;
    other = users.createUser('gc-ben').token;
    for (const [key, color] of Object.entries({ a: '#f00', b: '#0f0', c: '#00f', d: '#ff0', shared: '#0ff' })) {
      blobs[key] = await png(color);
      expect((await upload(app, token, blobs[key]!)).statusCode).toBe(201);
    }
    // Ben has the shared content in a project of his own
    expect((await upload(app, other, blobs.shared!)).statusCode).toBe(201);
    expect((await putDoc(app, other, doc('gc-ben-1', [{ id: 'x', sha256: sha(blobs.shared!) }]), 0)).statusCode).toBe(201);
    // Anna: P1 uses a and b, P2 uses c and is deleted everywhere; d and shared are not used
    expect(
      (await putDoc(app, token, doc('gc-p1', [{ id: 'a', sha256: sha(blobs.a!) }, { id: 'b', sha256: sha(blobs.b!) }]), 0)).statusCode,
    ).toBe(201);
    expect((await putDoc(app, token, doc('gc-p2', [{ id: 'c', sha256: sha(blobs.c!) }]), 0)).statusCode).toBe(201);
    const del = await app.inject({ method: 'DELETE', url: '/sync/projects/gc-p2', headers: { ...bearer(token), 'if-match': '"1"' } });
    expect(del.statusCode).toBe(200);
    // A preview of a in the cache
    expect((await app.inject({ method: 'GET', url: `/sync/blobs/${sha(blobs.a!)}/preview?w=256`, headers: bearer(token) })).statusCode).toBe(200);
  });

  const owns = (user: string, key: string) =>
    rowCount('SELECT COUNT(*) AS n FROM blobs WHERE owner_id = ? AND sha256 = ?', user, sha(blobs[key]!)) === 1;

  it('keeps everything within the grace period', async () => {
    const report = await runGc(gcOptions());
    expect(report).toMatchObject({ blobRows: 0, blobFiles: 0, tombstones: 0 });
    for (const key of ['a', 'b', 'c', 'd', 'shared']) expect(owns(userId, key)).toBe(true);
  });

  it('counts in a dry run without deleting', async () => {
    const report = await runGc(gcOptions({ dryRun: true, now: () => Date.now() + 100 * HOUR }));
    // c (only in the deleted project), d, shared (Anna's row; the file stays for Ben)
    expect(report).toMatchObject({ dryRun: true, blobRows: 3, blobFiles: 2 });
    expect(owns(userId, 'c')).toBe(true);
    expect(fs.existsSync(store.pathFor(sha(blobs.c!)))).toBe(true);
  });

  it('frees unreferenced images after the grace period, also those of deleted projects', async () => {
    const before = account.usedBytes(userId);
    const report = await runGc(gcOptions({ now: () => Date.now() + 100 * HOUR }));
    expect(report).toMatchObject({ blobRows: 3, blobFiles: 2, tombstones: 0 });
    expect(report.blobBytes).toBe(blobs.c!.length + blobs.d!.length);
    expect(owns(userId, 'a') && owns(userId, 'b')).toBe(true);
    expect(owns(userId, 'c') || owns(userId, 'd') || owns(userId, 'shared')).toBe(false);
    expect(fs.existsSync(store.pathFor(sha(blobs.c!)))).toBe(false);
    expect(fs.existsSync(store.pathFor(sha(blobs.shared!)))).toBe(true); // Ben still has it
    expect(account.usedBytes(userId)).toBe(before - blobs.c!.length - blobs.d!.length - blobs.shared!.length);
    // Ben's own copy is untouched
    const res = await app.inject({ method: 'GET', url: `/sync/blobs/${sha(blobs.shared!)}`, headers: bearer(other) });
    expect(res.statusCode).toBe(200);
    // Restoring the deleted project asks for the missing original again
    const restore = await putDoc(app, token, doc('gc-p2', [{ id: 'c', sha256: sha(blobs.c!) }]), 2);
    expect(restore.statusCode).toBe(422);
    expect(restore.json().missingBlobs).toEqual([sha(blobs.c!)]);
  });

  it('removes tombstones after their TTL', async () => {
    expect(rowCount("SELECT COUNT(*) AS n FROM projects WHERE id = 'gc-p2'")).toBe(1);
    const report = await runGc(gcOptions({ now: () => Date.now() + 91 * DAY }));
    expect(report.tombstones).toBe(1);
    expect(rowCount("SELECT COUNT(*) AS n FROM projects WHERE id = 'gc-p2'")).toBe(0);
    const list = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(token) });
    expect(list.json().projects.map((p: { id: string }) => p.id)).toEqual(['gc-p1']);
    // A device that missed the tombstone uploads the project as new
    const get = await app.inject({ method: 'GET', url: '/sync/projects/gc-p2', headers: bearer(token) });
    expect(get.statusCode).toBe(404);
  });

  it('removes orphaned preview files and keeps the cache below its limit (least recently used first)', async () => {
    const orphan = path.join(previewDir, 'ee', `${'e'.repeat(64)}-w256.webp`);
    fs.mkdirSync(path.dirname(orphan), { recursive: true });
    fs.writeFileSync(orphan, 'x');
    const aPreview = path.join(previewDir, sha(blobs.a!).slice(0, 2), `${sha(blobs.a!)}-w256.webp`);
    expect(fs.existsSync(aPreview)).toBe(true);
    // Two previews of b; the 512 one is used more recently
    for (const w of [256, 512]) {
      await app.inject({ method: 'GET', url: `/sync/blobs/${sha(blobs.b!)}/preview?w=${w}`, headers: bearer(token) });
    }
    const old = new Date(Date.now() - DAY);
    fs.utimesSync(aPreview, old, old);
    const bSmall = path.join(previewDir, sha(blobs.b!).slice(0, 2), `${sha(blobs.b!)}-w256.webp`);
    const bLarge = path.join(previewDir, sha(blobs.b!).slice(0, 2), `${sha(blobs.b!)}-w512.webp`);
    fs.utimesSync(bSmall, new Date(Date.now() - HOUR), new Date(Date.now() - HOUR));

    let report = await runGc(gcOptions());
    expect(fs.existsSync(orphan)).toBe(false);
    expect(report.previewFiles).toBe(1);

    // Limit: room for the most recent file only
    report = await runGc(gcOptions({ previewCacheMaxBytes: fs.statSync(bLarge).size }));
    expect(report.previewFiles).toBe(2);
    expect(fs.existsSync(aPreview)).toBe(false);
    expect(fs.existsSync(bSmall)).toBe(false);
    expect(fs.existsSync(bLarge)).toBe(true);
  });

  it('removes rows whose file is missing; the client uploads again', async () => {
    fs.rmSync(store.pathFor(sha(blobs.b!)));
    const report = await runGc(gcOptions());
    expect(report.danglingRows).toBe(1);
    expect(owns(userId, 'b')).toBe(false);
    const res = await putDoc(app, token, doc('gc-p1', [{ id: 'a', sha256: sha(blobs.a!) }, { id: 'b', sha256: sha(blobs.b!), filename: 'b2.png' }]), 1);
    expect(res.statusCode).toBe(422);
    expect((await upload(app, token, blobs.b!)).statusCode).toBe(201);
  });

  it('removes stray files, stale temp files and expired sessions', async () => {
    const stray = store.pathFor('9'.repeat(64));
    fs.mkdirSync(path.dirname(stray), { recursive: true });
    fs.writeFileSync(stray, 'x');
    const temp = await store.tempPath();
    fs.writeFileSync(temp, 'x');
    const old = new Date(Date.now() - 100 * HOUR);
    fs.utimesSync(stray, old, old);
    fs.utimesSync(temp, old, old);
    db.prepare('INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?)').run('old', '{}', Date.now() - 1000);
    const report = await runGc(gcOptions());
    expect(report.orphanFiles).toBe(2);
    expect(report.sessions).toBe(1);
    expect(fs.existsSync(stray) || fs.existsSync(temp)).toBe(false);
  });
});

describe('quota', () => {
  let quotaApp: FastifyInstance;
  let token: string;
  let userId: string;
  let first: Buffer;
  let second: Buffer;

  beforeAll(async () => {
    first = await png('#123', 40);
    second = await png('#456', 40);
    quotaApp = await buildApp({
      auth,
      sessionSecret: SECRET,
      blobStore: store,
      previewDir,
      heicConverter: null,
      ops: { defaultQuotaBytes: first.length + 10 },
    });
    await quotaApp.ready();
    const created = users.createUser('quota-carla');
    token = created.token;
    userId = created.user.id;
  });

  afterAll(async () => {
    await quotaApp.close();
  });

  it('refuses uploads beyond the quota with 507 and counts own duplicates once', async () => {
    expect((await upload(quotaApp, token, first)).statusCode).toBe(201);
    const res = await upload(quotaApp, token, second);
    expect(res.statusCode).toBe(507);
    expect(res.json()).toMatchObject({ error: 'quota_exceeded', usedBytes: first.length, quotaBytes: first.length + 10 });
    expect(fs.readdirSync(path.join(blobRoot, 'tmp'))).toEqual([]);
    // The same content again is not new for the user
    expect((await upload(quotaApp, token, first)).statusCode).toBe(200);
    const info = await quotaApp.inject({ method: 'GET', url: '/account', headers: bearer(token) });
    expect(info.json().storage).toMatchObject({ usedBytes: first.length, quotaBytes: first.length + 10, blobs: 1 });
    const metrics = await quotaApp.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.body).toMatch(/memoryink_quota_exceeded_total 1/);
  });

  it('honours a per-user override', async () => {
    account.setQuota(userId, 'unlimited');
    expect((await upload(quotaApp, token, second)).statusCode).toBe(201);
    account.setQuota(userId, 5);
    expect((await upload(quotaApp, token, await png('#789', 40))).statusCode).toBe(507);
    account.setQuota(userId, 'default');
    const info = await quotaApp.inject({ method: 'GET', url: '/account', headers: bearer(token) });
    expect(info.json().storage.quotaBytes).toBe(first.length + 10);
  });
});

describe('account export and deletion', () => {
  let token: string;
  let other: string;
  let a: Buffer;
  let b: Buffer;
  let lonely: Buffer;
  let sharedWithOther: Buffer;

  beforeAll(async () => {
    token = users.createUser('acc-dora').token;
    other = users.createUser('acc-emil').token;
    a = await png('#a11');
    b = await png('#b22');
    lonely = await png('#c33');
    sharedWithOther = await png('#d44');
    for (const buf of [a, b, lonely, sharedWithOther]) expect((await upload(app, token, buf)).statusCode).toBe(201);
    expect((await upload(app, other, sharedWithOther)).statusCode).toBe(201);
    // Two images with the same file name; one project name with characters unsafe for file systems
    expect(
      (
        await putDoc(
          app,
          token,
          doc('acc-1', [
            { id: 'i1', sha256: sha(a), filename: 'IMG.png' },
            { id: 'i2', sha256: sha(b), filename: 'IMG.png' },
            { id: 'i3', sha256: sha(sharedWithOther), filename: 'geteilt.png' },
          ], 'Sommer/Herbst: 2026'),
          0,
        )
      ).statusCode,
    ).toBe(201);
    expect((await putDoc(app, other, doc('acc-other', [{ id: 'o1', sha256: sha(sharedWithOther) }]), 0)).statusCode).toBe(201);
  });

  it('reports storage', async () => {
    const res = await app.inject({ method: 'GET', url: '/account', headers: bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      user: { name: 'acc-dora' },
      storage: { blobs: 4, projects: 1, quotaBytes: null, usedBytes: a.length + b.length + lonely.length + sharedWithOther.length },
      resetAt: null,
    });
    expect((await app.inject({ method: 'GET', url: '/account' })).statusCode).toBe(401);
  });

  it('exports documents and originals as ZIP', async () => {
    const res = await app.inject({ method: 'GET', url: '/account/export', headers: bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="memoryink-acc-dora-\d{4}-\d{2}-\d{2}\.zip"$/);
    const file = path.join(dataDir, 'account.zip');
    fs.writeFileSync(file, res.rawPayload);
    const list = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n').sort();
    expect(list).toEqual(
      [
        'account.json',
        'projects/Sommer_Herbst_ 2026-acc-1/images/IMG-2.png',
        'projects/Sommer_Herbst_ 2026-acc-1/images/IMG.png',
        'projects/Sommer_Herbst_ 2026-acc-1/images/geteilt.png',
        'projects/Sommer_Herbst_ 2026-acc-1/project.json',
        `unassigned/${sha(lonely)}.png`,
      ].sort(),
    );
    const img = execFileSync('unzip', ['-p', file, 'projects/Sommer_Herbst_ 2026-acc-1/images/IMG-2.png']);
    expect(sha(img)).toBe(sha(b));
    const meta = JSON.parse(execFileSync('unzip', ['-p', file, 'account.json'], { encoding: 'utf8' }));
    expect(meta).toMatchObject({ format: 'memoryink-account-export', user: { name: 'acc-dora' }, unassignedImages: 1 });
    const project = JSON.parse(execFileSync('unzip', ['-p', file, 'projects/Sommer_Herbst_ 2026-acc-1/project.json'], { encoding: 'utf8' }));
    expect(project).toMatchObject({ id: 'acc-1', revision: 1, document: { name: 'Sommer/Herbst: 2026' } });
    execFileSync('unzip', ['-tq', file]);

    // Emil's export holds only his own data
    const theirs = await app.inject({ method: 'GET', url: '/account/export', headers: bearer(other) });
    fs.writeFileSync(file, theirs.rawPayload);
    const otherList = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' });
    expect(otherList).toContain('projects/Urlaub-acc-other/project.json');
    expect(otherList).not.toContain('acc-1');
  });

  it('deletes the cloud data only with the user name as confirmation', async () => {
    const wrong = await app.inject({
      method: 'DELETE',
      url: '/account/data',
      headers: bearer(token),
      payload: { confirm: 'acc-emil' },
    });
    expect(wrong.statusCode).toBe(400);

    const res = await app.inject({ method: 'DELETE', url: '/account/data', headers: bearer(token), payload: { confirm: 'acc-dora' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ projects: 1, blobs: 4 });
    expect(Date.parse(body.resetAt)).not.toBeNaN();
    for (const buf of [a, b, lonely]) expect(fs.existsSync(store.pathFor(sha(buf)))).toBe(false);
    expect(fs.existsSync(store.pathFor(sha(sharedWithOther)))).toBe(true); // Emil's

    const info = await app.inject({ method: 'GET', url: '/account', headers: bearer(token) });
    expect(info.json()).toMatchObject({ storage: { blobs: 0, projects: 0, usedBytes: 0 }, resetAt: body.resetAt });
  });

  it('tells other devices about the reset (list, 404, 409)', async () => {
    const list = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(token) });
    expect(list.json()).toMatchObject({ projects: [], resetAt: expect.any(String) });
    const get = await app.inject({ method: 'GET', url: '/sync/projects/acc-1', headers: bearer(token) });
    expect(get.statusCode).toBe(404);
    expect(get.json().resetAt).toBe(list.json().resetAt);
    const put = await putDoc(app, token, doc('acc-1', []), 1);
    expect(put.statusCode).toBe(409);
    expect(put.json()).toMatchObject({ revision: 0, deleted: false, document: null, resetAt: list.json().resetAt });
    // A new upload (revision 0) works again
    expect((await putDoc(app, token, doc('acc-1', []), 0)).statusCode).toBe(201);
    // Emil is unaffected
    const theirs = await app.inject({ method: 'GET', url: '/sync/projects', headers: bearer(other) });
    expect(theirs.json()).toMatchObject({ resetAt: null });
    expect(theirs.json().projects).toHaveLength(1);
  });
});

describe('monitoring', () => {
  it('reports health with database and storage checks', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', checks: { database: 'ok', blobs: 'ok', previews: 'ok' } });

    const blocker = path.join(dataDir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const broken = await buildApp({
      auth,
      sessionSecret: SECRET,
      blobStore: new FsBlobStore(path.join(blocker, 'blobs')),
      previewDir,
      heicConverter: null,
    });
    const bad = await broken.inject({ method: 'GET', url: '/health' });
    expect(bad.statusCode).toBe(503);
    expect(bad.json().status).toBe('error');
    expect(bad.json().checks.blobs).not.toBe('ok');
    await broken.close();
  });

  it('serves Prometheus metrics locally, not through a proxy and not remotely', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain; version=0.0.4');
    expect(res.body).toMatch(/^# TYPE memoryink_users gauge$/m);
    expect(res.body).toMatch(/^memoryink_users\{state="active"\} \d+$/m);
    expect(res.body).toMatch(/^memoryink_projects\{state="active"\} \d+$/m);
    expect(res.body).toMatch(/^memoryink_blob_files \d+$/m);
    expect(res.body).toMatch(/^memoryink_heic_converter_available 0$/m);
    expect(res.body).toMatch(/^memoryink_gc_last_run_timestamp_seconds \d+$/m);
    expect(res.body).toMatch(/^process_uptime_seconds \d+$/m);

    expect((await app.inject({ method: 'GET', url: '/metrics', headers: { 'x-forwarded-for': '1.2.3.4' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/metrics', remoteAddress: '192.168.1.9' })).statusCode).toBe(403);
  });

  it('requires METRICS_TOKEN when set', async () => {
    const tokenApp = await buildApp({
      auth,
      sessionSecret: SECRET,
      blobStore: store,
      previewDir,
      heicConverter: null,
      ops: { metricsToken: 'geheim' },
    });
    expect((await tokenApp.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    expect((await tokenApp.inject({ method: 'GET', url: '/metrics', headers: bearer('falsch') })).statusCode).toBe(401);
    const ok = await tokenApp.inject({ method: 'GET', url: '/metrics', remoteAddress: '10.1.1.1', headers: bearer('geheim') });
    expect(ok.statusCode).toBe(200);
    await tokenApp.close();
  });
});
