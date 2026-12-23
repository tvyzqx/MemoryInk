/**
 * Local-first storage using IndexedDB.
 * Projects and images are stored in the browser.
 * Server sync is optional.
 */

import { sha256Hex } from '../utils/hash.js';

export const DB_NAME = 'memoryink';
/**
 * Schema versions:
 * 1 — stores `projects` and `images` (index `projectId`)
 * 2 — cloud sync: `images.sha256` (+ index), stores `sync` and `outbox`
 * 3 — store `overwritten`: units overwritten by the sync merge (restorable, docs/cloud-sync.md §7)
 */
export const DB_VERSION = 3;

const STORE_PROJECTS = 'projects';
const STORE_IMAGES = 'images';
const STORE_SYNC = 'sync';
const STORE_OUTBOX = 'outbox';
const STORE_OVERWRITTEN = 'overwritten';

// ============================================
// Database Setup
// ============================================

/** Schema migration — runs inside the versionchange transaction */
function upgrade(db: IDBDatabase, transaction: IDBTransaction, oldVersion: number): void {
  if (oldVersion < 1) {
    db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
    const imageStore = db.createObjectStore(STORE_IMAGES, { keyPath: 'id' });
    imageStore.createIndex('projectId', 'projectId', { unique: false });
  }

  if (oldVersion < 2) {
    // Existing images keep their data; hashes are filled in lazily (ensureImageHashes)
    const imageStore = transaction.objectStore(STORE_IMAGES);
    if (!imageStore.indexNames.contains('sha256')) {
      imageStore.createIndex('sha256', 'sha256', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORE_SYNC)) {
      db.createObjectStore(STORE_SYNC, { keyPath: 'projectId' });
    }
    if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
      const outbox = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id', autoIncrement: true });
      outbox.createIndex('projectId', 'projectId', { unique: false });
    }
  }

  if (oldVersion < 3 && !db.objectStoreNames.contains(STORE_OVERWRITTEN)) {
    const store = db.createObjectStore(STORE_OVERWRITTEN, { keyPath: 'id', autoIncrement: true });
    store.createIndex('projectId', 'projectId', { unique: false });
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      upgrade(request.result, request.transaction!, event.oldVersion);
    };

    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants a newer schema: let it upgrade, reopen on next access
      db.onversionchange = () => forgetConnection(db);
      // The browser closed it (iOS does while the page is in the background, e.g. behind the photo picker)
      db.onclose = () => forgetConnection(db);
      openConnection = db;
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      console.warn('IndexedDB-Upgrade wartet: MemoryInk ist in einem anderen Tab mit älterer Version geöffnet.');
    };
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
let openConnection: IDBDatabase | null = null;

/** Drop a connection that is closed or unusable; the next access opens a new one */
function forgetConnection(db: IDBDatabase): void {
  db.close();
  if (openConnection !== db) return; // already replaced
  openConnection = null;
  dbPromise = null;
}

/**
 * The connection is gone, not the data: „The database connection is closing“ (InvalidStateError)
 * or, in Safari, „Connection to Indexed Database server lost“ (UnknownError).
 */
function isConnectionLost(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'InvalidStateError' || name === 'UnknownError';
}

function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openDb();
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

/** Close the connection (tests, before deleting the database) */
export async function closeLocalDb(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  if (pending) (await pending.catch(() => null))?.close();
}

// ============================================
// Generic helpers
// ============================================

async function tx(
  storeName: string,
  mode: IDBTransactionMode,
): Promise<IDBObjectStore> {
  const db = await getDb();
  try {
    return db.transaction(storeName, mode).objectStore(storeName);
  } catch (err) {
    if (!isConnectionLost(err)) throw err;
    forgetConnection(db);
    return (await getDb()).transaction(storeName, mode).objectStore(storeName);
  }
}

