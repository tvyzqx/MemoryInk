import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-cli-'));
process.env.DATA_DIR = dataDir;

const { runCli } = await import('./cli.js');
const users = await import('./services/user-service.js');
const { db, closeDb } = await import('./db/schema.js');

afterAll(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runCli(args, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('CLI user add|list|revoke', () => {
  it('adds a user and prints the token once', () => {
    const r = run('user', 'add', 'familie');
    expect(r.code).toBe(0);
    const token = /Token: (mi_\S+)/.exec(r.out)?.[1];
    expect(token).toBeDefined();
    expect(users.findUserByToken(token!)?.name).toBe('familie');
    expect(run('user', 'add', 'familie').code).toBe(1);
    expect(run('user', 'add').code).toBe(2);
  });

  it('lists users without tokens', () => {
    const r = run('user', 'list');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/familie\s+aktiv\s+Token/);
    expect(r.out).not.toContain('mi_');
  });

  it('revokes token and sessions', () => {
    const user = users.getUserByName('familie')!;
    db.prepare('INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?)').run('s1', JSON.stringify({ userId: user.id }), Date.now() + 60_000);
    const r = run('user', 'revoke', 'familie');
    expect(r.code).toBe(0);
    expect(r.out).toContain('1 Sitzung');
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(run('user', 'list').out).toMatch(/familie\s+widerrufen/);
    expect(run('user', 'revoke', 'familie').code).toBe(1);
  });

  it('prints usage for unknown commands', () => {
    expect(run('foo').code).toBe(2);
    expect(run().code).toBe(0);
  });
});
