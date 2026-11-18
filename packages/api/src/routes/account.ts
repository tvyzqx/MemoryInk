import type { FastifyInstance } from 'fastify';
import { currentUser } from '../plugins/auth.js';
import * as account from '../services/account-service.js';
import type { BlobStore } from '../storage/blob-store.js';
import type { BlobLocks } from '../storage/blob-locks.js';

// ============================================
// Account (stage 6): storage, ZIP export, delete cloud data
// ============================================

export interface AccountRoutesOptions {
  blobStore: BlobStore;
  previewDir: string;
  locks: BlobLocks;
  defaultQuotaBytes: number | null;
}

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
}
