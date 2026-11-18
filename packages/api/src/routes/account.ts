import type { FastifyInstance } from 'fastify';
import { currentUser } from '../plugins/auth.js';
import * as account from '../services/account-service.js';
import type { BlobStore } from '../storage/blob-store.js';
import type { BlobLocks } from '../storage/blob-locks.js';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ImportError, importAccountZip } from '../services/account-import.js';

// ============================================
// Account (stage 6): storage, ZIP export, delete cloud data
// ============================================

export interface AccountRoutesOptions {
  blobStore: BlobStore;
  previewDir: string;
  locks: BlobLocks;
  defaultQuotaBytes: number | null;
  /** Limits of the ZIP import (like the sync routes) */
  maxBlobBytes: number;
  maxDocumentBytes: number;
  /** Max. size of the uploaded ZIP (null: unlimited) */
  importMaxBytes: number | null;
}

const ZIP_TYPES = /^application\/(zip|x-zip-compressed|octet-stream)\s*(;.*)?$/i;

export async function accountRoutes(fastify: FastifyInstance, opts: AccountRoutesOptions) {
  fastify.get('/account', async (request) => {
    const user = currentUser(request);
    return {
      user: { name: user.name, createdAt: user.createdAt },
      storage: account.storageInfo(user.id, opts.defaultQuotaBytes),
      resetAt: account.dataResetAt(user.id),
    };
  });

  // All data as a ZIP (streamed; a top-level navigation from the web app sends the cookie)
  fastify.get('/account/export', async (request, reply) => {
    const user = currentUser(request);
    const date = new Date().toISOString().slice(0, 10);
    const filename = `memoryink-${account.safeName(user.name, 'konto')}-${date}.zip`;
    const stream = account.accountZip(user.id, opts.blobStore, opts.defaultQuotaBytes);
    stream.on('error', (err) => request.log.error({ err }, 'Konto-Export abgebrochen'));
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.@+-]/g, '_')}"`);
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(stream);
  });

  // „Cloud-Daten löschen“: projects, images and previews of the account; the account stays
  fastify.delete<{ Body: { confirm?: unknown } | undefined }>('/account/data', async (request, reply) => {
    const user = currentUser(request);
    if (request.body?.confirm !== user.name) {
      return reply.status(400).send({
        error: 'confirmation_required',
        message: 'Zur Bestätigung den Nutzernamen als { confirm } senden.',
      });
    }
    const result = await account.deleteAccountData(user.id, opts);
    request.log.info({ user: user.name, ...result }, 'Cloud-Daten eines Kontos gelöscht');
    return { projects: result.projects, blobs: result.blobs, bytes: result.bytes, resetAt: account.dataResetAt(user.id) };
  });

  // ZIP bodies are streamed into a temp file by the import route
  fastify.addContentTypeParser(ZIP_TYPES, (_request, payload, done) => done(null, payload));

  /** Users with an import running (one at a time per account) */
  const running = new Set<string>();

  // Restore an account export (ZIP): projects and originals; existing projects stay as they are
  fastify.post('/account/import', async (request, reply) => {
    const user = currentUser(request);
    const body = request.body as NodeJS.ReadableStream | undefined;
    if (!body || typeof body.pipe !== 'function') {
      return reply.status(415).send({ error: 'Unsupported Media Type', message: 'ZIP-Datei als application/zip senden.' });
    }
    const limit = opts.importMaxBytes;
    const declared = Number(request.headers['content-length']);
    if (limit !== null && Number.isFinite(declared) && declared > limit) {
      request.raw.resume();
      return reply.status(413).send({ error: 'Payload Too Large', message: `Höchstens ${limit} Bytes (IMPORT_MAX_BYTES).` });
    }
    if (running.has(user.id)) {
      request.raw.resume();
      return reply.status(409).send({ error: 'import_running', message: 'Für dieses Konto läuft bereits ein Import.' });
    }
    running.add(user.id);
    const temp = await opts.blobStore.tempPath();
    try {
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (limit !== null && size > limit) cb(Object.assign(new Error('too large'), { tooLarge: true }));
          else cb(null, chunk);
        },
      });
      try {
        await pipeline(body, meter, fs.createWriteStream(temp));
      } catch (err) {
        request.raw.resume();
        if ((err as { tooLarge?: boolean }).tooLarge) {
          return reply.status(413).send({ error: 'Payload Too Large', message: `Höchstens ${limit} Bytes (IMPORT_MAX_BYTES).` });
        }
        return reply.status(400).send({ error: 'Bad Request', message: 'Upload abgebrochen.' });
      }
      try {
        const report = await importAccountZip(user.id, temp, {
          blobStore: opts.blobStore,
          locks: opts.locks,
          defaultQuotaBytes: opts.defaultQuotaBytes,
          enforceQuota: true,
          maxBlobBytes: opts.maxBlobBytes,
          maxDocumentBytes: opts.maxDocumentBytes,
        });
        request.log.info(
          { user: user.name, projects: report.projects.length, images: report.images },
          'Konto-Export importiert',
        );
        return report;
      } catch (err) {
        if (err instanceof ImportError) {
          const status = err.code === 'quota_exceeded' ? 507 : 400;
          return reply.status(status).send({ error: err.code, message: err.message, ...err.extra });
        }
        throw err;
      }
    } finally {
      running.delete(user.id);
      await fsp.rm(temp, { force: true });
    }
  });
}
