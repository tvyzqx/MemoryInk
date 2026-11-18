import * as crypto from 'node:crypto';
import { nanoid } from 'nanoid';
import { db } from '../db/schema.js';
import type { AuthMode } from '../auth/config.js';

// ============================================
// Users (token / proxy auth)
// ============================================

/** Implicit user for MEMORYINK_AUTH=none */
export const LOCAL_USER_ID = 'local';
export const LOCAL_USER_NAME = 'local';

const NAME_RE = /^[\w.@+-]{1,64}$/;

export interface User {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
  hasToken: boolean;
}

interface UserRow {
  id: string;
  name: string;
  token_hash: string | null;
  created_at: string;
  revoked_at: string | null;
}

function mapUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    hasToken: row.token_hash !== null,
  };
}

export class UserError extends Error {}

export function isValidUserName(name: unknown): name is string {
  return typeof name === 'string' && NAME_RE.test(name);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function generateToken(): string {
  return `mi_${crypto.randomBytes(32).toString('base64url')}`;
}

/** The implicit user of the `none` mode (created on demand) */
export function ensureLocalUser(): User {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, token_hash, created_at) VALUES (?, ?, NULL, ?)`,
  ).run(LOCAL_USER_ID, LOCAL_USER_NAME, new Date().toISOString());
  return getUserById(LOCAL_USER_ID)!;
}

/**
 * Create a user with a fresh access token.
 * The token is returned once; only its SHA-256 hash is stored.
 */
export function createUser(name: string): { user: User; token: string } {
  if (!isValidUserName(name)) {
    throw new UserError('Ungültiger Name (erlaubt: Buchstaben, Ziffern, . _ @ + -, max. 64 Zeichen)');
  }
  if (name === LOCAL_USER_NAME) throw new UserError(`Der Name "${LOCAL_USER_NAME}" ist reserviert`);
  const existing = getUserByName(name);
  if (existing && !existing.revokedAt) throw new UserError(`Nutzer "${name}" existiert bereits`);

  const token = generateToken();
  const now = new Date().toISOString();
  if (existing) {
    // Re-activate a revoked user with a new token (keeps id and projects)
    db.prepare('UPDATE users SET token_hash = ?, revoked_at = NULL WHERE id = ?').run(hashToken(token), existing.id);
  } else {
    db.prepare('INSERT INTO users (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(
      nanoid(),
      name,
      hashToken(token),
      now,
    );
  }
  return { user: getUserByName(name)!, token };
}

/**
 * Proxy mode: get or create the user named by the trusted header.
 * Returns null for revoked users.
 */
export function ensureProxyUser(name: string): User | null {
  if (!isValidUserName(name) || name === LOCAL_USER_NAME) return null;
  const existing = getUserByName(name);
  if (existing) return existing.revokedAt ? null : existing;
  db.prepare('INSERT OR IGNORE INTO users (id, name, token_hash, created_at) VALUES (?, ?, NULL, ?)').run(
    nanoid(),
    name,
    new Date().toISOString(),
  );
  claimLegacyProjects('proxy');
  const user = getUserByName(name);
  return user && !user.revokedAt ? user : null;
}

export function getUserById(id: string): User | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

export function getUserByName(name: string): User | null {
  const row = db.prepare('SELECT * FROM users WHERE name = ?').get(name) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

/** All users except the implicit "local" user, oldest first */
export function listUsers(): User[] {
  const rows = db
    .prepare('SELECT * FROM users WHERE id != ? ORDER BY created_at ASC, rowid ASC')
    .all(LOCAL_USER_ID) as UserRow[];
  return rows.map(mapUser);
}

/** Revoke a user: token and sessions stop working immediately. Returns false if unknown or already revoked. */
export function revokeUser(name: string): boolean {
  const result = db
    .prepare('UPDATE users SET revoked_at = ?, token_hash = NULL WHERE name = ? AND id != ? AND revoked_at IS NULL')
    .run(new Date().toISOString(), name, LOCAL_USER_ID);
  return result.changes > 0;
}

/**
 * Find the active user for an access token.
 * Compares the hashes of all active users in constant time per entry, so the
 * response time does not depend on how much of a token matched.
 */
export function findUserByToken(token: string): User | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 256) return null;
  const candidate = Buffer.from(hashToken(token), 'hex');
  const rows = db
    .prepare('SELECT * FROM users WHERE token_hash IS NOT NULL AND revoked_at IS NULL')
    .all() as UserRow[];
  let match: UserRow | null = null;
  for (const row of rows) {
    const stored = Buffer.from(row.token_hash!, 'hex');
    if (stored.length === candidate.length && crypto.timingSafeEqual(stored, candidate) && !match) {
      match = row;
    }
  }
  return match ? mapUser(match) : null;
}

/**
 * Give projects without owner to their rightful owner (decision 8 in docs/cloud-sync.md):
 * - `none`: to the implicit user "local"
 * - `token`/`proxy`: to the first created (active) user — this includes projects that were
 *   created as "local" while the auth was off. Without any user nothing changes.
 * Idempotent; returns the number of reassigned projects.
 */
export function claimLegacyProjects(mode: AuthMode): number {
  if (mode === 'none') {
    ensureLocalUser();
    return db.prepare('UPDATE projects SET owner_id = ? WHERE owner_id IS NULL').run(LOCAL_USER_ID).changes;
  }
  const first = db
    .prepare(
      'SELECT id FROM users WHERE id != ? AND revoked_at IS NULL ORDER BY created_at ASC, rowid ASC LIMIT 1',
    )
    .get(LOCAL_USER_ID) as { id: string } | undefined;
  if (!first) return 0;
  return db
    .prepare('UPDATE projects SET owner_id = ? WHERE owner_id IS NULL OR owner_id = ?')
    .run(first.id, LOCAL_USER_ID).changes;
}
