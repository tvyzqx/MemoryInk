import type { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';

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
  secure?: boolean;
  maxAge?: number; // seconds
}

/**
 * Register cookie + session plugins on the Fastify instance.
 *
 * Sessions are stored in-memory (suitable for single-instance dev/prod).
 * In a multi-instance environment, replace with a persistent session store.
 */
export async function registerSession(
  fastify: FastifyInstance,
  config: SessionConfig
): Promise<void> {
  await fastify.register(fastifyCookie);

  await fastify.register(fastifySession, {
    cookieName: config.cookieName ?? 'memoryink.sid',
    secret: config.secret,
    cookie: {
      secure: config.secure ?? false,
      httpOnly: true,
      sameSite: 'lax',
      maxAge: (config.maxAge ?? 7 * 24 * 60 * 60) * 1000, // default 7 days
    },
    saveUninitialized: false,
  });
}
