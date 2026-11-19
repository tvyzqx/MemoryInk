import * as crypto from 'node:crypto';
import { db } from '../db/schema.js';

// ============================================
// One-time login links (log in another device without typing the token)
// ============================================
// A logged-in device creates a link; opening it on another device logs that device in once.
// Only the SHA-256 of the code is stored; a code is valid for LINK_TTL_MS and used up on login.

// Table: db/schema.ts (login_links)

export const LINK_TTL_MS = 15 * 60_000;
/** Open links per user (older ones are dropped) */
const MAX_OPEN_LINKS = 5;

const hash = (code: string) => crypto.createHash('sha256').update(code).digest('hex');

export function createLoginLink(userId: string, now = Date.now()): { code: string; expiresAt: string } {
  const code = crypto.randomBytes(24).toString('base64url');
  const expiresAt = now + LINK_TTL_MS;
  db.transaction(() => {
    db.prepare('DELETE FROM login_links WHERE expires_at <= ?').run(now);
    db.prepare('INSERT INTO login_links (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hash(code),
      userId,
      new Date(now).toISOString(),
      expiresAt,
    );
    db.prepare(
      `DELETE FROM login_links WHERE user_id = ? AND code_hash NOT IN (
         SELECT code_hash FROM login_links WHERE user_id = ? ORDER BY expires_at DESC LIMIT ?)`,
    ).run(userId, userId, MAX_OPEN_LINKS);
  })();
  return { code, expiresAt: new Date(expiresAt).toISOString() };
}

/** User id of a valid code; the code is used up (also when expired) */
export function consumeLoginLink(code: string, now = Date.now()): string | null {
  return db.transaction(() => {
    const row = db.prepare('SELECT user_id, expires_at FROM login_links WHERE code_hash = ?').get(hash(code)) as
      | { user_id: string; expires_at: number }
      | undefined;
    if (!row) return null;
    db.prepare('DELETE FROM login_links WHERE code_hash = ?').run(hash(code));
    return row.expires_at > now ? row.user_id : null;
  })();
}

export function deleteLoginLinks(userId: string): void {
  db.prepare('DELETE FROM login_links WHERE user_id = ?').run(userId);
}
