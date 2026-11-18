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
const projectService = await import('../services/project-service.js');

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

describe('migration of pre-auth databases', () => {
  it('adds projects.owner_id idempotently and keeps the data', () => {
    const cols = (db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('owner_id');
    expect(addColumnIfMissing('projects', 'owner_id', 'TEXT')).toBe(false);
    expect(owners()).toEqual({ old1: null, old2: null });
    expect(projectService.getProject('old1')?.name).toBe('Altes Projekt');
  });

  it('adds pages.background (page colour) without touching existing pages', () => {
    const cols = (db.prepare('PRAGMA table_info(pages)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('background');
    const page = projectService.getProject('old1')!.pages[0]!;
    expect(page).toEqual({ id: 'pg1', templateId: 'full-bleed', content: [] });
    expect(projectService.updatePage('old1', 'pg1', { background: '#abcdef' })?.background).toBe('#abcdef');
  });

  it('adds revision, deleted_at and project_documents for the document sync (stage 3)', () => {
    const cols = (db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['revision', 'deleted_at']));
    expect(db.prepare('SELECT revision, deleted_at FROM projects WHERE id = ?').get('old1')).toEqual({
      revision: 0,
      deleted_at: null,
    });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'project_documents'").get()).toBeTruthy();
  });

  it('gives legacy projects to "local" while the auth is off', () => {
    expect(users.claimLegacyProjects('none')).toBe(2);
    expect(users.claimLegacyProjects('none')).toBe(0);
    expect(owners()).toEqual({ old1: 'local', old2: 'local' });
  });

  it('does nothing in token mode before the first user exists', () => {
    expect(users.claimLegacyProjects('token')).toBe(0);
    expect(owners()).toEqual({ old1: 'local', old2: 'local' });
  });

  it('moves them to the first created user once the auth is on — later users get nothing', () => {
    const first = users.createUser('erste').user;
    users.createUser('zweite');
    expect(users.claimLegacyProjects('token')).toBe(2);
    expect(owners()).toEqual({ old1: first.id, old2: first.id });
    expect(users.claimLegacyProjects('token')).toBe(0);
    expect(projectService.listProjects(first.id).map((p) => p.id).sort()).toEqual(['old1', 'old2']);
    expect(projectService.listProjects(users.getUserByName('zweite')!.id)).toEqual([]);
  });
});
