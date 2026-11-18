import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import staticFiles from '@fastify/static';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';

import { projectRoutes } from './routes/projects.js';
import { uploadRoutes } from './routes/upload.js';
import { exportRoutes } from './routes/export.js';
import { immichRoutes } from './routes/immich.js';
import { googlePhotosRoutes } from './routes/google-photos.js';
import { authRoutes } from './routes/auth.js';
import { registerSession } from './plugins/session.js';
import { closeDb } from './db/schema.js';
import { closeBrowser } from '@memoryink/pdf-exporter';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const HOST = process.env.HOST || '0.0.0.0';
const PORT = parseInt(process.env.PORT || '3001', 10);
const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads';
// Session secret: use env var in production, generate a random one for dev
const SESSION_SECRET =
  process.env.SESSION_SECRET ?? crypto.randomBytes(32).toString('hex');

const fastify = Fastify({
  logger: {
    level: 'info',
    transport: {
      target: 'pino-pretty',
      options: {
        translateTime: 'HH:MM:ss Z',
        ignore: 'pid,hostname',
      },
    },
  },
});

// Plugins
await fastify.register(cors, {
  origin: true, // Allow all origins in development
  credentials: true,
});

// Session (must be registered before routes)
await registerSession(fastify, {
  secret: SESSION_SECRET,
  secure: process.env.NODE_ENV === 'production',
});

await fastify.register(multipart, {
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB max file size
    files: 100, // Max 100 files per request
  },
});

// Serve uploaded files (also provides reply.sendFile for the export downloads,
// which are served by dedicated, validated routes in routes/export.ts)
await fastify.register(staticFiles, {
  root: path.resolve(UPLOAD_DIR),
  prefix: '/uploads/',
  decorateReply: true,
});

// Health check
fastify.get('/health', async () => {
  return { status: 'ok', timestamp: new Date().toISOString() };
});

// API info
fastify.get('/', async () => {
  return {
    name: 'MemoryInk API',
    version: '0.1.0',
    endpoints: {
      health: 'GET /health',
      projects: {
        list: 'GET /projects',
        get: 'GET /projects/:id',
        create: 'POST /projects',
        update: 'PATCH /projects/:id',
        delete: 'DELETE /projects/:id',
        addPage: 'POST /projects/:id/pages',
        updatePage: 'PATCH /projects/:id/pages/:pageId',
        deletePage: 'DELETE /projects/:id/pages/:pageId',
        updateCover: 'PATCH /projects/:id/cover',
        putBackCover: 'PUT /projects/:id/back-cover',
        deleteBackCover: 'DELETE /projects/:id/back-cover',
        upload: 'POST /projects/:id/upload',
        export: 'POST /projects/:id/export',
      },
      export: {
        presets: 'GET /export/presets',
        temporary: 'POST /export (multipart: project, settings, templates, images)',
        download: 'GET /tmp-exports/:sessionId/:filename',
      },
    },
  };
});

// Register routes
await fastify.register(authRoutes);
await fastify.register(projectRoutes);
await fastify.register(uploadRoutes);
await fastify.register(exportRoutes);
await fastify.register(immichRoutes);
await fastify.register(googlePhotosRoutes);

// Graceful shutdown
const shutdown = async () => {
  fastify.log.info('Shutting down...');
  closeDb();
  await closeBrowser();
  await fastify.close();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Start server
try {
  await fastify.listen({ port: PORT, host: HOST });
  console.log(`
╔═══════════════════════════════════════════════════════╗
║                   MemoryInk API                       ║
╠═══════════════════════════════════════════════════════╣
║  Server running at http://${HOST}:${PORT}               ║
║                                                       ║
║  Endpoints:                                           ║
║    GET  /health              Health check             ║
║    GET  /projects            List projects            ║
║    POST /projects            Create project           ║
║    GET  /projects/:id        Get project              ║
║    POST /projects/:id/upload Upload images            ║
║    POST /projects/:id/export Export to PDF            ║
╚═══════════════════════════════════════════════════════╝
  `);
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
