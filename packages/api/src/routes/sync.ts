import type { FastifyInstance, FastifyReply } from 'fastify';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { currentUser, uploadRateLimit } from '../plugins/auth.js';
import { SHA256_HEX, type BlobStore } from '../storage/blob-store.js';
import * as blobs from '../services/blob-service.js';
import * as documents from '../services/document-service.js';
import { previewWidth, UnsupportedImageError, type ImageDerivatives } from '../services/image-derivatives.js';
import * as account from '../services/account-service.js';
import * as libraries from '../services/library-service.js';
import { BlobLocks } from '../storage/blob-locks.js';
import { BLOB_MIME_TYPES, inspectImage, InvalidImageError } from '../services/image-inspect.js';

// ============================================
// Sync API — stage 2: content-addressed image blobs
// ============================================
// Authentication, CSRF and the 401 for anonymous requests come from the auth hook (plugins/auth.ts).

export interface SyncRoutesOptions {
  blobStore: BlobStore;
  /** Max. size of one blob in bytes */
  maxBlobBytes: number;
  /** Max. size of a project document request in bytes (default 2 MB) */
  maxDocumentBytes?: number;
  /** Previews and HEIC conversion (stage 5) */
  derivatives: ImageDerivatives;
  /** Shared with the cleanup job (stage 6) */
  locks?: BlobLocks;
  /** Default quota per account in bytes (null: unlimited) */
  defaultQuotaBytes?: number | null;
  /** Counter for /metrics */
  counters?: { quotaExceeded: number };
}

/** Parse `If-Match` / `If-None-Match` with a single revision ("3", W/"3" or 3) */
export function parseRevisionHeader(value: string | string[] | undefined): number | null {
  if (typeof value !== 'string') return null;
  const m = /^\s*(?:W\/)?"?(\d{1,15})"?\s*$/.exec(value);
  return m ? Number(m[1]) : null;
}

const MAX_MISSING_QUERY = 1000;

