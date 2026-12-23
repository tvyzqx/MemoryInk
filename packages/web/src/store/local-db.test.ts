import 'fake-indexeddb/auto';
import { afterEach, describe, it, expect, beforeEach } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  closeLocalDb,
  saveProject,
  loadProject,
  saveImageBlob,
  getImageBlob,
  getProjectImageBlobs,
  ensureImageHashes,
  findImagesBySha256,
  getSyncState,
  putSyncState,
  enqueueOutbox,
  listOutbox,
  dueOutbox,
  markOutboxFailed,
  removeOutbox,
  outboxBackoffMs,
  deleteProjectLocal,
  addOverwritten,
  listOverwritten,
  removeOverwritten,
  OVERWRITTEN_LIMIT,
} from './local-db.js';
import { sha256Hex } from '../utils/hash.js';

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function deleteDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

/** Create the database exactly as schema v1 (before cloud sync) did, with some data */
async function createV1Database(): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const d = request.result;
      d.createObjectStore('projects', { keyPath: 'id' });
      const images = d.createObjectStore('images', { keyPath: 'id' });
      images.createIndex('projectId', 'projectId', { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction(['projects', 'images'], 'readwrite');
  tx.objectStore('projects').put({ id: 'p1', name: 'Alt', updatedAt: '2026-01-01T00:00:00.000Z', data: '{"id":"p1"}' });
  for (const [id, text] of [
    ['i1', 'eins'],
    ['i2', 'zwei'],
  ] as const) {
    tx.objectStore('images').put({
      id,
      projectId: 'p1',
      blob: new Blob([text], { type: 'image/jpeg' }),
      filename: `${id}.jpg`,
      mimeType: 'image/jpeg',
      width: 10,
      height: 20,
    });
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

beforeEach(async () => {
  await closeLocalDb();
  await deleteDb();
});

const image = (id: string, projectId: string, text: string, sha256?: string) => ({
  id,
  projectId,
  blob: new Blob([text], { type: 'image/png' }),
  filename: `${id}.png`,
  mimeType: 'image/png',
  width: 1,
  height: 1,
  sha256,
});

describe('IndexedDB migration v1 → v2', () => {
  it('keeps projects and images and adds the sync stores and the hash index', async () => {
    await createV1Database();

    const project = await loadProject('p1');
    expect(project).toMatchObject({ id: 'p1', name: 'Alt', data: '{"id":"p1"}' });
    const images = await getProjectImageBlobs('p1');
    expect(images.map((i) => i.id).sort()).toEqual(['i1', 'i2']);
    expect(await images[0]!.blob.text()).toMatch(/eins|zwei/);
    expect(images.every((i) => i.sha256 === undefined)).toBe(true);

    // Schema check with a raw connection
    await closeLocalDb();
    const db = await promisify(indexedDB.open(DB_NAME));
    expect(db.version).toBe(DB_VERSION);
    expect([...db.objectStoreNames].sort()).toEqual(['images', 'outbox', 'overwritten', 'projects', 'sync']);
    const tx = db.transaction(['images', 'outbox'], 'readonly');
    expect([...tx.objectStore('images').indexNames].sort()).toEqual(['projectId', 'sha256']);
    expect([...tx.objectStore('outbox').indexNames]).toEqual(['projectId']);
    db.close();
  });

  it('computes the missing hashes of existing images lazily', async () => {
    await createV1Database();
    const hashes = await ensureImageHashes('p1');
    expect(hashes.get('i1')).toBe(await sha256Hex(new Blob(['eins'])));
    expect(hashes.get('i2')).toBe(await sha256Hex(new Blob(['zwei'])));
    expect((await getImageBlob('i1'))!.sha256).toBe(hashes.get('i1'));
    expect((await findImagesBySha256(hashes.get('i2')!)).map((i) => i.id)).toEqual(['i2']);

    // Second run does not hash again
    let calls = 0;
    await ensureImageHashes('p1', async () => {
      calls++;
      return 'x';
    });
    expect(calls).toBe(0);
  });

  it('creates a fresh v2 database from scratch', async () => {
    await saveProject({ id: 'p2', name: 'Neu', updatedAt: new Date('2026-11-18T00:00:00Z') });
    await saveImageBlob(image('n1', 'p2', 'neu', 'abc'));
    expect((await findImagesBySha256('abc')).map((i) => i.id)).toEqual(['n1']);
    expect(await getSyncState('p2')).toBeNull();
  });
});

describe('sync state and outbox', () => {
  it('stores the sync state per project', async () => {
    await putSyncState({
      projectId: 'p1',
      enabled: true,
      remoteRevision: 3,
      base: '{}',
      lastSyncAt: '2026-11-18T10:00:00.000Z',
      status: 'idle',
    });
    expect(await getSyncState('p1')).toMatchObject({ enabled: true, remoteRevision: 3 });
  });

  it('queues uploads once per blob and project, with backoff on failure', async () => {
    const a = await enqueueOutbox({ projectId: 'p1', kind: 'upload-blob', imageId: 'i1', sha256: 'h1' });
    const again = await enqueueOutbox({ projectId: 'p1', kind: 'upload-blob', imageId: 'i1', sha256: 'h1' });
    const b = await enqueueOutbox({ projectId: 'p1', kind: 'upload-blob', imageId: 'i2', sha256: 'h2' });
    await enqueueOutbox({ projectId: 'p9', kind: 'upload-blob', imageId: 'x', sha256: 'h1' });
    expect(again).toBe(a);
    expect((await listOutbox('p1')).map((e) => e.sha256)).toEqual(['h1', 'h2']);
    expect(await listOutbox()).toHaveLength(3);

    await markOutboxFailed(a, 'offline', 1_000);
    const failed = (await listOutbox('p1'))[0]!;
    expect(failed).toMatchObject({ attempts: 1, nextTryAt: 2_000, lastError: 'offline' });
    expect((await dueOutbox(1_500)).map((e) => e.id)).not.toContain(a);
    expect((await dueOutbox(2_000)).map((e) => e.id)).toContain(a);

    await removeOutbox(b);
    expect((await listOutbox('p1')).map((e) => e.id)).toEqual([a]);
  });

  it('backs off exponentially up to 5 minutes', () => {
    expect([1, 2, 3, 4].map(outboxBackoffMs)).toEqual([1000, 2000, 4000, 8000]);
    expect(outboxBackoffMs(30)).toBe(5 * 60 * 1000);
  });

  it('deleting a project removes its images, sync state and outbox', async () => {
    await saveProject({ id: 'p1', name: 'X', updatedAt: new Date() });
    await saveImageBlob(image('i1', 'p1', 'a'));
    await saveImageBlob(image('k1', 'keep', 'b'));
    await putSyncState({ projectId: 'p1', enabled: true, remoteRevision: 1, base: null, lastSyncAt: null, status: 'idle' });
    await enqueueOutbox({ projectId: 'p1', kind: 'upload-blob', sha256: 'h' });
    await enqueueOutbox({ projectId: 'keep', kind: 'upload-blob', sha256: 'h' });
    await addOverwritten('p1', [{ n: 1 }], '2026-11-18T10:00:00.000Z');

    await deleteProjectLocal('p1');
    expect(await listOverwritten('p1')).toEqual([]);
    expect(await loadProject('p1')).toBeNull();
    expect(await getProjectImageBlobs('p1')).toEqual([]);
    expect(await getImageBlob('k1')).not.toBeNull();
    expect(await getSyncState('p1')).toBeNull();
    expect(await listOutbox('p1')).toEqual([]);
    expect(await listOutbox('keep')).toHaveLength(1);
  });
});

describe('overwritten units (v3)', () => {
  it('stores merge conflicts per project, newest first, and removes them one by one', async () => {
    await addOverwritten('p1', [{ n: 1 }, { n: 2 }], '2026-11-18T10:00:00.000Z');
    await addOverwritten('p2', [{ n: 9 }], '2026-11-18T10:00:00.000Z');
    await addOverwritten('p1', [], '2026-11-18T11:00:00.000Z');
    const list = await listOverwritten<{ n: number }>('p1');
    expect(list.map((e) => e.conflict.n)).toEqual([2, 1]);
    expect(list[0]).toMatchObject({ projectId: 'p1', at: '2026-11-18T10:00:00.000Z' });
    await removeOverwritten(list[0]!.id);
    expect((await listOverwritten<{ n: number }>('p1')).map((e) => e.conflict.n)).toEqual([1]);
    expect(await listOverwritten('p2')).toHaveLength(1);
  });

  it(`keeps at most ${OVERWRITTEN_LIMIT} entries per project (oldest dropped)`, async () => {
    const many = Array.from({ length: OVERWRITTEN_LIMIT + 5 }, (_, n) => ({ n }));
    await addOverwritten('p1', many, '2026-11-18T10:00:00.000Z');
    const list = await listOverwritten<{ n: number }>('p1');
    expect(list).toHaveLength(OVERWRITTEN_LIMIT);
    expect(list.at(-1)!.conflict.n).toBe(5);
  });
});

describe('closed connection (iOS closes it in the background)', () => {
  const originalTransaction = IDBDatabase.prototype.transaction;
  afterEach(() => {
    IDBDatabase.prototype.transaction = originalTransaction;
  });

  /** The next `times` transactions fail like in Safari */
  function failTransactions(times: number, name = 'InvalidStateError') {
    let left = times;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      if (left-- > 0) throw new DOMException('The database connection is closing.', name);
      return originalTransaction.apply(this, args);
    } as IDBDatabase['transaction'];
  }

  it('opens a new connection and goes on', async () => {
    await saveImageBlob(image('i1', 'p1', 'eins'));
    failTransactions(1);
    await saveImageBlob(image('i2', 'p1', 'zwei'));
    failTransactions(1);
    expect((await getProjectImageBlobs('p1')).map((i) => i.id)).toEqual(['i1', 'i2']);
    failTransactions(1);
    await putSyncState({ projectId: 'p1', enabled: true, remoteRevision: 0, base: null, lastSyncAt: null, status: 'idle' });
    expect(await getSyncState('p1')).toMatchObject({ enabled: true });
  });

  it('really closed connection: all later accesses work, also parallel ones', async () => {
    let connection: IDBDatabase | null = null;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      connection = this;
      return originalTransaction.apply(this, args);
    } as IDBDatabase['transaction'];
    await saveImageBlob(image('i1', 'p1', 'eins'));
    connection!.close();
    await Promise.all([saveImageBlob(image('i2', 'p1', 'zwei')), saveImageBlob(image('i3', 'p1', 'drei')), getImageBlob('i1')]);
    expect(await getProjectImageBlobs('p1')).toHaveLength(3);
  });

  it('does not hide other errors and does not retry forever', async () => {
    await saveImageBlob(image('i1', 'p1', 'eins'));
    failTransactions(1, 'QuotaExceededError');
    await expect(getImageBlob('i1')).rejects.toMatchObject({ name: 'QuotaExceededError' });
    failTransactions(100);
    await expect(getImageBlob('i1')).rejects.toMatchObject({ name: 'InvalidStateError' });
  });
});
