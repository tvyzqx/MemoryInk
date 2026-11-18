/**
 * Sync worker (stages 3 and 4): push and pull of whole project documents.
 *
 * IndexedDB stays the source of the editor; the engine reads the project (the editor state if it is
 * open — it may be ahead of the auto-save), uploads missing originals via the outbox, then writes the
 * document with optimistic concurrency. A 409 is merged three-way (`merge3` of @memoryink/core,
 * this device wins conflicting units — "last saved wins"), the result is stored locally and written
 * again. Overwritten values of the other device are kept in the `overwritten` store for the notice
 * in the editor. All dependencies are injected for the unit tests.
 */
import { merge3, type BookProject, type MergeConflict } from '@memoryink/core';
import type * as LocalDb from '../store/local-db.js';
import type * as SyncApi from '../api/sync.js';
import { AuthRequiredError } from '../api/client.js';
import { BlobRejectedError, DocumentRejectedError } from '../api/sync.js';
import { canonicalJson, documentHashes, fromSyncDocument, toSyncDocument } from './document.js';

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
  /** Units of another device overwritten by merges and not yet restored or dismissed */
  overwritten: number;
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
  | 'addOverwritten'
  | 'listOverwritten'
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
  /** A newer server state or a merge result was stored locally — replace the editor state if the project is open */
  onRemoteApplied?: (project: BookProject) => void;
  /** An original was downloaded (decision 7: when the project is opened) */
  onImageDownloaded?: (projectId: string, imageId: string, blob: Blob) => void;
  onInfo?: (projectId: string, info: SyncInfo) => void;
  /** Ask to run again after this many ms (pending uploads with backoff) */
  scheduleRetry?: (projectId: string, delayMs: number) => void;
}

/** PUT attempts per run (each 409 merges once more) */
const MAX_PUT_ATTEMPTS = 5;

function emptyInfo(): SyncInfo {
  return { phase: 'off', pendingUploads: 0, unavailableImages: 0, overwritten: 0, lastSyncAt: null, remoteRevision: 0 };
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
      overwritten: (await this.deps.db.listOverwritten(projectId)).length,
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
    const project = await this.applyRemote(doc.id, doc.document, doc.revision, { guard: 'none' });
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
      // The editor state if the project is open (may be ahead of the auto-save, decision in §16)
      const open = this.deps.getOpenProject?.();
      const local = open && open.id === projectId ? (structuredClone(open) as BookProject) : (JSON.parse(stored.data) as BookProject);
      const { hashes, unavailable } = await this.prepareImages(local);
      const doc = this.withoutRejected(toSyncDocument(local, hashes));
      const json = canonicalJson(doc);
      this.report(projectId, { unavailableImages: unavailable + this.rejectedCount(local, hashes) });

      if (json !== state.base) return await this.push(projectId, doc, json, state.base);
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

  private async push(projectId: string, doc: Record<string, unknown>, json: string, base: string | null): Promise<SyncInfo> {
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
          const remoteDoc = toSyncDocument(fromSyncDocument(result.document), new Map());
          const remoteJson = canonicalJson(remoteDoc);
          if (remoteJson === json) return this.markSynced(projectId, json, result.revision); // same content already there

          // Three-way merge; this device pushes now, so its units win ("last saved wins")
          const baseDoc = state.base ? (JSON.parse(state.base) as BookProject) : null;
          const { merged, conflicts } = merge3<Record<string, unknown>>(
            baseDoc as Record<string, unknown> | null,
            doc,
            remoteDoc,
          );
          // Store the result locally with the server state as the new base, then write it
          const applied = await this.applyRemote(projectId, merged, result.revision, {
            guard: { localJson: json },
            base: remoteJson,
          });
          if (!applied) {
            // The editor changed meanwhile: start over with its state
            this.again.add(projectId);
            return this.report(projectId, { phase: 'pending' });
          }
          await this.recordOverwritten(projectId, conflicts);
          const hashes = await db.ensureImageHashes(projectId, this.deps.hash);
          doc = this.withoutRejected(toSyncDocument(applied, hashes));
          json = canonicalJson(doc);
          if (json === remoteJson) return this.markSynced(projectId, json, result.revision);
          continue;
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
          const applied = await this.applyRemote(projectId, result.doc.document, result.doc.revision, { guard: 'editor' });
          if (!applied) {
            // The editor changed during this run: the next run pushes (and merges) its state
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
      message: undefined,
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
   * Store a server state or a merge result locally. Guards against overwriting editor edits made
   * meanwhile: `editor` refuses (returns null) if the open editor holds edits that are neither in
   * IndexedDB nor in the synced base; `{ localJson }` refuses if the editor no longer matches the
   * state that was merged. `base` is the new synced base (default: the stored document itself).
   */
  private async applyRemote(
    projectId: string,
    document: Record<string, unknown>,
    revision: number,
    options: { guard: 'none' | 'editor' | { localJson: string }; base?: string },
  ): Promise<BookProject | null> {
    const { db } = this.deps;
    const state = (await db.getSyncState(projectId))!;
    const open = this.deps.getOpenProject?.();
    if (options.guard !== 'none' && open && open.id === projectId) {
      const hashes = await db.ensureImageHashes(projectId, this.deps.hash);
      const openJson = canonicalJson(this.withoutRejected(toSyncDocument(open, hashes)));
      if (options.guard === 'editor') {
        const stored = await db.loadProject(projectId);
        const storedJson = stored ? canonicalJson(this.withoutRejected(toSyncDocument(JSON.parse(stored.data), hashes))) : null;
        // Editor ahead of IndexedDB and of the base: don't overwrite
        if (openJson !== storedJson && openJson !== state.base) return null;
      } else if (openJson !== options.guard.localJson) {
        return null;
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
    const base = options.base ?? canonicalJson(toSyncDocument(project, hashes));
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

  /** Remember the values of the other device that the merge overwrote (notice in the editor) */
  private async recordOverwritten(projectId: string, conflicts: MergeConflict[]): Promise<void> {
    if (conflicts.length === 0) return;
    const { db } = this.deps;
    await db.addOverwritten(projectId, conflicts, new Date(this.now()).toISOString());
    this.report(projectId, { overwritten: (await db.listOverwritten(projectId)).length });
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
