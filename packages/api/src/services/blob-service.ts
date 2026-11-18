import { db } from '../db/schema.js';

// ============================================
// Blob ownership (table blobs)
// ============================================

export interface BlobRecord {
  ownerId: string;
  sha256: string;
  size: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  createdAt: string;
}

interface BlobRow {
  owner_id: string;
  sha256: string;
  size: number;
  mime_type: string;
  width: number | null;
  height: number | null;
  created_at: string;
}

function toRecord(row: BlobRow): BlobRecord {
  return {
    ownerId: row.owner_id,
    sha256: row.sha256,
    size: row.size,
    mimeType: row.mime_type,
    width: row.width,
    height: row.height,
    createdAt: row.created_at,
  };
}

export function getBlob(ownerId: string, sha256: string): BlobRecord | null {
  const row = db.prepare('SELECT * FROM blobs WHERE owner_id = ? AND sha256 = ?').get(ownerId, sha256) as
    | BlobRow
    | undefined;
  return row ? toRecord(row) : null;
}

/** The hashes from the list that the user does not have yet (deduplicated, in the given order) */
export function findMissing(ownerId: string, hashes: string[]): string[] {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return [];
  const have = new Set<string>();
  // SQLite's default variable limit is 999 (older builds) — query in chunks
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const rows = db
      .prepare(`SELECT sha256 FROM blobs WHERE owner_id = ? AND sha256 IN (${chunk.map(() => '?').join(',')})`)
      .all(ownerId, ...chunk) as Array<{ sha256: string }>;
    for (const r of rows) have.add(r.sha256);
  }
  return unique.filter((h) => !have.has(h));
}

/** Record that the user owns the blob. Returns false if the row already existed. */
export function addBlob(record: Omit<BlobRecord, 'createdAt'>): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO blobs (owner_id, sha256, size, mime_type, width, height, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.ownerId,
      record.sha256,
      record.size,
      record.mimeType,
      record.width,
      record.height,
      new Date().toISOString(),
    );
  return result.changes > 0;
}

/** Whether any user still references the content (for the cleanup job in stage 6) */
export function isReferenced(sha256: string): boolean {
  return db.prepare('SELECT 1 FROM blobs WHERE sha256 = ? LIMIT 1').get(sha256) !== undefined;
}
