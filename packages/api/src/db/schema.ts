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

  CREATE TABLE IF NOT EXISTS pages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    template_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    is_cover INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    original_path TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    thumbnail_path TEXT,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    file_size INTEGER NOT NULL,
    mime_type TEXT NOT NULL,
    exif_data TEXT NOT NULL DEFAULT '{}',
    used INTEGER NOT NULL DEFAULT 0,
    group_name TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_pages_project ON pages(project_id);
  CREATE INDEX IF NOT EXISTS idx_images_project ON images(project_id);
  -- is_cover: 0 = content page, 1 = front cover, 2 = back cover (at most one each)
  CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_cover ON pages(project_id, is_cover) WHERE is_cover > 0;
`);

export function closeDb() {
  db.close();
}
