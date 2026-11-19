import { db } from '../db/schema.js';

// ============================================
// immich connection per account (server URL + API key)
// ============================================
// The key is entered once and then used by the immich proxy for all albums and searches of the
// user, on every device. It is never sent back to the browser (only its last four characters).

db.exec(`
  CREATE TABLE IF NOT EXISTS immich_connections (
    owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

export interface ImmichConnection {
  url: string;
  key: string;
}

/** Normalized server URL (http/https, without trailing slash and without `/api`); null if invalid */
export function normalizeImmichUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let text = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
  return `${url.origin}${path}`;
}

/** immich API keys are URL-safe base64; nothing else may reach a header */
export function isPlausibleImmichKey(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_\-+/=.]{8,256}$/.test(raw);
}

export function getImmichConnection(ownerId: string): ImmichConnection | null {
  const row = db.prepare('SELECT url, api_key FROM immich_connections WHERE owner_id = ?').get(ownerId) as
    | { url: string; api_key: string }
    | undefined;
  return row ? { url: row.url, key: row.api_key } : null;
}

export function saveImmichConnection(ownerId: string, connection: ImmichConnection): void {
  db.prepare(
    `INSERT INTO immich_connections (owner_id, url, api_key, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET url = excluded.url, api_key = excluded.api_key, updated_at = excluded.updated_at`,
  ).run(ownerId, connection.url, connection.key, new Date().toISOString());
}

export function deleteImmichConnection(ownerId: string): void {
  db.prepare('DELETE FROM immich_connections WHERE owner_id = ?').run(ownerId);
}

/** „…abcd“ — enough to recognize the key in immich's key list */
export function keyHint(key: string): string {
  return `…${key.slice(-4)}`;
}
