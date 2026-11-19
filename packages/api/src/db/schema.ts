import Database, { type Database as DatabaseType } from 'better-sqlite3';
import * as path from 'node:path';
import * as fs from 'node:fs';

const DATA_DIR = process.env.DATA_DIR || './data';
const DB_PATH = path.join(DATA_DIR, 'memoryink.db');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const db: DatabaseType = new Database(DB_PATH);

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    book_template_id TEXT NOT NULL,
    size_width REAL NOT NULL,
    size_height REAL NOT NULL,
    size_unit TEXT NOT NULL DEFAULT 'mm',
    bleed REAL NOT NULL DEFAULT 3,
    fonts TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

`);

// ============================================
// Users, sessions and project ownership (cloud sync stage 1)
// ============================================

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    -- SHA-256 (hex) of the access token; NULL for proxy users and the implicit user "local"
    token_hash TEXT,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
`);

/** Add a column if it does not exist yet (idempotent migration) */
export function addColumnIfMissing(table: string, column: string, definition: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

// Owner of a project ("local" while the auth is off — see adoptLocalData())
addColumnIfMissing('projects', 'owner_id', 'TEXT REFERENCES users(id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id)');

// ============================================
// Content-addressed image blobs (cloud sync stage 2)
// ============================================
// One row per user and content: knowing a hash is not enough, every user has to upload
// the content once. The file itself is stored only once (BlobStore, keyed by sha256).

db.exec(`
  CREATE TABLE IF NOT EXISTS blobs (
    owner_id TEXT NOT NULL REFERENCES users(id),
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime_type TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, sha256)
  );
  CREATE INDEX IF NOT EXISTS idx_blobs_sha256 ON blobs(sha256);
`);

// ============================================
// Project documents (cloud sync stage 3)
// ============================================
// project_documents holds the authoritative BookProject JSON of synced projects (decision 9).
// projects.revision = 0 only for rows of the removed fine-grained API (deleted below).

addColumnIfMissing('projects', 'revision', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('projects', 'deleted_at', 'TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS project_documents (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    document TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by_device TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_projects_owner_updated ON projects(owner_id, updated_at);
`);

// ============================================
// Operations (stage 6): quota, account reset, server meta
// ============================================
// quota_bytes: NULL = default (QUOTA_BYTES), -1 = unlimited.
// data_reset_at: time of the last „Cloud-Daten löschen“ (other devices detach their copies).

addColumnIfMissing('users', 'quota_bytes', 'INTEGER');
addColumnIfMissing('users', 'data_reset_at', 'TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS server_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_projects_deleted ON projects(deleted_at) WHERE deleted_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_blobs_owner_created ON blobs(owner_id, created_at);
`);

// ============================================
// Overwritten units (merge conflicts) for the other devices
// ============================================
// One row per overwritten unit, sent by the device that merged (PUT body `overwritten`).
// Kept 30 days and at most 50 per project (services/document-service.ts, cleanup job).

db.exec(`
  CREATE TABLE IF NOT EXISTS sync_conflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    device_id TEXT,
    created_at TEXT NOT NULL,
    conflict TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sync_conflicts_project ON sync_conflicts(project_id, id);
`);

// ============================================
// Template library per account (own page templates and book templates)
// ============================================
// One JSON document per user with a revision (optimistic concurrency like project documents).

db.exec(`
  CREATE TABLE IF NOT EXISTS template_libraries (
    owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    document TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by_device TEXT
  );
`);

// ============================================
// Removed fine-grained project API (POST /projects, /pages, /cover, /upload, …)
// ============================================
// Projects are only written through /sync/projects (always with an owner). Projects never
// written via sync, rows without owner (from before stage 1) and the page/image tables of that
// API are dropped (files in the former UPLOAD_DIR are not used).

db.exec(`
  DELETE FROM projects WHERE revision = 0 OR owner_id IS NULL;
  DROP TABLE IF EXISTS pages;
  DROP TABLE IF EXISTS images;
`);

// ============================================
// One-time login links (services/login-links.ts): only the SHA-256 of the code is stored
// ============================================

db.exec(`
  CREATE TABLE IF NOT EXISTS login_links (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_login_links_user ON login_links(user_id);
`);

export function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM server_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db.prepare('INSERT INTO server_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
}

export function closeDb() {
  db.close();
}
