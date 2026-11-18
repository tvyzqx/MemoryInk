/**
 * Sync worker (stage 3): fast-forward push and pull of whole project documents.
 *
 * IndexedDB stays the source of the editor; the engine reads the auto-saved project from there,
 * uploads missing originals via the outbox, then writes the document with optimistic concurrency.
 * A 409 creates a local copy of this device's version and takes over the server state
 * (the three-way merge follows in stage 4). All dependencies are injected for the unit tests.
 */
import type { BookProject } from '@memoryink/core';
import type * as LocalDb from '../store/local-db.js';
import type * as SyncApi from '../api/sync.js';
import { AuthRequiredError } from '../api/client.js';
import { BlobRejectedError, DocumentRejectedError } from '../api/sync.js';
import { canonicalJson, copyWithNewIds, documentHashes, fromSyncDocument, toSyncDocument } from './document.js';

export type SyncPhase = 'off' | 'idle' | 'syncing' | 'pending' | 'error';

export interface SyncInfo {
  phase: SyncPhase;
  /** Message for the user (errors, hints) */
  message?: string;
  /** The server needs a login */
  needsLogin?: boolean;
  /** Originals still to upload */
  pendingUploads: number;
  /** Images without original (cloud imports that could not be loaded) — missing on other devices */
  unavailableImages: number;
  /** Local copy created after a conflict */
  conflictCopy?: { id: string; name: string };
  lastSyncAt: string | null;
  remoteRevision: number;
}

export type LocalDbDeps = Pick<
  typeof LocalDb,
  | 'loadProject'
  | 'saveProject'
  | 'getSyncState'
  | 'putSyncState'
  | 'ensureImageHashes'
  | 'getImageBlob'
  | 'saveImageBlob'
  | 'findImagesBySha256'
  | 'enqueueOutbox'
  | 'listOutbox'
  | 'removeOutbox'
  | 'markOutboxFailed'
>;

export type SyncApiDeps = Pick<
  typeof SyncApi,
  'findMissingBlobs' | 'uploadBlob' | 'downloadBlob' | 'getRemoteProject' | 'putRemoteProject'
>;

export interface SyncEngineDeps {
  db: LocalDbDeps;
  api: SyncApiDeps;
  hash: (blob: Blob) => Promise<string>;
  /** Load a cloud-imported image by its URL (null if not reachable) */
  fetchImage: (url: string) => Promise<Blob | null>;
  deviceId?: string;
  now?: () => number;
  /** The project as currently shown in the editor (may be ahead of IndexedDB) */
  getOpenProject?: () => BookProject | null;
  /** A newer server state was stored locally — replace the editor state if the project is open */
  onRemoteApplied?: (project: BookProject) => void;
  /** An original was downloaded (decision 7: when the project is opened) */
  onImageDownloaded?: (projectId: string, imageId: string, blob: Blob) => void;
  onInfo?: (projectId: string, info: SyncInfo) => void;
  /** Ask to run again after this many ms (pending uploads with backoff) */
  scheduleRetry?: (projectId: string, delayMs: number) => void;
}

const MAX_PUT_ATTEMPTS = 3;

function emptyInfo(): SyncInfo {
  return { phase: 'off', pendingUploads: 0, unavailableImages: 0, lastSyncAt: null, remoteRevision: 0 };
}

function errorText(err: unknown): string {
  if (err instanceof TypeError) return 'Der Server ist nicht erreichbar.';
  return err instanceof Error ? err.message : String(err);
}

export class SyncEngine {
  private readonly running = new Map<string, Promise<SyncInfo>>();
  private readonly again = new Set<string>();
  private readonly infos = new Map<string, SyncInfo>();
  /** Cloud-import images that could not be loaded in this session (not retried every run) */
  private readonly unreachable = new Set<string>();
  private readonly downloading = new Set<string>();
  /** Originals the server refused (413/415/422) in this session — synced without original */
  private readonly rejected = new Set<string>();

