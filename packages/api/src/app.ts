import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

import { projectRoutes } from './routes/projects.js';
import { uploadRoutes } from './routes/upload.js';
import { exportRoutes } from './routes/export.js';
import { immichRoutes } from './routes/immich.js';
import { googlePhotosRoutes } from './routes/google-photos.js';
import { authRoutes } from './routes/auth.js';
import { syncRoutes } from './routes/sync.js';
import { FsBlobStore, type BlobStore } from './storage/blob-store.js';
import { ImageDerivatives, resolveHeicConverter, type HeicConverter } from './services/image-derivatives.js';
import { registerSession } from './plugins/session.js';
import { setupAuth } from './plugins/auth.js';
import { isAllowedOrigin, parseAuthConfig, type AuthConfig } from './auth/config.js';

export interface AppOptions {
  auth?: AuthConfig;
  sessionSecret?: string;
  logger?: FastifyServerOptions['logger'];
  uploadDir?: string;
  /** Storage for sync blobs (default: FsBlobStore in BLOB_DIR or DATA_DIR/blobs) */
  blobStore?: BlobStore;
  /** Max. size of one sync blob in bytes (default: BLOB_MAX_BYTES or 50 MB) */
  maxBlobBytes?: number;
  /** Max. size of a synced project document (default: SYNC_DOC_MAX_BYTES or 2 MB) */
  maxDocumentBytes?: number;
  /** Cache for previews and converted HEIC (default: PREVIEW_DIR or DATA_DIR/previews) */
  previewDir?: string;
  /** HEIC converter (default: resolved from HEIC_CONVERTER); null disables the conversion */
  heicConverter?: HeicConverter | null;
}

/** Build the API server (without listening) — used by index.ts and the tests */
export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const auth = options.auth ?? parseAuthConfig();
  const uploadDir = options.uploadDir ?? process.env.UPLOAD_DIR ?? './data/uploads';
  const blobStore =
    options.blobStore ??
    new FsBlobStore(process.env.BLOB_DIR || path.join(process.env.DATA_DIR || './data', 'blobs'));
  const maxBlobBytes = options.maxBlobBytes ?? (Number(process.env.BLOB_MAX_BYTES) || 50 * 1024 * 1024);
  const maxDocumentBytes =
    options.maxDocumentBytes ?? (Number(process.env.SYNC_DOC_MAX_BYTES) || 2 * 1024 * 1024);

  const heicConverter =
    options.heicConverter !== undefined ? options.heicConverter : await resolveHeicConverter();
  const derivatives = new ImageDerivatives({
    blobStore,
    cacheDir:
      options.previewDir ?? (process.env.PREVIEW_DIR || path.join(process.env.DATA_DIR || './data', 'previews')),
    heicConverter,
  });

  const fastify = Fastify({
    logger: options.logger ?? false,
    // X-Forwarded-* (client IP for the rate limit, protocol for Secure cookies) only from trusted proxies
    trustProxy: auth.trustedProxies.length > 0 ? auth.trustedProxies : false,
  });

  // CORS: only the configured frontend origins (credentials: cookies)
  await fastify.register(cors, {
    origin: (origin, cb) => cb(null, origin ? isAllowedOrigin(auth, origin) : false),
    credentials: true,
  });

  await fastify.register(rateLimit, { global: false });

  // Session (must be registered before the auth hook and the routes)
  await registerSession(fastify, {
    secret: options.sessionSecret ?? crypto.randomBytes(32).toString('hex'),
    secure: auth.cookieSecure,
  });

  setupAuth(fastify, auth);

  await fastify.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50MB max file size
      files: 100, // Max 100 files per request
    },
  });

  // Only provides reply.sendFile — uploads and exports are served by validated routes
  await fastify.register(staticFiles, {
    root: path.resolve(uploadDir),
    serve: false,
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
      authMode: auth.mode,
      endpoints: {
        health: 'GET /health',
        session: {
          info: 'GET /session',
          login: 'POST /session { token }',
          logout: 'DELETE /session',
        },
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
          image: 'GET /uploads/:filename',
          export: 'POST /projects/:id/export',
        },
        sync: {
          missingBlobs: 'POST /sync/blobs/missing { sha256: string[] }',
          uploadBlob: 'PUT /sync/blobs/:sha256 (raw image, Content-Type image/*)',
          getBlob: 'GET /sync/blobs/:sha256',
          preview: 'GET /sync/blobs/:sha256/preview?w=256|512|1024|2048 (WebP)',
          listProjects: 'GET /sync/projects?since=<ISO>',
          getProject: 'GET /sync/projects/:id (ETag = revision)',
          putProject: 'PUT /sync/projects/:id { document, baseRevision } (If-Match)',
          deleteProject: 'DELETE /sync/projects/:id (If-Match)',
        },
        export: {
          presets: 'GET /export/presets',
          temporary: 'POST /export (multipart: project, settings, templates, images)',
          download: 'GET /tmp-exports/:sessionId/:filename',
        },
      },
    };
  });

  await fastify.register(authRoutes, { auth });
  await fastify.register(projectRoutes);
  await fastify.register(uploadRoutes);
  await fastify.register(exportRoutes, { derivatives });
  await fastify.register(immichRoutes);
  await fastify.register(googlePhotosRoutes);
  await fastify.register(syncRoutes, { blobStore, maxBlobBytes, maxDocumentBytes, derivatives });
  if (!heicConverter) fastify.log.warn('Kein HEIC-Konverter gefunden (HEIC_CONVERTER): HEIC-Bilder ohne Vorschau und Export.');
  else fastify.log.info(`HEIC-Konverter: ${heicConverter.name}`);

  return fastify;
}
