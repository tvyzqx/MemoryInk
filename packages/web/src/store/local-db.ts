/**
 * Local-first storage using IndexedDB.
 * Projects and images are stored in the browser.
 * Server sync is optional.
 */

const DB_NAME = 'memoryink';
const DB_VERSION = 1;

const STORE_PROJECTS = 'projects';
const STORE_IMAGES = 'images';

// ============================================
// Database Setup
// ============================================

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORE_IMAGES)) {
        const imageStore = db.createObjectStore(STORE_IMAGES, { keyPath: 'id' });
        imageStore.createIndex('projectId', 'projectId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = openDb();
  }
  return dbPromise;
}

// ============================================
// Generic helpers
// ============================================

async function tx(
  storeName: string,
  mode: IDBTransactionMode,
): Promise<IDBObjectStore> {
  const db = await getDb();
  return db.transaction(storeName, mode).objectStore(storeName);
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
  const store = await tx(STORE_PROJECTS, 'readwrite');
  const stored: StoredProject = {
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt instanceof Date
      ? project.updatedAt.toISOString()
      : String(project.updatedAt),
    data: JSON.stringify(project),
  };
  await req(store.put(stored));
}

export async function loadProject(id: string): Promise<StoredProject | null> {
  const store = await tx(STORE_PROJECTS, 'readonly');
  const result = await req(store.get(id));
  return result ?? null;
}

export async function listProjects(): Promise<
  Array<{ id: string; name: string; updatedAt: string }>
> {
  const store = await tx(STORE_PROJECTS, 'readonly');
  const all: StoredProject[] = await req(store.getAll());
  return all
    .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteProjectLocal(id: string): Promise<void> {
  // Delete project
  const projectStore = await tx(STORE_PROJECTS, 'readwrite');
  await req(projectStore.delete(id));

  // Delete all associated images
  await deleteProjectImages(id);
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
}

export async function saveImageBlob(image: StoredImage): Promise<void> {
  const store = await tx(STORE_IMAGES, 'readwrite');
  await req(store.put(image));
}

export async function getImageBlob(id: string): Promise<StoredImage | null> {
  const store = await tx(STORE_IMAGES, 'readonly');
  const result = await req(store.get(id));
  return result ?? null;
}

export async function getProjectImageBlobs(
  projectId: string,
): Promise<StoredImage[]> {
  const store = await tx(STORE_IMAGES, 'readonly');
  const index = store.index('projectId');
  return req(index.getAll(projectId));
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
