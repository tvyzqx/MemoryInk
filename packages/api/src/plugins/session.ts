import type { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifySession, { type SessionStore } from '@fastify/session';
import { db } from '../db/schema.js';

// ============================================
// Session Plugin
// ============================================

declare module '@fastify/session' {
  interface FastifySessionObject {
    userId?: string;
    data?: Record<string, unknown>;
  }
}

export interface SessionConfig {
  secret: string;
  cookieName?: string;
  /** `auto`: Secure only for requests that came in via HTTPS */
  secure?: boolean | 'auto';
  maxAge?: number; // seconds
}

type Callback = (err?: unknown) => void;

/**
 * Persistent session store in SQLite (table `sessions`), so a restart of the
 * API does not log everybody out. Expired sessions are removed lazily on read
 * and periodically.
 */
export class SqliteSessionStore implements SessionStore {
  private readonly getStmt = db.prepare('SELECT data, expires_at FROM sessions WHERE sid = ?');
  private readonly setStmt = db.prepare(
    'INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at',
  );
  private readonly delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
  private readonly pruneStmt = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  constructor(private readonly defaultMaxAgeMs: number) {}

  get(sid: string, callback: Parameters<SessionStore['get']>[1]): void {
    try {
      const row = this.getStmt.get(sid) as { data: string; expires_at: number } | undefined;
      if (!row) return callback(null, null);
      if (row.expires_at <= Date.now()) {
        this.delStmt.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.data));
    } catch (err) {
      callback(err);
    }
  }

  set(sid: string, session: Parameters<SessionStore['set']>[1], callback: Callback): void {
    try {
      const expires = session.cookie?.expires ? new Date(session.cookie.expires).getTime() : NaN;
      const expiresAt = Number.isFinite(expires) ? expires : Date.now() + this.defaultMaxAgeMs;
      this.setStmt.run(sid, JSON.stringify(session), expiresAt);
      callback();
    } catch (err) {
      callback(err);
    }
  }

  destroy(sid: string, callback: Callback): void {
    try {
      this.delStmt.run(sid);
      callback();
    } catch (err) {
      callback(err);
    }
  }

  /** Remove expired sessions; returns the number of deleted rows */
  prune(): number {
    return this.pruneStmt.run(Date.now()).changes;
  }
}

/** Delete all sessions of a user (e.g. after revoking them) */
export function destroyUserSessions(userId: string): number {
  return db.prepare(`DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?`).run(userId).changes;
}

/**
 * Register cookie + session plugins on the Fastify instance.
 * Cookie: HttpOnly, SameSite=Lax, Secure per config.
 */
export async function registerSession(fastify: FastifyInstance, config: SessionConfig): Promise<void> {
  const maxAgeMs = (config.maxAge ?? 365 * 24 * 60 * 60) * 1000; // default 1 year, extended on every request (rolling)
  const store = new SqliteSessionStore(maxAgeMs);
  store.prune();
  const timer = setInterval(() => store.prune(), 60 * 60 * 1000);
  timer.unref();
  fastify.addHook('onClose', async () => clearInterval(timer));

  await fastify.register(fastifyCookie);

  await fastify.register(fastifySession, {
    cookieName: config.cookieName ?? 'memoryink.sid',
    secret: config.secret,
    store,
    cookie: {
      secure: config.secure ?? 'auto',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: maxAgeMs,
    },
    saveUninitialized: false,
  });
}
