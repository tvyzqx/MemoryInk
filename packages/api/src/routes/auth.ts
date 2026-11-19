import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthConfig } from '../auth/config.js';
import * as users from '../services/user-service.js';
import { consumeLoginLink, createLoginLink } from '../services/login-links.js';

// ============================================
// Session routes (login / logout)
// ============================================
// none:  POST /session { userId } sets a display identity (data still belongs to "local")
// token: POST /session { token } checks the access token and starts a session
// proxy: the reverse proxy authenticates; POST /session is not used

interface LoginBody {
  token?: string;
  /** Code of a one-time login link (instead of the token) */
  link?: string;
  userId?: string;
  displayName?: string;
}

export interface AuthRoutesOptions {
  auth: AuthConfig;
}

function sessionInfo(config: AuthConfig, request: FastifyRequest) {
  const user = request.user;
  if (config.mode === 'none') {
    return {
      authMode: config.mode,
      authenticated: true,
      userId: request.session.userId ?? users.LOCAL_USER_ID,
      user: user ? { id: user.id, name: user.name } : null,
      data: request.session.data ?? {},
    };
  }
  if (!user) return { authMode: config.mode, authenticated: false };
  return {
    authMode: config.mode,
    authenticated: true,
    userId: user.id,
    user: { id: user.id, name: user.name },
    data: request.session.data ?? {},
  };
}

export async function authRoutes(fastify: FastifyInstance, opts: AuthRoutesOptions) {
  const config = opts.auth;

  // GET /session — current identity and the auth mode of the server
  fastify.get('/session', async (request) => sessionInfo(config, request));

  // POST /session — log in
  fastify.post<{ Body: LoginBody }>(
    '/session',
    {
      config: { rateLimit: { max: config.loginRateLimit, timeWindow: '1 minute' } },
      schema: {
        body: {
          type: 'object',
          properties: {
            token: { type: 'string', minLength: 1, maxLength: 256 },
            link: { type: 'string', minLength: 1, maxLength: 128 },
            userId: { type: 'string', minLength: 1, maxLength: 64 },
            displayName: { type: 'string', maxLength: 128 },
          },
        },
      },
    },
    async (request, reply) => {
      const { token, link, userId, displayName } = request.body ?? {};

      if (config.mode === 'proxy') {
        return reply.status(400).send({
          error: 'Login via proxy',
          message: 'Die Anmeldung erfolgt über den Reverse-Proxy.',
          authMode: config.mode,
        });
      }

      if (config.mode === 'none') {
        if (!userId) return reply.status(400).send({ error: 'userId required' });
        request.session.userId = userId;
        request.session.data = { ...request.session.data, ...(displayName ? { displayName } : {}) };
        await request.session.save();
        return { authenticated: true, userId, authMode: config.mode };
      }

      // token or one-time login link
      if (!token && !link) return reply.status(400).send({ error: 'token required' });
      let user: users.User | null;
      if (link) {
        const linkUserId = consumeLoginLink(link);
        const found = linkUserId ? users.getUserById(linkUserId) : null;
        user = found && !found.revokedAt && found.id !== users.LOCAL_USER_ID ? found : null;
        if (!user) {
          request.log.warn({ ip: request.ip }, 'Login mit ungültigem oder abgelaufenem Anmeldelink');
          return reply.status(401).send({ error: 'Invalid link' });
        }
      } else {
        user = users.findUserByToken(token!);
        if (!user) {
          request.log.warn({ ip: request.ip }, 'Login mit ungültigem Token');
          return reply.status(401).send({ error: 'Invalid token' });
        }
      }
      // New session id on login (session fixation)
      await request.session.regenerate();
      request.session.userId = user.id;
      request.session.data = displayName ? { displayName } : {};
      await request.session.save();
      request.user = user;
      users.adoptLocalData(config.mode);
      return sessionInfo(config, request);
    },
  );

  // POST /session/link — one-time login link for another device (token mode, logged in)
  fastify.post('/session/link', async (request, reply) => {
    if (config.mode !== 'token') {
      return reply.status(400).send({ error: 'not_supported', message: 'Anmeldelinks gibt es nur mit Zugangs-Token.' });
    }
    if (!request.user) return reply.code(401).send({ error: 'Not authenticated' });
    const result = createLoginLink(request.user.id);
    request.log.info({ user: request.user.name }, 'Anmeldelink erstellt');
    reply.header('Cache-Control', 'no-store');
    return result;
  });

  // PATCH /session — update arbitrary session data
  fastify.patch<{ Body: Record<string, unknown> }>('/session', async (request, reply) => {
    if (!request.user) return reply.code(401).send({ error: 'Not authenticated' });
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    request.session.data = { ...request.session.data, ...body };
    await request.session.save();
    return reply.send({ ok: true });
  });

  // DELETE /session — log out
  fastify.delete('/session', async (request, reply) => {
    await request.session.destroy();
    return reply.send({ ok: true });
  });
}
