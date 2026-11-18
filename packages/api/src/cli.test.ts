import { describe, it, expect, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-cli-'));
process.env.DATA_DIR = dataDir;
delete process.env.BLOB_DIR;
delete process.env.PREVIEW_DIR;
delete process.env.QUOTA_BYTES;

const { runCli } = await import('./cli.js');
const users = await import('./services/user-service.js');
const { db, closeDb } = await import('./db/schema.js');
const { FsBlobStore } = await import('./storage/blob-store.js');

afterAll(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** A stored blob with an owner row and a synced project referencing it */
async function seed(userId: string, projectId: string, content: string) {
  const buf = Buffer.from(content);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const store = new FsBlobStore(path.join(dataDir, 'blobs'));
  const temp = await store.tempPath();
  fs.writeFileSync(temp, buf);
  await store.put(sha256, temp);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO blobs (owner_id, sha256, size, mime_type, created_at) VALUES (?, ?, ?, ?, ?)').run(
    userId,
    sha256,
    buf.length,
    'image/png',
    now,
  );
  db.prepare(
    `INSERT INTO projects (id, name, book_template_id, size_width, size_height, created_at, updated_at, owner_id, revision)
     VALUES (?, 'Urlaub', 't', 210, 297, ?, ?, ?, 1)`,
  ).run(projectId, now, now, userId);
  const document = { id: projectId, name: 'Urlaub', images: [{ id: 'i1', metadata: { filename: 'strand.png', sha256 } }] };
  db.prepare('INSERT INTO project_documents (project_id, revision, document, updated_at) VALUES (?, 1, ?, ?)').run(
    projectId,
    JSON.stringify(document),
    now,
  );
  return { sha256, file: store.pathFor(sha256) };
}

describe('CLI user add|list|revoke', () => {
  it('adds a user and prints the token once', async () => {
    const r = await run('user', 'add', 'familie');
    expect(r.code).toBe(0);
    const token = /Token: (mi_\S+)/.exec(r.out)?.[1];
    expect(token).toBeDefined();
    expect(users.findUserByToken(token!)?.name).toBe('familie');
    expect((await run('user', 'add', 'familie')).code).toBe(1);
    expect((await run('user', 'add')).code).toBe(2);
  });

  it('lists users without tokens, with storage and quota', async () => {
    const r = await run('user', 'list');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/familie\s+aktiv\s+Token\s+\S+\s+0 B \/ unbegrenzt/);
    expect(r.out).not.toContain('mi_');
  });

  it('revokes token and sessions', async () => {
    const user = users.getUserByName('familie')!;
    db.prepare('INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?)').run(
      's1',
      JSON.stringify({ userId: user.id }),
      Date.now() + 60_000,
    );
    const r = await run('user', 'revoke', 'familie');
    expect(r.code).toBe(0);
    expect(r.out).toContain('1 Sitzung');
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect((await run('user', 'list')).out).toMatch(/familie\s+widerrufen/);
    expect((await run('user', 'revoke', 'familie')).code).toBe(1);
  });

  it('prints usage for unknown commands', async () => {
    expect((await run('foo')).code).toBe(2);
    expect((await run()).code).toBe(0);
  });
});

describe('CLI user quota|export|delete, gc, stats (stage 6)', () => {
  it('shows and sets the quota', async () => {
    users.createUser('quota');
    expect((await run('user', 'quota', 'quota')).out).toContain('unbegrenzt (Default)');
    expect((await run('user', 'quota', 'quota', '20G')).out).toContain('20 GB');
    expect(db.prepare("SELECT quota_bytes FROM users WHERE name = 'quota'").get()).toEqual({ quota_bytes: 20 * 1024 ** 3 });
    expect((await run('user', 'quota', 'quota', 'unlimited')).out).toContain('unbegrenzt');
    expect((await run('user', 'quota', 'quota', 'default')).out).toContain('(Default)');
    expect((await run('user', 'quota', 'quota', 'viel')).code).toBe(2);
    expect((await run('user', 'quota', 'niemand', '1G')).code).toBe(1);
  });

  it('exports the data of a user as ZIP', async () => {
    const { user } = users.createUser('zipper');
    await seed(user.id, 'zip-project', 'png-bytes-zip');
    const file = path.join(dataDir, 'export.zip');
    const r = await run('user', 'export', 'zipper', file);
    expect(r.code).toBe(0);
    expect(fs.statSync(file).size).toBeGreaterThan(100);
    // Inspect with unzip if available
    try {
      const list = execFileSync('unzip', ['-l', file], { encoding: 'utf8' });
      expect(list).toContain('account.json');
      expect(list).toContain('projects/Urlaub-zip-project/project.json');
      expect(list).toContain('projects/Urlaub-zip-project/images/strand.png');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    expect((await run('user', 'export', 'zipper', file)).code).toBe(1); // exists
  });

  it('deletes a user with all data only with --yes', async () => {
    const { user } = users.createUser('weg');
    const { file } = await seed(user.id, 'weg-project', 'png-bytes-weg');
    const ask = await run('user', 'delete', 'weg');
    expect(ask.code).toBe(1);
    expect(ask.err).toContain('--yes');
    expect(fs.existsSync(file)).toBe(true);

    const r = await run('user', 'delete', 'weg', '--yes');
    expect(r.code).toBe(0);
    expect(r.out).toContain('1 Projekt(e), 1 Bild(er)');
    expect(users.getUserByName('weg')).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM projects WHERE id = 'weg-project'").get()).toEqual({ n: 0 });
  });

  it('runs the cleanup job (dry run and for real) and shows stats', async () => {
    const dry = await run('gc', '--dry-run');
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('Probelauf');
    const real = await run('gc');
    expect(real.code).toBe(0);
    expect(real.out).toContain('Entfernt');
    const stats = await run('stats');
    expect(stats.code).toBe(0);
    expect(stats.out).toMatch(/Projekte \(Cloud\):\s+1 aktiv/);
    expect(stats.out).toMatch(/Letztes Aufräumen: \d{4}-/);
  });
});
