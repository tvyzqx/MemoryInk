import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthConfig } from '../auth/config.js';
import * as users from '../services/user-service.js';

// ============================================
// Session routes (login / logout)
// ============================================
// none:  POST /session { userId } sets a display identity (data still belongs to "local")
// token: POST /session { token } checks the access token and starts a session
// proxy: the reverse proxy authenticates; POST /session is not used

interface LoginBody {
  token?: string;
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
            userId: { type: 'string', minLength: 1, maxLength: 64 },
            displayName: { type: 'string', maxLength: 128 },
          },
        },
      },
    },
    async (request, reply) => {
      const { token, userId, displayName } = request.body ?? {};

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

      // token
      if (!token) return reply.status(400).send({ error: 'token required' });
      const user = users.findUserByToken(token);
      if (!user) {
        request.log.warn({ ip: request.ip }, 'Login mit ungültigem Token');
        return reply.status(401).send({ error: 'Invalid token' });
      }
      // New session id on login (session fixation)
      await request.session.regenerate();
      request.session.userId = user.id;
      request.session.data = displayName ? { displayName } : {};
      await request.session.save();
      request.user = user;
      users.claimLegacyProjects(config.mode);
      return sessionInfo(config, request);
    },
  );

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