function mediaType(header: string | undefined): string {
  return (header ?? '').split(';', 1)[0]!.trim().toLowerCase();
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

function sendError(reply: FastifyReply, err: HttpError) {
  const extra = (err as HttpError & { extra?: Record<string, unknown> }).extra;
  return reply.status(err.statusCode).send({ error: err.error, message: err.message, ...extra });
}

export async function syncRoutes(fastify: FastifyInstance, opts: SyncRoutesOptions) {
  const { blobStore, maxBlobBytes, derivatives } = opts;
  const maxDocumentBytes = opts.maxDocumentBytes ?? 2 * 1024 * 1024;
  const locks = opts.locks ?? new BlobLocks();
  const defaultQuota = opts.defaultQuotaBytes ?? null;

  /** 507 when the blob would exceed the quota (only counts blobs new for the user) */
  const quotaError = (userId: string, sha256: string, size: number): HttpError | null => {
    if (blobs.getBlob(userId, sha256)) return null;
    const check = account.checkQuota(userId, size, defaultQuota);
    if (check.ok) return null;
    if (opts.counters) opts.counters.quotaExceeded++;
    return Object.assign(
      new HttpError(507, 'quota_exceeded', `Der Cloud-Speicher ist voll (${check.usedBytes} von ${check.quotaBytes} Bytes belegt).`),
      { extra: { usedBytes: check.usedBytes, quotaBytes: check.quotaBytes } },
    );
  };

  // ============================================
  // Project documents (stage 3)
  // ============================================

  // GET /sync/projects?since=<ISO> — own synced projects changed since, including tombstones
  fastify.get<{ Querystring: { since?: string } }>('/sync/projects', async (request, reply) => {
    const user = currentUser(request);
    const since = request.query.since;
    if (since !== undefined && Number.isNaN(Date.parse(since))) {
      return reply.status(400).send({ error: 'Bad Request', message: 'since muss ein ISO-Zeitpunkt sein.' });
    }
    const serverTime = new Date().toISOString();
    const iso = since === undefined ? undefined : new Date(since).toISOString();
    return { projects: documents.listDocuments(user.id, iso), serverTime, resetAt: account.dataResetAt(user.id) };
  });

  // GET /sync/projects/:id — current document with its revision as ETag
  fastify.get<{ Params: { id: string }; Querystring: { conflictsAfter?: string } }>('/sync/projects/:id', async (request, reply) => {
    const user = currentUser(request);
    const result = documents.CLIENT_ID.test(request.params.id)
      ? documents.getDocument(user.id, request.params.id)
      : ({ kind: 'not_found' } as const);
    if (result.kind === 'not_found') {
      return reply.status(404).send({ error: 'Project not found', resetAt: account.dataResetAt(user.id) });
    }
    if (result.kind === 'deleted') {
      return reply.status(410).send({ error: 'Gone', deleted: true, revision: result.revision });
    }
    const { doc } = result;
    reply.header('ETag', `"${doc.revision}"`);
    reply.header('Cache-Control', 'private, no-cache');
    if (parseRevisionHeader(request.headers['if-none-match']) === doc.revision) {
      return reply.status(304).send();
    }
    // Units overwritten by merges of other devices (the client passes the newest id it knows)
    const after = Number(request.query.conflictsAfter);
    return { ...doc, conflicts: documents.listConflicts(doc.id, Number.isSafeInteger(after) && after > 0 ? after : 0) };
  });

  // PUT /sync/projects/:id — write a new revision (fast-forward only)
  fastify.put<{
    Params: { id: string };
    Body: { document?: unknown; baseRevision?: unknown; deviceId?: unknown; overwritten?: unknown };
  }>(
    '/sync/projects/:id',
    // Room for the overwritten units next to the document (its own size is checked below)
    { bodyLimit: maxDocumentBytes + documents.CONFLICTS_PER_PROJECT * documents.MAX_CONFLICT_BYTES },
    async (request, reply) => {
      const user = currentUser(request);
      const { id } = request.params;
      if (!documents.CLIENT_ID.test(id)) {
        return reply.status(400).send({ error: 'Bad Request', message: 'Ungültige Projekt-ID.' });
      }
      const body = request.body;
      if (!body || typeof body !== 'object') {
        return reply.status(400).send({ error: 'Bad Request', message: 'JSON-Body { document, baseRevision } erwartet.' });
      }
      const ifMatch = parseRevisionHeader(request.headers['if-match']);
      let baseRevision: number | null =
        typeof body.baseRevision === 'number' && Number.isInteger(body.baseRevision) && body.baseRevision >= 0
          ? body.baseRevision
          : null;
      if (body.baseRevision !== undefined && baseRevision === null) {
        return reply.status(400).send({ error: 'Bad Request', message: 'baseRevision ungültig.' });
      }
      if (ifMatch !== null && baseRevision !== null && ifMatch !== baseRevision) {
        return reply.status(400).send({ error: 'Bad Request', message: 'If-Match und baseRevision widersprechen sich.' });
      }
      baseRevision ??= ifMatch;
      if (baseRevision === null) {
        return reply
          .status(428)
          .send({ error: 'Precondition Required', message: 'baseRevision bzw. If-Match fehlt (0 für ein neues Projekt).' });
      }
      const deviceId =
        typeof body.deviceId === 'string' && documents.CLIENT_ID.test(body.deviceId) ? body.deviceId : undefined;

      const errors = documents.validateDocument(body.document, id);
      if (errors.length > 0) {
        return reply.status(400).send({ error: 'Invalid document', message: errors[0], errors });
      }
      const document = body.document as Record<string, unknown>;
      const json = JSON.stringify(document);
      if (Buffer.byteLength(json) > maxDocumentBytes) {
        return reply.status(413).send({ error: 'Payload Too Large', message: `Höchstens ${maxDocumentBytes} Bytes.` });
      }

      const result = documents.putDocument({
        ownerId: user.id,
        id,
        document,
        json,
        baseRevision,
        deviceId,
        overwritten: documents.sanitizeConflicts(body.overwritten),
      });
      switch (result.kind) {
        case 'created':
        case 'updated':
          reply.header('ETag', `"${result.revision}"`);
          return reply
            .status(result.kind === 'created' ? 201 : 200)
            .send({ id, revision: result.revision, updatedAt: result.updatedAt });
        case 'id_taken':
          return reply.status(409).send({
            error: 'id_taken',
            message: 'Diese Projekt-ID ist bereits vergeben. Bitte eine neue ID verwenden.',
          });
        case 'conflict':
          return reply.status(409).send({
            error: 'conflict',
            message: `Das Projekt hat auf dem Server Revision ${result.revision}, nicht ${baseRevision}.`,
            revision: result.revision,
            deleted: result.deleted,
            document: result.current?.document ?? null,
            updatedAt: result.current?.updatedAt ?? null,
            resetAt: account.dataResetAt(user.id),
            conflicts: result.current ? documents.listConflicts(id) : [],
          });
        case 'missing_blobs':
          return reply.status(422).send({
            error: 'missing_blobs',
            message: `${result.missing.length} Bild(er) fehlen auf dem Server.`,
            missingBlobs: result.missing,
          });
      }
    },
  );

  // DELETE /sync/projects/:id — tombstone (If-Match required)
  fastify.delete<{ Params: { id: string } }>('/sync/projects/:id', async (request, reply) => {
    const user = currentUser(request);
    const base = parseRevisionHeader(request.headers['if-match']);
    if (base === null) {
      return reply.status(428).send({ error: 'Precondition Required', message: 'If-Match mit der Revision fehlt.' });
    }
    const result = documents.CLIENT_ID.test(request.params.id)
      ? documents.deleteDocument(user.id, request.params.id, base)
      : ({ kind: 'not_found' } as const);
    if (result.kind === 'not_found') return reply.status(404).send({ error: 'Project not found' });
    if (result.kind === 'conflict') {
      return reply.status(409).send({ error: 'conflict', revision: result.revision });
    }
    return { deleted: true, revision: result.revision };
  });

  // ============================================
  // Template library of the account (own page templates and book templates)
  // ============================================

  // GET /sync/library — { revision, library, updatedAt, serverTime, resetAt } (ETag, If-None-Match → 304)
  fastify.get('/sync/library', async (request, reply) => {
    const user = currentUser(request);
    const current = libraries.getLibrary(user.id);
    reply.header('ETag', `"${current.revision}"`);
    reply.header('Cache-Control', 'private, no-cache');
    if (parseRevisionHeader(request.headers['if-none-match']) === current.revision) {
      return reply.status(304).send();
    }
    return { ...current, serverTime: new Date().toISOString(), resetAt: account.dataResetAt(user.id) };
  });

  // PUT /sync/library — { library, baseRevision, deviceId? } bzw. If-Match; 409 with the current library
  fastify.put<{ Body: { library?: unknown; baseRevision?: unknown; deviceId?: unknown } }>(
    '/sync/library',
    { bodyLimit: maxDocumentBytes + 64 * 1024 },
    async (request, reply) => {
      const user = currentUser(request);
      const body = request.body;
      if (!body || typeof body !== 'object') {
        return reply.status(400).send({ error: 'Bad Request', message: 'JSON-Body { library, baseRevision } erwartet.' });
      }
      const ifMatch = parseRevisionHeader(request.headers['if-match']);
      let baseRevision: number | null =
        typeof body.baseRevision === 'number' && Number.isInteger(body.baseRevision) && body.baseRevision >= 0
          ? body.baseRevision
          : null;
      if (body.baseRevision !== undefined && baseRevision === null) {
        return reply.status(400).send({ error: 'Bad Request', message: 'baseRevision ungültig.' });
      }
      if (ifMatch !== null && baseRevision !== null && ifMatch !== baseRevision) {
        return reply.status(400).send({ error: 'Bad Request', message: 'If-Match und baseRevision widersprechen sich.' });
      }
      baseRevision ??= ifMatch;
      if (baseRevision === null) {
        return reply
          .status(428)
          .send({ error: 'Precondition Required', message: 'baseRevision bzw. If-Match fehlt (0 für die erste Bibliothek).' });
      }
      const { library, errors } = libraries.validateLibrary(body.library);
      if (!library) return reply.status(400).send({ error: 'Invalid library', message: errors[0], errors });
      if (Buffer.byteLength(JSON.stringify(library)) > maxDocumentBytes) {
        return reply.status(413).send({ error: 'Payload Too Large', message: `Höchstens ${maxDocumentBytes} Bytes.` });
      }
      const deviceId = typeof body.deviceId === 'string' && documents.CLIENT_ID.test(body.deviceId) ? body.deviceId : undefined;
      const result = libraries.putLibrary(user.id, library, baseRevision, deviceId);
      if (result.kind === 'conflict') {
        return reply.status(409).send({
          error: 'conflict',
          message: `Die Vorlagen-Bibliothek hat auf dem Server Revision ${result.current.revision}, nicht ${baseRevision}.`,
          ...result.current,
          serverTime: new Date().toISOString(),
          resetAt: account.dataResetAt(user.id),
        });
      }
      reply.header('ETag', `"${result.revision}"`);
      return { revision: result.revision, serverTime: new Date().toISOString() };
    },
  );

  // Raw image bodies: hand the stream to the handler (size is checked while streaming)
  fastify.addContentTypeParser(/^image\//, (_request, payload, done) => done(null, payload));

  // POST /sync/blobs/missing — which of these hashes does the user not have yet?
  fastify.post<{ Body: { sha256: string[] } }>(
    '/sync/blobs/missing',
    {
      schema: {
        body: {
          type: 'object',
          required: ['sha256'],
          additionalProperties: false,
          properties: {
            sha256: {
              type: 'array',
              maxItems: MAX_MISSING_QUERY,
              items: { type: 'string', pattern: SHA256_HEX.source },
            },
          },
        },
      },
    },
    async (request) => {
      const user = currentUser(request);
      return { missing: blobs.findMissing(user.id, request.body.sha256) };
    },
  );

  // PUT /sync/blobs/:sha256 — upload an original; the server verifies the hash
  fastify.put<{ Params: { sha256: string } }>(
    '/sync/blobs/:sha256',
    { config: uploadRateLimit(fastify) },
    async (request, reply) => {
      const user = currentUser(request);
      const { sha256 } = request.params;
      if (!SHA256_HEX.test(sha256)) {
        return sendError(reply, new HttpError(400, 'Bad Request', 'Ungültiger SHA-256 (64 Hex-Zeichen, klein).'));
      }
      const mimeType = mediaType(request.headers['content-type']);
      const body = request.body as NodeJS.ReadableStream | undefined;
      if (!BLOB_MIME_TYPES.has(mimeType) || !body || typeof body.pipe !== 'function') {
        return sendError(
          reply,
          new HttpError(415, 'Unsupported Media Type', `Erlaubt sind: ${[...BLOB_MIME_TYPES].join(', ')}.`),
        );
      }
      const declared = Number(request.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBlobBytes) {
        request.raw.resume(); // discard the body
        return sendError(reply, new HttpError(413, 'Payload Too Large', `Höchstens ${maxBlobBytes} Bytes pro Bild.`));
      }
      if (Number.isFinite(declared) && declared > 0) {
        const quota = quotaError(user.id, sha256, declared);
        if (quota) {
          request.raw.resume();
          return sendError(reply, quota);
        }
      }

      // Stream into a temp file, hashing and counting on the way
      const temp = await blobStore.tempPath();
      const hash = crypto.createHash('sha256');
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > maxBlobBytes) {
            cb(new HttpError(413, 'Payload Too Large', `Höchstens ${maxBlobBytes} Bytes pro Bild.`));
            return;
          }
          hash.update(chunk);
          cb(null, chunk);
        },
      });

      try {
        try {
          await pipeline(body, meter, fs.createWriteStream(temp));
        } catch (err) {
          if (err instanceof HttpError) {
            request.raw.resume();
            throw err;
          }
          throw new HttpError(400, 'Bad Request', 'Upload abgebrochen.');
        }
        if (size === 0) throw new HttpError(400, 'Bad Request', 'Leerer Upload.');

        const actual = hash.digest('hex');
        if (actual !== sha256) {
          throw new HttpError(422, 'Hash Mismatch', `SHA-256 des Inhalts ist ${actual}, erwartet ${sha256}.`);
        }

        const quota = quotaError(user.id, sha256, size);
        if (quota) throw quota;
        let dims: { width: number | null; height: number | null };
        try {
          dims = await inspectImage(temp, mimeType);
        } catch (err) {
          if (err instanceof InvalidImageError) throw new HttpError(415, 'Unsupported Media Type', err.message);
          throw err;
        }
        const { width, height } = dims;
        // Same lock as the cleanup job: the file must not be removed between put and the owner row
        const created = await locks.with(sha256, async () => {
          await blobStore.put(sha256, temp);
          return blobs.addBlob({ ownerId: user.id, sha256, size, mimeType, width, height });
        });
        const record = blobs.getBlob(user.id, sha256)!;
        return reply.status(created ? 201 : 200).send({
          sha256,
          size: record.size,
          mimeType: record.mimeType,
          width: record.width,
          height: record.height,
        });
      } catch (err) {
        await fsp.rm(temp, { force: true });
        if (err instanceof HttpError) return sendError(reply, err);
        throw err;
      }
    },
  );

  // GET /sync/blobs/:sha256 — the original, only for its owner (HEAD is generated by Fastify)
  fastify.get<{ Params: { sha256: string } }>('/sync/blobs/:sha256', async (request, reply) => {
    const user = currentUser(request);
    const { sha256 } = request.params;
    const record = SHA256_HEX.test(sha256) ? blobs.getBlob(user.id, sha256) : null;
    if (!record) return reply.status(404).send({ error: 'Not found' });

    const etag = `"${sha256}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    const ifNoneMatch = request.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
      return reply.status(304).send();
    }

    const file = await blobStore.open(sha256);
    if (!file) {
      request.log.error({ sha256 }, 'Blob in der Datenbank, aber nicht im Speicher');
      return reply.status(404).send({ error: 'Not found' });
    }
    reply.header('Content-Type', record.mimeType);
    reply.header('Content-Length', String(file.size));
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(file.stream);
  });

  // GET /sync/blobs/:sha256/preview?w=1024 — reduced WebP (EXIF orientation applied, no metadata), cached
  fastify.get<{ Params: { sha256: string }; Querystring: { w?: string } }>(
    '/sync/blobs/:sha256/preview',
    async (request, reply) => {
      const user = currentUser(request);
      const { sha256 } = request.params;
      const record = SHA256_HEX.test(sha256) ? blobs.getBlob(user.id, sha256) : null;
      if (!record) return reply.status(404).send({ error: 'Not found' });

      const width = previewWidth(request.query.w);
      const etag = `"${sha256}-w${width}"`;
      reply.header('ETag', etag);
      reply.header('Cache-Control', 'private, max-age=31536000, immutable');
      const ifNoneMatch = request.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
        return reply.status(304).send();
      }

      let file: string | null;
      try {
        file = await derivatives.preview(sha256, record.mimeType, width);
      } catch (err) {
        if (err instanceof UnsupportedImageError) {
          reply.removeHeader('ETag');
          reply.removeHeader('Cache-Control');
          return reply
            .status(err.code === 'heic_unsupported' ? 415 : 422)
            .send({ error: err.code, message: err.message });
        }
        throw err;
      }
      if (!file) {
        request.log.error({ sha256 }, 'Blob in der Datenbank, aber nicht im Speicher');
        return reply.status(404).send({ error: 'Not found' });
      }
      const stat = await fsp.stat(file);
      reply.header('Content-Type', 'image/webp');
      reply.header('Content-Length', String(stat.size));
      reply.header('X-Content-Type-Options', 'nosniff');
      return reply.send(fs.createReadStream(file));
    },
  );
}
