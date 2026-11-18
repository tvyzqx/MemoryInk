import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';

// A database as it looked before stage 1: projects without owner_id, no users table
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-api-migration-'));
const legacy = new Database(path.join(dataDir, 'memoryink.db'));
legacy.exec(`
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, book_template_id TEXT NOT NULL,
    size_width REAL NOT NULL, size_height REAL NOT NULL, size_unit TEXT NOT NULL DEFAULT 'mm',
    bleed REAL NOT NULL DEFAULT 3, fonts TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  INSERT INTO projects (id, name, book_template_id, size_width, size_height, created_at, updated_at)
  VALUES ('old1', 'Altes Projekt', 'classic', 210, 210, '2025-01-01', '2025-01-01'),
         ('old2', 'Noch eins', 'classic', 210, 210, '2025-01-02', '2025-01-02');
  CREATE TABLE pages (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, template_id TEXT NOT NULL, position INTEGER NOT NULL,
    is_cover INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '[]'
  );
  INSERT INTO pages (id, project_id, template_id, position, is_cover) VALUES ('pg1', 'old1', 'full-bleed', 0, 0);
`);
legacy.close();

process.env.DATA_DIR = dataDir;
const { db, addColumnIfMissing, closeDb } = await import('./schema.js');
const users = await import('../services/user-service.js');
const libraries = await import('../services/library-service.js');

afterAll(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const owners = () =>
  Object.fromEntries(
    (db.prepare('SELECT id, owner_id FROM projects ORDER BY id').all() as Array<{ id: string; owner_id: string | null }>).map(
      (r) => [r.id, r.owner_id],
    ),
  );

describe('migration of old databases', () => {
  it('adds owner_id, revision, deleted_at and project_documents idempotently', () => {
    const cols = (db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['owner_id', 'revision', 'deleted_at']));
    expect(addColumnIfMissing('projects', 'owner_id', 'TEXT')).toBe(false);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'project_documents'").get()).toBeTruthy();
  });

  it('drops the projects and tables of the removed fine-grained API', () => {
    expect(owners()).toEqual({});
    for (const table of ['pages', 'images']) {
      expect(db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(table), table).toBeUndefined();
    }
  });
});

describe('data of "local" (made while the auth was off)', () => {
  const add = (id: string, owner: string) =>
    db
      .prepare(
        `INSERT INTO projects (id, name, book_template_id, size_width, size_height, created_at, updated_at, owner_id, revision)
         VALUES (?, 'P', 'classic', 210, 210, '2026-01-01', '2026-01-01', ?, 1)`,
      )
      .run(id, owner);
  const addBlob = (owner: string, sha: string) =>
    db
      .prepare(
        `INSERT INTO blobs (owner_id, sha256, size, mime_type, created_at) VALUES (?, ?, 10, 'image/jpeg', '2026-01-01')`,
      )
      .run(owner, sha);
  const blobs = () =>
    (db.prepare('SELECT owner_id, sha256 FROM blobs ORDER BY sha256, owner_id').all() as Array<{ owner_id: string; sha256: string }>).map(
      (r) => `${r.owner_id}:${r.sha256}`,
    );

  it('stays with "local" while the auth is off', () => {
    users.ensureLocalUser();
    add('p1', 'local');
    add('p2', 'local');
    addBlob('local', 'a'.repeat(64));
    addBlob('local', 'b'.repeat(64));
    const tpl = (id: string, name: string) => ({ id, name, category: 'custom', slots: [{ id: 's', type: 'image' as const, x: 0, y: 0, width: 100, height: 100 }] });
    libraries.putLibrary('local', { pageTemplates: [tpl('custom-a', 'A'), tpl('custom-b', 'B lokal')], bookTemplates: [] }, 0);
    expect(users.adoptLocalData('none')).toEqual({ projects: 0, blobs: 0, templates: 0 });
    expect(owners()).toEqual({ p1: 'local', p2: 'local' });
  });

  it('stays with "local" in token mode before the first user exists', () => {
    expect(users.adoptLocalData('token')).toEqual({ projects: 0, blobs: 0, templates: 0 });
    expect(owners()).toEqual({ p1: 'local', p2: 'local' });
  });

  it('moves projects and images to the first created user once the auth is on — later users get nothing', () => {
    const first = users.createUser('erste').user;
    users.createUser('zweite');
    addBlob(first.id, 'b'.repeat(64)); // already uploaded by the user: kept once
    const own = { id: 'custom-b', name: 'B eigen', category: 'custom', slots: [] };
    libraries.putLibrary(first.id, { pageTemplates: [own], bookTemplates: [] }, 0);
    expect(users.adoptLocalData('token')).toEqual({ projects: 2, blobs: 1, templates: 1 });
    // the user's template with the same id stays, the other one is added; "local" has none left
    expect(libraries.getLibrary(first.id).library.pageTemplates.map((t) => t.name)).toEqual(['B eigen', 'A']);
    expect(libraries.getLibrary('local').revision).toBe(0);
    expect(owners()).toEqual({ p1: first.id, p2: first.id });
    expect(blobs()).toEqual([`${first.id}:${'a'.repeat(64)}`, `${first.id}:${'b'.repeat(64)}`]);
    expect(users.adoptLocalData('token')).toEqual({ projects: 0, blobs: 0, templates: 0 });
  });
});
