import type { FastifyInstance } from 'fastify';

// ============================================
// Session Auth Routes
// ============================================
// These provide lightweight session-based "identity" without a full user DB.
// A client can set a display name / user ID that persists across requests.

interface SetUserBody {
  userId: string;
  displayName?: string;
}

export async function authRoutes(fastify: FastifyInstance) {
  // GET /session — return current session info
  fastify.get('/session', async (request, reply) => {
    const session = request.session;
    if (!session.userId) {
      return reply.code(200).send({ authenticated: false });
    }
    return reply.send({
      authenticated: true,
      userId: session.userId,
      data: session.data ?? {},
    });
  });

  // POST /session — create / update session identity
  fastify.post<{ Body: SetUserBody }>('/session', {
    schema: {
      body: {
        type: 'object',
        required: ['userId'],
        properties: {
          userId: { type: 'string', minLength: 1, maxLength: 64 },
          displayName: { type: 'string', maxLength: 128 },
        },
      },
    },
  }, async (request, reply) => {
    const { userId, displayName } = request.body;
    request.session.userId = userId;
    request.session.data = {
      ...request.session.data,
      ...(displayName ? { displayName } : {}),
    };
    await request.session.save();
    return reply.send({ authenticated: true, userId });
  });

  // PATCH /session — update arbitrary session data
  fastify.patch<{ Body: Record<string, unknown> }>('/session', async (request, reply) => {
    if (!request.session.userId) {
      return reply.code(401).send({ error: 'Not authenticated' });
    }
    request.session.data = {
      ...request.session.data,
      ...request.body,
    };
    await request.session.save();
    return reply.send({ ok: true });
  });

  // DELETE /session — destroy session (logout)
  fastify.delete('/session', async (request, reply) => {
    await request.session.destroy();
    return reply.send({ ok: true });
  });
}