  constructor(private readonly deps: SyncEngineDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  info(projectId: string): SyncInfo {
    return this.infos.get(projectId) ?? emptyInfo();
  }

  private report(projectId: string, patch: Partial<SyncInfo>): SyncInfo {
    const info = { ...this.info(projectId), ...patch };
    this.infos.set(projectId, info);
    this.deps.onInfo?.(projectId, info);
    return info;
  }

  /** Load the persisted state into the info (on open) */
  async refreshInfo(projectId: string): Promise<SyncInfo> {
    const state = await this.deps.db.getSyncState(projectId);
    if (!state?.enabled) return this.report(projectId, { ...emptyInfo(), phase: 'off' });
    return this.report(projectId, {
      phase: state.status === 'error' ? 'error' : state.status === 'pending' ? 'pending' : 'idle',
      message: state.error,
      lastSyncAt: state.lastSyncAt,
      remoteRevision: state.remoteRevision,
    });
  }

  /** Switch the sync on for a project (decision 3: opt-in per project) and run it */
  async enable(projectId: string): Promise<SyncInfo> {
    const existing = await this.deps.db.getSyncState(projectId);
    await this.deps.db.putSyncState({
      projectId,
      enabled: true,
      remoteRevision: existing?.remoteRevision ?? 0,
      base: existing?.base ?? null,
      lastSyncAt: existing?.lastSyncAt ?? null,
      status: 'pending',
    });
    return this.sync(projectId);
  }

  /** Switch the sync off (the cloud copy stays) */
  async disable(projectId: string): Promise<void> {
    const state = await this.deps.db.getSyncState(projectId);
    if (state) await this.deps.db.putSyncState({ ...state, enabled: false, status: 'idle', error: undefined });
    this.report(projectId, { ...emptyInfo(), phase: 'off' });
  }

  /** Store a project downloaded from the cloud as a synced local project */
  async adoptRemote(doc: SyncApi.RemoteDocument): Promise<BookProject> {
    await this.deps.db.putSyncState({
      projectId: doc.id,
      enabled: true,
      remoteRevision: 0,
      base: null,
      lastSyncAt: null,
      status: 'pending',
    });
    const project = await this.applyRemote(doc.id, doc.document, doc.revision, false);
    return project!;
  }

  /**
   * Push or pull one project. Runs are serialised per project; a request during a run
   * triggers exactly one more run afterwards.
   */
  sync(projectId: string): Promise<SyncInfo> {
    const current = this.running.get(projectId);
    if (current) {
      this.again.add(projectId);
      return current;
    }
    const run = (async () => {
      let info: SyncInfo;
      do {
        this.again.delete(projectId);
        info = await this.runOnce(projectId);
      } while (this.again.has(projectId));
      return info;
    })().finally(() => this.running.delete(projectId));
    this.running.set(projectId, run);
    return run;
  }

  private async runOnce(projectId: string): Promise<SyncInfo> {
    const { db } = this.deps;
    const state = await db.getSyncState(projectId);
    if (!state?.enabled) return this.report(projectId, { ...emptyInfo(), phase: 'off' });
    const stored = await db.loadProject(projectId);
    if (!stored) return this.report(projectId, { phase: 'off' });

    this.report(projectId, { phase: 'syncing', message: undefined, needsLogin: false, remoteRevision: state.remoteRevision });
    try {
      const local = JSON.parse(stored.data) as BookProject;
      const { hashes, unavailable } = await this.prepareImages(local);
      const doc = this.withoutRejected(toSyncDocument(local, hashes));
      const json = canonicalJson(doc);
      this.report(projectId, { unavailableImages: unavailable + this.rejectedCount(local, hashes) });

      if (json !== state.base) return await this.push(projectId, local, doc, json, state.base);
      return await this.pull(projectId);
    } catch (err) {
      const needsLogin = err instanceof AuthRequiredError;
      const message = needsLogin ? 'Anmeldung erforderlich' : errorText(err);
      const latest = await db.getSyncState(projectId);
      if (latest) await db.putSyncState({ ...latest, status: 'error', error: message });
      return this.report(projectId, { phase: 'error', message, needsLogin });
    }
  }

  // ============================================
  // Images
  // ============================================

  /** Drop hashes of originals the server refused (the image stays in the project, without original) */
  private withoutRejected(doc: Record<string, unknown>): Record<string, unknown> {
    if (this.rejected.size === 0) return doc;
    const images = (doc.images as BookProject['images']).map((img) => {
      if (!img.metadata.sha256 || !this.rejected.has(img.metadata.sha256)) return img;
      const { sha256: _dropped, ...metadata } = img.metadata;
      return { ...img, metadata };
    });
    return { ...doc, images };
  }

  private rejectedCount(local: BookProject, hashes: ReadonlyMap<string, string>): number {
    if (this.rejected.size === 0) return 0;
    return local.images.filter((img) => {
      const sha = hashes.get(img.id) ?? img.metadata.sha256;
      return sha !== undefined && this.rejected.has(sha);
    }).length;
  }

  /** Hashes of all images; cloud imports without local original are loaded via their URL */
  private async prepareImages(project: BookProject): Promise<{ hashes: Map<string, string>; unavailable: number }> {
    const { db } = this.deps;
    const hashes = await db.ensureImageHashes(project.id, this.deps.hash);
    let unavailable = 0;
    for (const img of project.images) {
      if (hashes.has(img.id) || img.metadata.sha256) continue;
      const url = img.metadata.path;
      if (this.unreachable.has(img.id) || !url || !/^(https?:|blob:|data:)/.test(url)) {
        unavailable++;
        continue;
      }
      const blob = await this.deps.fetchImage(url).catch(() => null);
      if (!blob || blob.size === 0) {
        this.unreachable.add(img.id);
        unavailable++;
        continue;
      }
      const sha256 = await this.deps.hash(blob);
      await db.saveImageBlob({
        id: img.id,
        projectId: project.id,
        blob,
        filename: img.metadata.filename,
        mimeType: blob.type || img.metadata.mimeType,
        width: img.metadata.width,
        height: img.metadata.height,
        sha256,
      });
      hashes.set(img.id, sha256);
    }
    return { hashes, unavailable };
  }

  /**
   * Upload the originals the server is missing (via the outbox, with backoff).
   * Returns the number of uploads still pending.
   */
  private async uploadMissing(projectId: string, hashes: string[], knownMissing?: string[]): Promise<number> {
    const { db, api } = this.deps;
    const missing = knownMissing ?? (hashes.length > 0 ? await api.findMissingBlobs(hashes) : []);
    for (const sha256 of missing) await db.enqueueOutbox({ projectId, kind: 'upload-blob', sha256 });

    const entries = (await db.listOutbox(projectId)).filter((e) => e.kind === 'upload-blob');
    let pending = entries.length;
    this.report(projectId, { pendingUploads: pending });
    for (const entry of entries) {
      if (entry.nextTryAt > this.now()) continue;
      const image = entry.sha256 ? (await db.findImagesBySha256(entry.sha256))[0] : undefined;
      if (!image) {
        // The original is gone locally — nothing to upload; a 422 will report it
        await db.removeOutbox(entry.id);
      } else {
        try {
          await api.uploadBlob(entry.sha256!, image.blob, image.mimeType);
          await db.removeOutbox(entry.id);
        } catch (err) {
          if (err instanceof BlobRejectedError) {
            // Don't block the project: sync it without this original (missing on other devices)
            await db.removeOutbox(entry.id);
            this.rejected.add(entry.sha256!);
            this.report(projectId, { message: `Bild „${image.filename}“ wurde vom Server abgelehnt: ${err.message}` });
            this.again.add(projectId); // the document has to be rebuilt without the hash
            this.report(projectId, { pendingUploads: --pending });
            continue;
          }
          if (err instanceof AuthRequiredError) throw err;
          await db.markOutboxFailed(entry.id, errorText(err), this.now());
          continue;
        }
      }
      this.report(projectId, { pendingUploads: --pending });
    }

    const left = (await db.listOutbox(projectId)).filter((e) => e.kind === 'upload-blob');
    if (left.length > 0) {
      const next = Math.min(...left.map((e) => e.nextTryAt));
      this.deps.scheduleRetry?.(projectId, Math.max(0, next - this.now()));
    }
    this.report(projectId, { pendingUploads: left.length });
    return left.length;
  }

  // ============================================
  // Push / pull
  // ============================================

  private async push(
    projectId: string,
    local: BookProject,
    doc: Record<string, unknown>,
    json: string,
    base: string | null,
  ): Promise<SyncInfo> {
    const { db, api } = this.deps;
    // Only ask for images that are new since the last synced state (a 422 covers the rest)
    const synced = new Set(base ? documentHashes(JSON.parse(base) as { images?: unknown }) : []);
    let pending = await this.uploadMissing(projectId, documentHashes(doc).filter((h) => !synced.has(h)));
    if (pending > 0) return this.markPending(projectId, `${pending} Bild(er) werden noch hochgeladen`);
    if (documentHashes(doc).some((h) => this.rejected.has(h))) return this.markPending(projectId, this.info(projectId).message ?? '');

    for (let attempt = 0; attempt < MAX_PUT_ATTEMPTS; attempt++) {
      const state = (await db.getSyncState(projectId))!;
      const result = await api.putRemoteProject(projectId, doc, state.remoteRevision, this.deps.deviceId);
      switch (result.kind) {
        case 'ok':
          return this.markSynced(projectId, json, result.revision);
        case 'missing_blobs':
          pending = await this.uploadMissing(projectId, [], result.missing);
          if (pending > 0) return this.markPending(projectId, `${pending} Bild(er) werden noch hochgeladen`);
          if (result.missing.some((h) => this.rejected.has(h))) {
            return this.markPending(projectId, this.info(projectId).message ?? '');
          }
          continue;
        case 'id_taken':
          throw new Error('Die Projekt-ID ist auf dem Server schon vergeben. Bitte das Projekt duplizieren.');
        case 'conflict': {
          if (result.deleted) {
            await db.putSyncState({ ...state, status: 'error', error: 'In der Cloud gelöscht' });
            return this.report(projectId, {
              phase: 'error',
              message: 'Das Projekt wurde auf einem anderen Gerät aus der Cloud gelöscht.',
            });
          }
          if (!result.document) continue;
          if (canonicalJson(toSyncDocument(fromSyncDocument(result.document), new Map())) === json) {
            return this.markSynced(projectId, json, result.revision); // same content already there
          }
          // Stage 3: keep this device's version as a copy (the editor state if it is ahead of the
          // auto-save), then take over the server state
          const open = this.deps.getOpenProject?.();
          const copy = await this.createConflictCopy(open && open.id === projectId ? open : local);
          await this.applyRemote(projectId, result.document, result.revision, false);
          return this.report(projectId, {
            phase: 'idle',
            conflictCopy: copy,
            message: `Auf einem anderen Gerät geändert. Ihre Version wurde als „${copy.name}“ gespeichert.`,
          });
        }
      }
    }
    throw new Error('Speichern in der Cloud nicht möglich (zu viele Versuche).');
  }

  private async pull(projectId: string): Promise<SyncInfo> {
    const { db, api } = this.deps;
    const state = (await db.getSyncState(projectId))!;
    const result = await api.getRemoteProject(projectId, state.remoteRevision || undefined);
    switch (result.kind) {
      case 'unchanged':
        return this.markSynced(projectId, state.base, state.remoteRevision);
      case 'ok':
        if (result.doc.revision > state.remoteRevision) {
          const applied = await this.applyRemote(projectId, result.doc.document, result.doc.revision, true);
          if (!applied) {
            // Unsaved edits in the editor: the next run pushes them (and gets the 409)
            this.deps.scheduleRetry?.(projectId, 1000);
            return this.report(projectId, { phase: 'pending' });
          }
        }
        return this.markSynced(projectId, (await db.getSyncState(projectId))!.base, result.doc.revision);
      case 'deleted':
        await db.putSyncState({ ...state, status: 'error', error: 'In der Cloud gelöscht' });
        return this.report(projectId, {
          phase: 'error',
          message: 'Das Projekt wurde auf einem anderen Gerät aus der Cloud gelöscht.',
        });
      case 'not_found':
        // The server lost it (new server, other account): upload again on the next run
        await db.putSyncState({ ...state, remoteRevision: 0, base: null, status: 'pending' });
        this.deps.scheduleRetry?.(projectId, 0);
        return this.report(projectId, { phase: 'pending', remoteRevision: 0 });
    }
  }

  private async markSynced(projectId: string, base: string | null, revision: number): Promise<SyncInfo> {
    const { db } = this.deps;
    const state = (await db.getSyncState(projectId))!;
    const lastSyncAt = new Date(this.now()).toISOString();
    await db.putSyncState({ ...state, base, remoteRevision: revision, lastSyncAt, status: 'idle', error: undefined });
    return this.report(projectId, {
      phase: 'idle',
      message: this.info(projectId).conflictCopy ? this.info(projectId).message : undefined,
      needsLogin: false,
      lastSyncAt,
      remoteRevision: revision,
      pendingUploads: 0,
    });
  }

  private async markPending(projectId: string, message: string): Promise<SyncInfo> {
    const { db } = this.deps;
    const state = (await db.getSyncState(projectId))!;
    await db.putSyncState({ ...state, status: 'pending', error: undefined });
    return this.report(projectId, { phase: 'pending', message });
  }

  /**
   * Store a server state locally (fast-forward). With `checkEditor`, refuses (returns null) if the
   * editor holds edits that are not in the synced base yet.
   */
  private async applyRemote(
    projectId: string,
    document: Record<string, unknown>,
    revision: number,
    checkEditor: boolean,
  ): Promise<BookProject | null> {
    const { db } = this.deps;
    const state = (await db.getSyncState(projectId))!;
    if (checkEditor) {
      const open = this.deps.getOpenProject?.();
      if (open && open.id === projectId) {
        const hashes = await db.ensureImageHashes(projectId, this.deps.hash);
        const stored = await db.loadProject(projectId);
        const storedJson = stored ? canonicalJson(toSyncDocument(JSON.parse(stored.data), hashes)) : null;
        const openJson = canonicalJson(toSyncDocument(open, hashes));
        // Editor ahead of IndexedDB and of the base: don't overwrite (not after a conflict copy either)
        if (openJson !== storedJson && openJson !== state.base) return null;
      }
    }

    const project = fromSyncDocument(document);
    // Originals with the same content that are already on this device (another project, a copy)
    for (const img of project.images) {
      const sha256 = img.metadata.sha256;
      if (!sha256 || (await db.getImageBlob(img.id))) continue;
      const same = (await db.findImagesBySha256(sha256))[0];
      if (same) await db.saveImageBlob({ ...same, id: img.id, projectId, filename: img.metadata.filename });
    }
    await db.saveProject(project);
    const hashes = await db.ensureImageHashes(projectId, this.deps.hash);
    const base = canonicalJson(toSyncDocument(project, hashes));
    await db.putSyncState({
      ...state,
      enabled: true,
      base,
      remoteRevision: revision,
      lastSyncAt: new Date(this.now()).toISOString(),
      status: 'idle',
      error: undefined,
    });
    this.deps.onRemoteApplied?.(project);
    return project;
  }

  /** Save this device's version under new ids (not synced) — returns its id and name */
  private async createConflictCopy(local: BookProject): Promise<{ id: string; name: string }> {
    const { db } = this.deps;
    const stamp = new Date(this.now()).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    const { project, imageIds } = copyWithNewIds(local, `${local.name} (Konflikt ${stamp})`);
    for (const [oldId, newId] of imageIds) {
      const stored = await db.getImageBlob(oldId);
      if (stored) await db.saveImageBlob({ ...stored, id: newId, projectId: project.id });
    }
    await db.saveProject(project);
    return { id: project.id, name: project.name };
  }

  /**
   * Download the originals of a synced project that are not on this device yet
   * (decision 7: when the project is opened). Returns the number of downloaded images.
   */
  async downloadMissingImages(projectId: string): Promise<number> {
    if (this.downloading.has(projectId)) return 0;
    this.downloading.add(projectId);
    const { db, api } = this.deps;
    let count = 0;
    try {
      const stored = await db.loadProject(projectId);
      if (!stored) return 0;
      const project = JSON.parse(stored.data) as BookProject;
      for (const img of project.images) {
        const sha256 = img.metadata.sha256;
        if (!sha256 || (await db.getImageBlob(img.id))) continue;
        const blob = await api.downloadBlob(sha256).catch(() => null);
        if (!blob) continue;
        await db.saveImageBlob({
          id: img.id,
          projectId,
          blob,
          filename: img.metadata.filename,
          mimeType: blob.type || img.metadata.mimeType,
          width: img.metadata.width,
          height: img.metadata.height,
          sha256,
        });
        this.deps.onImageDownloaded?.(projectId, img.id, blob);
        count++;
      }
    } finally {
      this.downloading.delete(projectId);
    }
    return count;
  }
}
