import type { FastifyContextConfig, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthConfig } from '../auth/config.js';
import * as users from '../services/user-service.js';
import { isProjectOwner } from '../services/project-service.js';
import { isSynced } from '../services/document-service.js';

// ============================================
// Authentication, CSRF and project ownership
// ============================================

declare module 'fastify' {
  interface FastifyInstance {
    /** Auth configuration of the server (set by setupAuth) */
    authConfig: AuthConfig;
  }
  interface FastifyRequest {
    /** Authenticated user (always set in `none` mode: the implicit user "local") */
    user: users.User | null;
    /** How the user was authenticated */
    authVia: 'none' | 'bearer' | 'session' | 'proxy' | null;
  }
}

/** Header that must accompany state-changing requests from the browser (CSRF protection) */
export const CSRF_HEADER = 'x-memoryink-client';
export const CSRF_VALUE = 'web';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Routes reachable without a user (method + route pattern) */
const PUBLIC_ROUTES = new Set([
  'GET /health',
  'HEAD /health',
  'GET /',
  'HEAD /',
  'GET /export/presets',
  // Own check: METRICS_TOKEN or loopback (routes/ops.ts)
  'GET /metrics',
  'HEAD /metrics',
  'HEAD /export/presets',
  'GET /session',
  'POST /session',
  'DELETE /session',
  // OAuth redirect in a popup: the user comes from the single-use `state` (routes/google-photos.ts)
  'GET /api/google-photos/callback',
  'HEAD /api/google-photos/callback',
]);

export function isPublicRoute(method: string, url: string | undefined): boolean {
  return url !== undefined && PUBLIC_ROUTES.has(`${method} ${url}`);
}

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1]! : null;
}

function resolveUser(fastify: FastifyInstance, config: AuthConfig, request: FastifyRequest): void {
  request.user = null;
  request.authVia = null;

  if (config.mode === 'none') {
    request.user = localUser();
    request.authVia = 'none';
    return;
  }

  if (config.mode === 'token') {
    const token = bearerToken(request);
    if (token !== null) {
      // An invalid bearer token never falls back to the cookie
      const user = users.findUserByToken(token);
      if (user) {
        request.user = user;
        request.authVia = 'bearer';
      }
      return;
    }
    const userId = request.session?.userId;
    if (userId) {
      const user = users.getUserById(userId);
      if (user && !user.revokedAt && user.id !== users.LOCAL_USER_ID) {
        request.user = user;
        request.authVia = 'session';
      } else {
        // Revoked or deleted meanwhile
        request.session.userId = undefined;
      }
    }
    return;
  }

  // proxy: trust the header only from the configured proxies (direct peer address)
  const raw = request.headers[config.proxyHeader];
  if (typeof raw !== 'string' || raw.trim() === '') return;
  const peer = request.socket.remoteAddress;
  if (!config.isTrustedProxy(peer)) {
    fastify.log.warn({ peer }, `Auth-Header ${config.proxyHeader} von nicht vertrauenswürdiger Adresse ignoriert`);
    return;
  }
  const user = users.ensureProxyUser(raw.trim());
  if (user) {
    request.user = user;
    request.authVia = 'proxy';
  }
}

let cachedLocalUser: users.User | null = null;
function localUser(): users.User {
  cachedLocalUser ??= users.ensureLocalUser();
  return cachedLocalUser;
}

/** Route patterns whose `:id` parameter is a project id that must belong to the user */
function projectIdParam(url: string | undefined, params: unknown): string | null {
  if (!url) return null;
  if (url === '/projects/:id' || url.startsWith('/projects/:id/') || url === '/exports/:id/:filename') {
    const id = (params as { id?: unknown })?.id;
    return typeof id === 'string' ? id : '';
  }
  return null;
}

async function authHook(fastify: FastifyInstance, config: AuthConfig, request: FastifyRequest, reply: FastifyReply) {
  if (request.method === 'OPTIONS') return; // CORS preflight

  resolveUser(fastify, config, request);

  // CSRF: browsers can send cookies (ours or the proxy's) cross-site, but not custom headers
  // without a CORS preflight. Requests with a bearer token are not affected.
  if (
    config.mode !== 'none' &&
    !SAFE_METHODS.has(request.method) &&
    request.authVia !== 'bearer' &&
    request.headers[CSRF_HEADER] !== CSRF_VALUE
  ) {
    return reply.status(403).send({ error: 'Missing CSRF header', message: `Header ${CSRF_HEADER}: ${CSRF_VALUE} fehlt` });
  }

  const url = request.routeOptions.url;
  if (url === undefined || isPublicRoute(request.method, url)) return; // 404 handler or public

  if (!request.user) {
    return reply.status(401).send({ error: 'Not authenticated', authMode: config.mode });
  }

  const projectId = projectIdParam(url, request.params);
  if (projectId !== null && !isProjectOwner(projectId, request.user.id)) {
    return reply.status(404).send({ error: 'Project not found' });
  }

  // Decision 10: the fine-grained write routes are deprecated and refused for synced projects
  // (one write path with revision checks). The server-side export only reads.
  if (isProjectWrite(request.method, url)) {
    reply.header('Deprecation', 'true');
    if (projectId && isSynced(projectId)) {
      return reply.status(409).send({
        error: 'Project is synced',
        message: 'Dieses Projekt wird über /sync/projects/:id bearbeitet.',
      });
    }
  }
}

/** State-changing fine-grained project routes (everything under /projects except reads and the export) */
function isProjectWrite(method: string, url: string): boolean {
  if (SAFE_METHODS.has(method)) return false;
  if (url === '/projects/:id/export') return false;
  return url === '/projects' || url === '/projects/:id' || url.startsWith('/projects/:id/');
}

/**
 * Install the auth hook on the root instance (not encapsulated: it must run for all routes).
 * Call before registering the routes.
 */
export function setupAuth(fastify: FastifyInstance, config: AuthConfig): void {
  cachedLocalUser = null;
  fastify.decorate('authConfig', config);
  fastify.decorateRequest('user', null);
  fastify.decorateRequest('authVia', null);
  fastify.addHook('onRequest', (request, reply) => authHook(fastify, config, request, reply));

  const claimed = users.claimLegacyProjects(config.mode);
  if (claimed > 0) fastify.log.info(`${claimed} Projekt(e) ohne Besitzer zugeordnet`);
  if (config.mode === 'none') {
    fastify.log.warn(
      'MEMORYINK_AUTH=none: Die API ist ohne Anmeldung erreichbar (alle Anfragen laufen als Nutzer "local"). ' +
        'Für den Betrieb im Netz MEMORYINK_AUTH=token oder proxy setzen.',
    );
  }
}

/** The authenticated user of a protected route (the hook guarantees it is set) */
export function currentUser(request: FastifyRequest): users.User {
  if (!request.user) throw new Error('requireUser: no user on a protected route');
  return request.user;
}

/**
 * Route config for upload-like routes (images, temporary exports): limited per user and minute
 * (UPLOAD_RATE_LIMIT). Runs after the auth hook, so the user is known; falls back to the IP.
 */
export function uploadRateLimit(fastify: FastifyInstance): FastifyContextConfig {
  // Routes registered standalone (tests) without setupAuth: no limit
  if (!fastify.hasDecorator('authConfig')) return {};
  return {
    rateLimit: {
      max: fastify.authConfig.uploadRateLimit,
      timeWindow: '1 minute',
      keyGenerator: (request: FastifyRequest) => (request.user ? `user:${request.user.id}` : `ip:${request.ip}`),
    },
  };
}