/** Repeat an access once if the connection breaks while it runs (only for repeatable accesses) */
async function withReconnect<T>(access: () => Promise<T>): Promise<T> {
  try {
    return await access();
  } catch (err) {
    if (!isConnectionLost(err)) throw err;
    if (openConnection) forgetConnection(openConnection);
    return access();
  }
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ============================================
// Project Storage
// ============================================

export interface StoredProject {
  id: string;
  name: string;
  updatedAt: string;
  /** Full project JSON (without image blobs) */
  data: string;
}

export async function saveProject(project: {
  id: string;
  name: string;
  updatedAt: Date;
}): Promise<void> {
  const stored: StoredProject = {
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt instanceof Date
      ? project.updatedAt.toISOString()
      : String(project.updatedAt),
    data: JSON.stringify(project),
  };
  await withReconnect(async () => req((await tx(STORE_PROJECTS, 'readwrite')).put(stored)));
}

export async function loadProject(id: string): Promise<StoredProject | null> {
  const result = await withReconnect(async () => req((await tx(STORE_PROJECTS, 'readonly')).get(id)));
  return result ?? null;
}

export async function listProjects(): Promise<
  Array<{ id: string; name: string; updatedAt: string }>
> {
  const all: StoredProject[] = await withReconnect(async () => req((await tx(STORE_PROJECTS, 'readonly')).getAll()));
  return all
    .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteProjectLocal(id: string): Promise<void> {
  // Delete project
  const projectStore = await tx(STORE_PROJECTS, 'readwrite');
  await req(projectStore.delete(id));

  // Delete all associated images and the sync bookkeeping
  await deleteProjectImages(id);
  await deleteSyncState(id);
  await clearOutbox(id);
  await clearOverwritten(id);
}

// ============================================
// Image Blob Storage
// ============================================

export interface StoredImage {
  id: string;
  projectId: string;
  blob: Blob;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  /**
   * SHA-256 (hex) of the original — set on import since schema v2, older images via
   * ensureImageHashes. For a preview it is the hash of the original it stands for.
   */
  sha256?: string;
  /**
   * The blob is a reduced preview from the server (stage 5), not the original. Never upload or
   * export it; downloading the original replaces it.
   */
  preview?: true;
}

export async function saveImageBlob(image: StoredImage): Promise<void> {
  await withReconnect(async () => req((await tx(STORE_IMAGES, 'readwrite')).put(image)));
}

export async function getImageBlob(id: string): Promise<StoredImage | null> {
  const result = await withReconnect(async () => req((await tx(STORE_IMAGES, 'readonly')).get(id)));
  return result ?? null;
}

export async function getProjectImageBlobs(
  projectId: string,
): Promise<StoredImage[]> {
  return withReconnect(async () => req((await tx(STORE_IMAGES, 'readonly')).index('projectId').getAll(projectId)));
}

export async function deleteImageBlob(id: string): Promise<void> {
  const store = await tx(STORE_IMAGES, 'readwrite');
  await req(store.delete(id));
}

export async function deleteProjectImages(projectId: string): Promise<void> {
  const store = await tx(STORE_IMAGES, 'readwrite');
  const index = store.index('projectId');
  const keys: IDBValidKey[] = await req(index.getAllKeys(projectId));
  for (const key of keys) {
    store.delete(key);
  }
}

/**
 * Compute missing SHA-256 hashes of the project's images (images imported before schema v2).
 * Returns image id → hash for all images of the project.
 */
export async function ensureImageHashes(
  projectId: string,
  hash: (blob: Blob) => Promise<string> = sha256Hex,
): Promise<Map<string, string>> {
  const images = await getProjectImageBlobs(projectId);
  const result = new Map<string, string>();
  for (const image of images) {
    if (!image.sha256) {
      // Hashing is async — an IndexedDB transaction would auto-commit meanwhile, so write separately
      image.sha256 = await hash(image.blob);
      await saveImageBlob(image);
    }
    result.set(image.id, image.sha256);
  }
  return result;
}

/** Originals (no previews) of any project with this content */
export async function findImagesBySha256(sha256: string): Promise<StoredImage[]> {
  const store = await tx(STORE_IMAGES, 'readonly');
  const images: StoredImage[] = await req(store.index('sha256').getAll(sha256));
  return images.filter((img) => !img.preview);
}

// ============================================
// Sync state per project (used from stage 3 on)
// ============================================

export type SyncStatus = 'idle' | 'pending' | 'conflict' | 'error';

export interface SyncState {
  projectId: string;
  enabled: boolean;
  /** Server revision the local copy is based on (0 = never pushed) */
  remoteRevision: number;
  /** JSON snapshot of the last synchronised project (base for the three-way merge) */
  base: string | null;
  lastSyncAt: string | null;
  status: SyncStatus;
  error?: string;
  /** „Offline verfügbar halten“: keep all originals on this device (stage 5) */
  offline?: boolean;
  /**
   * The project was deleted in the cloud while this device had local changes: revision of the
   * tombstone. The sync waits until the user restores it or deletes it here too.
   */
  remoteDeleted?: number;
  /**
   * Newest server id of the overwritten units of other devices this device has seen (undefined:
   * none fetched yet — the first answer only sets it, older notices are not shown).
   */
  lastConflictId?: number;
}

export async function getSyncState(projectId: string): Promise<SyncState | null> {
  const store = await tx(STORE_SYNC, 'readonly');
  return (await req(store.get(projectId))) ?? null;
}

export async function putSyncState(state: SyncState): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  await req(store.put(state));
}

export async function deleteSyncState(projectId: string): Promise<void> {
  const store = await tx(STORE_SYNC, 'readwrite');
  await req(store.delete(projectId));
}

// ============================================
// Outbox: pending uploads and deletions (survives reloads)
// ============================================

export interface OutboxEntry {
  id: number;
  projectId: string;
  kind: 'upload-blob';
  imageId?: string;
  sha256?: string;
  attempts: number;
  /** Epoch ms — earliest time for the next attempt (exponential backoff) */
  nextTryAt: number;
  lastError?: string;
}

export async function enqueueOutbox(entry: Omit<OutboxEntry, 'id' | 'attempts' | 'nextTryAt'>): Promise<number> {
  const store = await tx(STORE_OUTBOX, 'readwrite');
  // Don't queue the same blob upload twice for a project
  if (entry.kind === 'upload-blob' && entry.sha256) {
    const existing: OutboxEntry[] = await req(store.index('projectId').getAll(entry.projectId));
    const dup = existing.find((e) => e.kind === 'upload-blob' && e.sha256 === entry.sha256);
    if (dup) return dup.id;
  }
  const key = await req(store.add({ ...entry, attempts: 0, nextTryAt: 0 }));
  return key as number;
}

/** Entries (of one project or all), oldest first */
export async function listOutbox(projectId?: string): Promise<OutboxEntry[]> {
  const store = await tx(STORE_OUTBOX, 'readonly');
  const entries: OutboxEntry[] =
    projectId === undefined ? await req(store.getAll()) : await req(store.index('projectId').getAll(projectId));
  return entries.sort((a, b) => a.id - b.id);
}

/** Entries that may be attempted now */
export async function dueOutbox(now = Date.now()): Promise<OutboxEntry[]> {
  return (await listOutbox()).filter((e) => e.nextTryAt <= now);
}

/** Backoff after a failed attempt: 1 s, 2 s, 4 s … capped at 5 minutes */
export function outboxBackoffMs(attempts: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempts - 1), 5 * 60 * 1000);
}

