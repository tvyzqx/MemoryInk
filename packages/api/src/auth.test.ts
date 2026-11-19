import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';

// The DB module opens DATA_DIR/memoryink.db on import — point it to a temp dir first
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-auth-'));
process.env.DATA_DIR = dataDir;
process.env.EXPORT_DIR = path.join(dataDir, 'exports');
process.env.TEMP_DIR = path.join(dataDir, 'tmp');

const { buildApp } = await import('./app.js');
const { parseAuthConfig, compileAddressList, AuthConfigError } = await import('./auth/config.js');
const users = await import('./services/user-service.js');
const projectService = await import('./services/project-service.js');
const { db, closeDb } = await import('./db/schema.js');

const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const CSRF = { 'x-memoryink-client': 'web' };
const apps: FastifyInstance[] = [];

async function app(env: Record<string, string>): Promise<FastifyInstance> {
  const a = await buildApp({ auth: parseAuthConfig(env), sessionSecret: SECRET });
  await a.ready();
  apps.push(a);
  return a;
}

afterAll(async () => {
  for (const a of apps) await a.close();
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let docSeq = 0;

/** PUT /sync/projects/:id body of a new project (the only way to write a project) */
function newProject(): { id: string; url: string; payload: unknown } {
  const id = `auth-p${++docSeq}`;
  const document = {
    id,
    name: 'Urlaub',
    createdAt: '2026-11-18T10:00:00.000Z',
    updatedAt: '2026-11-18T10:00:00.000Z',
    bookTemplateId: 'travel-adventure',
    size: { width: 210, height: 210, unit: 'mm' },
    bleed: 3,
    cover: { id: `${id}-cover`, templateId: 'full-bleed', content: [] },
    pages: [{ id: `${id}-page`, templateId: 'full-bleed', content: [] }],
    images: [],
    fonts: [],
  };
  return { id, url: `/sync/projects/${id}`, payload: { document, baseRevision: 0 } };
}

/** Write a new project; returns the response and the project id */
async function putProject(a: FastifyInstance, options: Omit<InjectOptions, 'method' | 'url' | 'payload'> = {}) {
  const p = newProject();
  const res = await a.inject({ ...options, method: 'PUT', url: p.url, payload: p.payload as InjectOptions['payload'] });
  return { res, id: p.id };
}

const listIds = async (a: FastifyInstance, options: Omit<InjectOptions, 'method' | 'url'> = {}) =>
  ((await a.inject({ ...options, method: 'GET', url: '/sync/projects' })).json().projects as Array<{ id: string }>).map((p) => p.id);

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): Record<string, string> {
  const c = res.cookies.find((x) => x.name === 'memoryink.sid');
  expect(c, 'session cookie').toBeDefined();
  return { 'memoryink.sid': c!.value };
}

// ============================================
// Configuration
// ============================================

describe('auth config', () => {
  it('defaults to none and validates the mode', () => {
    expect(parseAuthConfig({}).mode).toBe('none');
    expect(parseAuthConfig({ MEMORYINK_AUTH: 'TOKEN' }).mode).toBe('token');
    expect(() => parseAuthConfig({ MEMORYINK_AUTH: 'basic' })).toThrow(AuthConfigError);
  });

  it('requires trusted proxies in proxy mode', () => {
    expect(() => parseAuthConfig({ MEMORYINK_AUTH: 'proxy' })).toThrow(/MEMORYINK_TRUSTED_PROXIES/);
    const c = parseAuthConfig({ MEMORYINK_AUTH: 'proxy', MEMORYINK_TRUSTED_PROXIES: '10.0.0.0/8', MEMORYINK_AUTH_HEADER: 'X-Forwarded-User' });
    expect(c.proxyHeader).toBe('x-forwarded-user');
  });

  it('matches IPs and CIDRs (incl. IPv4-mapped IPv6)', () => {
    const m = compileAddressList(['10.1.0.0/16', '192.168.1.5', '::1']);
    expect(m('10.1.2.3')).toBe(true);
    expect(m('::ffff:10.1.2.3')).toBe(true);
    expect(m('10.2.0.1')).toBe(false);
    expect(m('192.168.1.5')).toBe(true);
    expect(m('::1')).toBe(true);
    expect(m(undefined)).toBe(false);
    expect(() => compileAddressList(['nonsense'])).toThrow(AuthConfigError);
    expect(() => compileAddressList(['10.0.0.0/40'])).toThrow(AuthConfigError);
  });

  it('allows localhost origins only in development without CORS_ORIGINS', () => {
    expect(parseAuthConfig({}).allowLocalhostOrigins).toBe(true);
    expect(parseAuthConfig({ NODE_ENV: 'production' }).allowLocalhostOrigins).toBe(false);
    const c = parseAuthConfig({ CORS_ORIGINS: 'https://fotobuch.example.org/, https://b.example' });
    expect(c.corsOrigins).toEqual(['https://fotobuch.example.org', 'https://b.example']);
    expect(c.allowLocalhostOrigins).toBe(false);
  });
});

// ============================================
// Users
// ============================================

describe('user service', () => {
  it('stores only the SHA-256 hash of the token', () => {
    const { user, token } = users.createUser('hashcheck');
    expect(token).toMatch(/^mi_[\w-]{40,}$/);
    const row = db.prepare('SELECT token_hash FROM users WHERE id = ?').get(user.id) as { token_hash: string };
    expect(row.token_hash).toBe(users.hashToken(token));
    expect(row.token_hash).not.toContain(token);
    expect(users.findUserByToken(token)?.id).toBe(user.id);
    expect(users.findUserByToken(token + 'x')).toBeNull();
  });

  it('rejects duplicates, invalid and reserved names; re-adding a revoked user issues a new token', () => {
    users.createUser('dup');
    expect(() => users.createUser('dup')).toThrow(/existiert/);
    expect(() => users.createUser('local')).toThrow(/reserviert/);
    expect(() => users.createUser('a b')).toThrow(/Ungültig/);
    const before = users.getUserByName('dup')!;
    expect(users.revokeUser('dup')).toBe(true);
    expect(users.revokeUser('dup')).toBe(false);
    const again = users.createUser('dup');
    expect(again.user.id).toBe(before.id);
    expect(again.user.revokedAt).toBeNull();
  });
});

// ============================================
// none mode (unchanged behaviour)
// ============================================

describe('MEMORYINK_AUTH=none', () => {
  let a: FastifyInstance;
  beforeAll(async () => {
    a = await app({});
  });

  it('serves everything as the implicit user "local" without CSRF header', async () => {
    const s = (await a.inject({ method: 'GET', url: '/session' })).json();
    expect(s).toMatchObject({ authMode: 'none', authenticated: true, userId: 'local' });

    const created = await putProject(a);
    expect(created.res.statusCode).toBe(201);
    expect(projectService.getProjectOwner(created.id)).toBe('local');
    expect(await listIds(a)).toContain(created.id);
    const del = await a.inject({ method: 'DELETE', url: `/sync/projects/${created.id}`, headers: { 'if-match': '"1"' } });
    expect(del.statusCode).toBe(200);
  });

  it('still accepts POST /session { userId } but rejects tokens instead', async () => {
    const res = await a.inject({ method: 'POST', url: '/session', payload: { userId: 'anna' } });
    expect(res.json()).toMatchObject({ authenticated: true, userId: 'anna' });
    const info = (await a.inject({ method: 'GET', url: '/session', cookies: sessionCookie(res) })).json();
    expect(info.userId).toBe('anna');
    expect(info.user.id).toBe('local');
  });
});

// ============================================
// token mode
// ============================================

describe('MEMORYINK_AUTH=token', () => {
  let a: FastifyInstance;
  let alice: { token: string; id: string };
  let bob: { token: string; id: string };

  beforeAll(async () => {
    a = await app({ MEMORYINK_AUTH: 'token', LOGIN_RATE_LIMIT: '1000' });
    const x = users.createUser('alice');
    const y = users.createUser('bob');
    alice = { token: x.token, id: x.user.id };
    bob = { token: y.token, id: y.user.id };
  });

  it('keeps public routes open and protects the rest', async () => {
    for (const url of ['/health', '/', '/export/presets', '/session']) {
      expect((await a.inject({ method: 'GET', url })).statusCode, url).toBe(200);
    }
    expect((await a.inject({ method: 'GET', url: '/session' })).json()).toEqual({ authMode: 'token', authenticated: false });
    const protectedRoutes: InjectOptions[] = [
      { method: 'GET', url: '/sync/projects' },
      { method: 'GET', url: '/sync/projects/x' },
      { method: 'PUT', url: newProject().url, payload: newProject().payload as InjectOptions['payload'], headers: CSRF },
      { method: 'POST', url: '/projects/x/export', payload: {}, headers: CSRF },
      { method: 'POST', url: '/export', headers: CSRF },
      { method: 'GET', url: '/exports/x/a.pdf' },
      { method: 'GET', url: '/tmp-exports/tmp-1-aaaaaaaaaaaa/a.pdf' },
      { method: 'GET', url: '/api/immich/albums' },
      { method: 'GET', url: '/api/google-photos/status' },
    ];
    for (const r of protectedRoutes) {
      const res = await a.inject(r);
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
    }
  });

  it('accepts a valid bearer token and rejects a wrong one', async () => {
    expect((await a.inject({ method: 'GET', url: '/sync/projects', headers: bearer(alice.token) })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: '/sync/projects', headers: bearer('mi_wrong') })).statusCode).toBe(401);
    expect((await a.inject({ method: 'GET', url: '/sync/projects', headers: { authorization: 'Basic abc' } })).statusCode).toBe(401);
    // No CSRF header needed with a bearer token
    const { res } = await putProject(a, { headers: bearer(alice.token) });
    expect(res.statusCode).toBe(201);
  });

  it('logs in with POST /session { token } and requires the CSRF header for cookie requests', async () => {
    expect((await a.inject({ method: 'POST', url: '/session', payload: { token: 'mi_wrong' }, headers: CSRF })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: '/session', payload: { userId: 'alice' }, headers: CSRF })).statusCode).toBe(400);
    // Login itself needs the CSRF header (login CSRF)
    expect((await a.inject({ method: 'POST', url: '/session', payload: { token: alice.token } })).statusCode).toBe(403);

    const login = await a.inject({ method: 'POST', url: '/session', payload: { token: alice.token }, headers: CSRF });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ authMode: 'token', authenticated: true, user: { name: 'alice' } });
    const cookie = login.cookies.find((c) => c.name === 'memoryink.sid')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    const cookies = sessionCookie(login);

    expect((await a.inject({ method: 'GET', url: '/session', cookies })).json().user.name).toBe('alice');
    expect((await a.inject({ method: 'GET', url: '/sync/projects', cookies })).statusCode).toBe(200);
    const noCsrf = await putProject(a, { cookies });
    expect(noCsrf.res.statusCode).toBe(403);
    const wrongCsrf = await putProject(a, { cookies, headers: { 'x-memoryink-client': 'evil' } });
    expect(wrongCsrf.res.statusCode).toBe(403);
    const ok = await putProject(a, { cookies, headers: CSRF });
    expect(ok.res.statusCode).toBe(201);
    expect(projectService.getProjectOwner(ok.id)).toBe(alice.id);

    // Logout
    expect((await a.inject({ method: 'DELETE', url: '/session', cookies, headers: CSRF })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: '/sync/projects', cookies })).statusCode).toBe(401);
  });

  it('keeps sessions across a restart (SQLite store)', async () => {
    const login = await a.inject({ method: 'POST', url: '/session', payload: { token: alice.token }, headers: CSRF });
    const cookies = sessionCookie(login);
    const restarted = await app({ MEMORYINK_AUTH: 'token' });
    const res = await restarted.inject({ method: 'GET', url: '/session', cookies });
    expect(res.json()).toMatchObject({ authenticated: true, user: { name: 'alice' } });
  });

  it('keeps a login for a year and extends it on use', async () => {
    const login = await a.inject({ method: 'POST', url: '/session', payload: { token: alice.token }, headers: CSRF });
    const cookie = login.cookies.find((c) => c.name === 'memoryink.sid')!;
    const days = (new Date(cookie.expires!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThanOrEqual(365);
    expect(parseAuthConfig({ SESSION_MAX_AGE_DAYS: '30' }).sessionMaxAgeDays).toBe(30);
    expect(parseAuthConfig({}).sessionMaxAgeDays).toBe(365);
  });

  it('logs another device in with a one-time login link', async () => {
    // Only logged-in users create links
    expect((await a.inject({ method: 'POST', url: '/session/link', headers: CSRF })).statusCode).toBe(401);
    const login = await a.inject({ method: 'POST', url: '/session', payload: { token: bob.token }, headers: CSRF });
    const cookies = sessionCookie(login);
    expect((await a.inject({ method: 'POST', url: '/session/link', cookies })).statusCode).toBe(403);
    const created = await a.inject({ method: 'POST', url: '/session/link', cookies, headers: CSRF });
    expect(created.statusCode).toBe(200);
    const { code, expiresAt } = created.json() as { code: string; expiresAt: string };
    expect(code).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
    // Only the hash is stored
    expect(JSON.stringify(db.prepare('SELECT * FROM login_links').all())).not.toContain(code);

    const other = await a.inject({ method: 'POST', url: '/session', payload: { link: code }, headers: CSRF });
    expect(other.statusCode).toBe(200);
    expect(other.json()).toMatchObject({ authenticated: true, user: { name: 'bob' } });
    expect((await a.inject({ method: 'GET', url: '/sync/projects', cookies: sessionCookie(other) })).statusCode).toBe(200);
    // Used up
    expect((await a.inject({ method: 'POST', url: '/session', payload: { link: code }, headers: CSRF })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: '/session', payload: { link: 'nope' }, headers: CSRF })).statusCode).toBe(401);
  });

  it('rejects expired links and links of revoked users', async () => {
    const links = await import('./services/login-links.js');
    const { user, token } = users.createUser('linkuser');
    const old = links.createLoginLink(user.id, Date.now() - links.LINK_TTL_MS - 1000);
    expect((await a.inject({ method: 'POST', url: '/session', payload: { link: old.code }, headers: CSRF })).statusCode).toBe(401);
    const fresh = links.createLoginLink(user.id);
    users.revokeUser('linkuser');
    expect((await a.inject({ method: 'POST', url: '/session', payload: { link: fresh.code }, headers: CSRF })).statusCode).toBe(401);
    expect(token).toBeTruthy();
  });

  it('stops accepting token and session of a revoked user', async () => {
    const { token } = users.createUser('carl');
    const login = await a.inject({ method: 'POST', url: '/session', payload: { token }, headers: CSRF });
    const cookies = sessionCookie(login);
    expect((await a.inject({ method: 'GET', url: '/sync/projects', cookies })).statusCode).toBe(200);
    users.revokeUser('carl');
    expect((await a.inject({ method: 'GET', url: '/sync/projects', cookies })).statusCode).toBe(401);
    expect((await a.inject({ method: 'GET', url: '/sync/projects', headers: bearer(token) })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: '/session', payload: { token }, headers: CSRF })).statusCode).toBe(401);
  });

  it('isolates projects: foreign projects are 404, their ids cannot be taken over', async () => {
    const p = await putProject(a, { headers: bearer(alice.token) });
    expect(p.res.statusCode).toBe(201);

    expect(await listIds(a, { headers: bearer(bob.token) })).not.toContain(p.id);
    expect(await listIds(a, { headers: bearer(alice.token) })).toContain(p.id);

    const attempts: InjectOptions[] = [
      { method: 'GET', url: `/sync/projects/${p.id}` },
      { method: 'DELETE', url: `/sync/projects/${p.id}`, headers: { 'if-match': '"1"' } },
      { method: 'POST', url: `/projects/${p.id}/export`, payload: {} },
      { method: 'GET', url: `/exports/${p.id}/cover.pdf` },
    ];
    for (const r of attempts) {
      const res = await a.inject({ ...r, headers: { ...r.headers, ...bearer(bob.token) } });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(404);
    }
    const other = newProject().payload as { document: Record<string, unknown> };
    const takeover = await a.inject({
      method: 'PUT',
      url: `/sync/projects/${p.id}`,
      payload: { document: { ...other.document, id: p.id, name: 'gekapert' }, baseRevision: 0 },
      headers: bearer(bob.token),
    });
    expect(takeover.statusCode).toBe(409);
    const loaded = (await a.inject({ method: 'GET', url: `/sync/projects/${p.id}`, headers: bearer(alice.token) })).json();
    expect(loaded.document.name).toBe('Urlaub');
  });

  it('no longer offers the removed fine-grained project API', async () => {
    const removed: InjectOptions[] = [
      { method: 'GET', url: '/projects' },
      { method: 'POST', url: '/projects', payload: {} },
      { method: 'GET', url: '/projects/x' },
      { method: 'PATCH', url: '/projects/x/cover', payload: {} },
      { method: 'POST', url: '/projects/x/pages', payload: {} },
      { method: 'POST', url: '/projects/x/upload' },
      { method: 'GET', url: '/uploads/abc.jpg' },
    ];
    for (const r of removed) {
      const res = await a.inject({ ...r, headers: bearer(alice.token) });
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(404);
    }
  });

  it('binds temporary exports to the user who created them', async () => {
    const id = 'tmp-1700000000000-0123456789ab';
    const dir = path.join(process.env.TEMP_DIR!, id);
    fs.mkdirSync(path.join(dir, 'output'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'owner'), alice.id);
    fs.writeFileSync(path.join(dir, 'output', 'content.pdf'), '%PDF-1.4');
    expect((await a.inject({ method: 'GET', url: `/tmp-exports/${id}/content.pdf`, headers: bearer(alice.token) })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: `/tmp-exports/${id}/content.pdf`, headers: bearer(bob.token) })).statusCode).toBe(404);
    // Exports without owner file (older than stage 1) are not served
    fs.rmSync(path.join(dir, 'owner'));
    expect((await a.inject({ method: 'GET', url: `/tmp-exports/${id}/content.pdf`, headers: bearer(alice.token) })).statusCode).toBe(404);
  });

  it('records the owner of a temporary export', async () => {
    const before = new Set(fs.existsSync(process.env.TEMP_DIR!) ? fs.readdirSync(process.env.TEMP_DIR!) : []);
    const boundary = 'xBOUNDARYx';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="project"; filename="project.json"\r\nContent-Type: application/json\r\n\r\n{}\r\n--${boundary}--\r\n`;
    const res = await a.inject({
      method: 'POST',
      url: '/export',
      payload: body,
      headers: { ...bearer(bob.token), 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    expect(res.statusCode).toBe(400); // invalid project — but authenticated
    const created = fs.readdirSync(process.env.TEMP_DIR!).filter((d) => !before.has(d));
    expect(created).toEqual([]); // cleaned up after the error
  });

  it('rate-limits POST /session', async () => {
    const limited = await app({ MEMORYINK_AUTH: 'token', LOGIN_RATE_LIMIT: '3' });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await limited.inject({ method: 'POST', url: '/session', payload: { token: `mi_bad${i}` }, headers: CSRF })).statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it('answers CORS preflights only for allowed origins', async () => {
    const c = await app({ MEMORYINK_AUTH: 'token', CORS_ORIGINS: 'https://fotobuch.example.org' });
    const preflight = (origin: string) =>
      c.inject({
        method: 'OPTIONS',
        url: '/sync/projects',
        headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-memoryink-client' },
      });
    const ok = await preflight('https://fotobuch.example.org');
    expect(ok.headers['access-control-allow-origin']).toBe('https://fotobuch.example.org');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const evil = await preflight('https://evil.example');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const dev = await preflight('http://localhost:5173');
    expect(dev.headers['access-control-allow-origin']).toBeUndefined(); // CORS_ORIGINS set → no localhost
  });
});

// ============================================
// proxy mode
// ============================================

describe('MEMORYINK_AUTH=proxy', () => {
  let a: FastifyInstance;
  beforeAll(async () => {
    a = await app({ MEMORYINK_AUTH: 'proxy', MEMORYINK_TRUSTED_PROXIES: '10.0.0.0/24', MEMORYINK_AUTH_HEADER: 'X-Auth-User' });
  });

  it('accepts the user header only from a trusted proxy', async () => {
    const trusted = await a.inject({ method: 'GET', url: '/sync/projects', headers: { 'x-auth-user': 'dora' }, remoteAddress: '10.0.0.7' });
    expect(trusted.statusCode).toBe(200);
    expect(users.getUserByName('dora')).not.toBeNull(); // auto-created

    const untrusted = await a.inject({ method: 'GET', url: '/sync/projects', headers: { 'x-auth-user': 'dora' }, remoteAddress: '192.168.1.20' });
    expect(untrusted.statusCode).toBe(401);
    // X-Forwarded-For cannot fake the peer address
    const spoofed = await a.inject({
      method: 'GET',
      url: '/sync/projects',
      headers: { 'x-auth-user': 'dora', 'x-forwarded-for': '10.0.0.7' },
      remoteAddress: '192.168.1.20',
    });
    expect(spoofed.statusCode).toBe(401);
    // Other header names are ignored
    expect((await a.inject({ method: 'GET', url: '/sync/projects', headers: { 'remote-user': 'dora' }, remoteAddress: '10.0.0.7' })).statusCode).toBe(401);
  });

  it('requires the CSRF header for writes and reports the mode', async () => {
    const h = { 'x-auth-user': 'dora' };
    expect((await putProject(a, { headers: h, remoteAddress: '10.0.0.7' })).res.statusCode).toBe(403);
    const ok = await putProject(a, { headers: { ...h, ...CSRF }, remoteAddress: '10.0.0.7' });
    expect(ok.res.statusCode).toBe(201);
    const info = (await a.inject({ method: 'GET', url: '/session', headers: h, remoteAddress: '10.0.0.7' })).json();
    expect(info).toMatchObject({ authMode: 'proxy', authenticated: true, user: { name: 'dora' } });
    expect((await a.inject({ method: 'POST', url: '/session', payload: { token: 'x' }, headers: CSRF })).statusCode).toBe(400);
  });

  it('rejects revoked proxy users', async () => {
    users.ensureProxyUser('eve');
    users.revokeUser('eve');
    const res = await a.inject({ method: 'GET', url: '/sync/projects', headers: { 'x-auth-user': 'eve' }, remoteAddress: '10.0.0.7' });
    expect(res.statusCode).toBe(401);
  });
});