export async function markOutboxFailed(id: number, error: string, now = Date.now()): Promise<void> {
  const store = await tx(STORE_OUTBOX, 'readwrite');
  const entry: OutboxEntry | undefined = await req(store.get(id));
  if (!entry) return;
  const attempts = entry.attempts + 1;
  await req(store.put({ ...entry, attempts, nextTryAt: now + outboxBackoffMs(attempts), lastError: error }));
}

export async function removeOutbox(id: number): Promise<void> {
  const store = await tx(STORE_OUTBOX, 'readwrite');
  await req(store.delete(id));
}

export async function clearOutbox(projectId: string): Promise<void> {
  const store = await tx(STORE_OUTBOX, 'readwrite');
  const keys: IDBValidKey[] = await req(store.index('projectId').getAllKeys(projectId));
  for (const key of keys) store.delete(key);
}

// ============================================
// Overwritten units: values of another device that a sync merge overwrote (restorable)
// ============================================

/** Entries kept per project; the oldest are dropped beyond this */
export const OVERWRITTEN_LIMIT = 50;

export interface OverwrittenEntry<C = unknown> {
  id: number;
  projectId: string;
  /** ISO time of the merge */
  at: string;
  /** The merge conflict (`MergeConflict` of @memoryink/core) */
  conflict: C;
  /** The merge ran on another device (notice fetched from the server); otherwise on this one */
  remote?: true;
}

/** Store the conflicts of one merge; keeps at most OVERWRITTEN_LIMIT entries per project */
export async function addOverwritten<C>(projectId: string, conflicts: C[], at: string, remote = false): Promise<void> {
  if (conflicts.length === 0) return;
  const store = await tx(STORE_OVERWRITTEN, 'readwrite');
  for (const conflict of conflicts) store.add({ projectId, at, conflict, ...(remote ? { remote: true } : {}) });
  const keys = (await req(store.index('projectId').getAllKeys(projectId))) as number[];
  keys.sort((a, b) => a - b);
  for (const key of keys.slice(0, Math.max(0, keys.length - OVERWRITTEN_LIMIT))) store.delete(key);
  await new Promise<void>((resolve, reject) => {
    store.transaction.oncomplete = () => resolve();
    store.transaction.onerror = () => reject(store.transaction.error);
  });
}

/** Entries of a project, newest first */
export async function listOverwritten<C = unknown>(projectId: string): Promise<OverwrittenEntry<C>[]> {
  const store = await tx(STORE_OVERWRITTEN, 'readonly');
  const entries: OverwrittenEntry<C>[] = await req(store.index('projectId').getAll(projectId));
  return entries.sort((a, b) => b.id - a.id);
}

export async function removeOverwritten(id: number): Promise<void> {
  const store = await tx(STORE_OVERWRITTEN, 'readwrite');
  await req(store.delete(id));
}

export async function clearOverwritten(projectId: string): Promise<void> {
  const store = await tx(STORE_OVERWRITTEN, 'readwrite');
  const keys: IDBValidKey[] = await req(store.index('projectId').getAllKeys(projectId));
  for (const key of keys) store.delete(key);
}
