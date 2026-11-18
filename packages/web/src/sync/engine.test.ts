import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { BookProject } from '@memoryink/core';
import * as localDb from '../store/local-db.js';
import { sha256Hex } from '../utils/hash.js';
import { SyncEngine, type SyncApiDeps, type SyncEngineDeps } from './engine.js';
import { canonicalJson, copyWithNewIds, documentHashes, toSyncDocument } from './document.js';
import type { PutRemoteResult, GetRemoteResult } from '../api/sync.js';
import { AuthRequiredError } from '../api/client.js';
import { BlobRejectedError } from '../api/sync.js';

// ============================================
// In-memory sync server (same rules as packages/api)
// ============================================

class FakeServer {
  blobs = new Map<string, Blob>();
  docs = new Map<string, { revision: number; document: Record<string, unknown> }>();
  calls: string[] = [];
  failUploads = 0;

  api: SyncApiDeps = {
    findMissingBlobs: async (hashes) => {
      this.calls.push('missing');
      return [...new Set(hashes)].filter((h) => !this.blobs.has(h));
    },
    uploadBlob: async (sha256, blob) => {
      this.calls.push(`upload:${sha256.slice(0, 6)}`);
      if (this.failUploads > 0) {
        this.failUploads--;
        throw new TypeError('network down');
      }
      this.blobs.set(sha256, blob);
      return { sha256, size: blob.size, mimeType: blob.type, width: 1, height: 1, created: true };
    },
    downloadBlob: async (sha256) => this.blobs.get(sha256) ?? null,
    getRemoteProject: async (id, known): Promise<GetRemoteResult> => {
      this.calls.push(`get:${id}`);
      const d = this.docs.get(id);
      if (!d) return { kind: 'not_found' };
      if (known === d.revision) return { kind: 'unchanged' };
      return { kind: 'ok', doc: { id, revision: d.revision, document: structuredClone(d.document), updatedAt: '' } };
    },
    putRemoteProject: async (id, document, base): Promise<PutRemoteResult> => {
      this.calls.push(`put:${id}@${base}`);
      const d = this.docs.get(id);
      const current = d?.revision ?? 0;
      if (base !== current) return { kind: 'conflict', revision: current, deleted: false, document: d?.document ?? null };
      const missing = documentHashes(document as { images: unknown }).filter((h) => !this.blobs.has(h));
      if (missing.length) return { kind: 'missing_blobs', missing };
      this.docs.set(id, { revision: current + 1, document: structuredClone(document) as Record<string, unknown> });
      return { kind: 'ok', revision: current + 1, created: !d };
    },
  };
}

// ============================================
// Helpers
// ============================================

function deleteDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(localDb.DB_NAME);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

function makeProject(id: string, images: Array<{ id: string; path?: string }> = []): BookProject {
  return {
    id,
    name: 'Urlaub',
    createdAt: new Date('2026-11-18T10:00:00Z'),
    updatedAt: new Date('2026-11-18T10:00:00Z'),
    bookTemplateId: 'classic',
    size: { width: 210, height: 297, unit: 'mm' },
    bleed: 3,
    cover: { id: `${id}-cover`, templateId: 'full-bleed', content: [] },
    pages: [
      {
        id: `${id}-p1`,
        templateId: 'single',
        content: images[0] ? [{ slotId: 's1', type: 'image', imageId: images[0].id, panX: 0.5, panY: 0.5, zoom: 1 }] : [],
      },
    ],
    images: images.map((img) => ({
      id: img.id,
      metadata: {
        filename: `${img.id}.jpg`,
        path: img.path ?? `blob:http://localhost/${img.id}`,
        width: 10,
        height: 10,
        fileSize: 3,
        mimeType: 'image/jpeg',
        exif: {},
      },
      used: true,
    })),
    fonts: [],
  };
}

async function storeImage(projectId: string, id: string, content: string) {
  const blob = new Blob([content], { type: 'image/jpeg' });
  await localDb.saveImageBlob({
    id,
    projectId,
    blob,
    filename: `${id}.jpg`,
    mimeType: 'image/jpeg',
    width: 10,
    height: 10,
    sha256: await sha256Hex(blob),
  });
  return sha256Hex(blob);
}

async function loadLocal(id: string): Promise<BookProject> {
  return JSON.parse((await localDb.loadProject(id))!.data) as BookProject;
}

function engine(server: FakeServer, extra: Partial<SyncEngineDeps> = {}) {
  return new SyncEngine({
    db: localDb,
    api: server.api,
    hash: sha256Hex,
    fetchImage: async () => null,
    now: () => Date.now(),
    ...extra,
  });
}

beforeEach(async () => {
  await localDb.closeLocalDb();
  await deleteDb();
});

// ============================================
// Tests
// ============================================

describe('toSyncDocument', () => {
  it('takes hashes from the image store, empties object URLs and is stable', () => {
    const p = makeProject('a', [{ id: 'i1' }, { id: 'i2', path: 'https://cloud.example/x.jpg' }, { id: 'i3' }]);
    const doc = toSyncDocument(p, new Map([['i1', 'f'.repeat(64)]])) as { images: BookProject['images'] };
    expect(doc.images[0]!.metadata).toMatchObject({ sha256: 'f'.repeat(64), path: '' });
    expect(doc.images[1]!.metadata.path).toBe('https://cloud.example/x.jpg');
    expect(doc.images[2]!.metadata.path).toBe('');
    expect(p.images[0]!.metadata.path).toMatch(/^blob:/); // input untouched
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });

  it('copyWithNewIds rewrites page, image and slot ids', () => {
    const p = makeProject('a', [{ id: 'i1' }]);
    const { project, imageIds } = copyWithNewIds(p, 'Kopie');
    expect(project.id).not.toBe('a');
    expect(project.name).toBe('Kopie');
    expect(project.pages[0]!.id).not.toBe(p.pages[0]!.id);
    const newImage = imageIds.get('i1')!;
    expect(project.images[0]!.id).toBe(newImage);
    expect(project.pages[0]!.content[0]).toMatchObject({ imageId: newImage });
  });
});

describe('SyncEngine', () => {
  it('first sync uploads the originals, then creates the document (revision 1)', async () => {
    const server = new FakeServer();
    const p = makeProject('p1', [{ id: 'i1' }]);
    const sha = await storeImage('p1', 'i1', 'jpeg-1');
    await localDb.saveProject(p);

    const info = await engine(server).enable('p1');
    expect(info).toMatchObject({ phase: 'idle', remoteRevision: 1, pendingUploads: 0 });
    expect(server.blobs.has(sha)).toBe(true);
    expect(server.calls).toEqual(['missing', `upload:${sha.slice(0, 6)}`, 'put:p1@0']);
    const remote = server.docs.get('p1')!.document as unknown as BookProject;
    expect(remote.images[0]!.metadata).toMatchObject({ sha256: sha, path: '' });
    expect(await localDb.getSyncState('p1')).toMatchObject({ enabled: true, remoteRevision: 1, status: 'idle' });
  });

  it('pushes local changes as fast-forward and pulls with If-None-Match otherwise', async () => {
    const server = new FakeServer();
    const e = engine(server);
    await localDb.saveProject(makeProject('p1'));
    await e.enable('p1');

    server.calls = [];
    await e.sync('p1');
    expect(server.calls).toEqual(['get:p1']); // nothing changed: conditional pull only

    await localDb.saveProject({ ...makeProject('p1'), name: 'Urlaub 2026' });
    server.calls = [];
    const info = await e.sync('p1');
    expect(server.calls).toEqual(['put:p1@1']); // no new images: no blob check
    expect(info.remoteRevision).toBe(2);
    expect((server.docs.get('p1')!.document as { name: string }).name).toBe('Urlaub 2026');
  });

  it('a second device adopts the project, downloads the originals and pulls changes', async () => {
    const server = new FakeServer();
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }]));
    const sha = await storeImage('p1', 'i1', 'jpeg-1');
    await engine(server).enable('p1');

    // "Device B": fresh database, same server
    await localDb.closeLocalDb();
    await deleteDb();
    const applied: string[] = [];
    const downloaded: string[] = [];
    const b = engine(server, {
      onRemoteApplied: (p) => applied.push(p.name),
      onImageDownloaded: (_pid, imageId) => downloaded.push(imageId),
    });
    const got = await server.api.getRemoteProject('p1');
    if (got.kind !== 'ok') throw new Error('expected document');
    const project = await b.adoptRemote(got.doc);
    expect(project.name).toBe('Urlaub');
    expect(await localDb.getImageBlob('i1')).toBeNull();
    expect(await b.downloadMissingImages('p1')).toBe(1);
    expect(downloaded).toEqual(['i1']);
    expect((await localDb.getImageBlob('i1'))!.sha256).toBe(sha);

    // nothing to push after adopting + downloading
    server.calls = [];
    await b.sync('p1');
    expect(server.calls).toEqual(['get:p1']);

    // device A changes the name on the server → B pulls it
    const doc = server.docs.get('p1')!;
    server.docs.set('p1', { revision: 2, document: { ...doc.document, name: 'Von A geändert' } });
    const info = await b.sync('p1');
    expect(info.remoteRevision).toBe(2);
    expect((await loadLocal('p1')).name).toBe('Von A geändert');
    expect(applied).toEqual(['Urlaub', 'Von A geändert']);
  });

  it('on 409 keeps the local version as a copy and takes over the server state', async () => {
    const server = new FakeServer();
    const e = engine(server);
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }]));
    await storeImage('p1', 'i1', 'jpeg-1');
    await e.enable('p1');

    // the server moved on (other device), and this device changed the name too
    const doc = server.docs.get('p1')!;
    server.docs.set('p1', { revision: 2, document: { ...doc.document, name: 'Andere Version' } });
    await localDb.saveProject({ ...makeProject('p1', [{ id: 'i1' }]), name: 'Meine Version' });

    const info = await e.sync('p1');
    expect(info.phase).toBe('idle');
    expect(info.conflictCopy?.name).toMatch(/^Meine Version \(Konflikt /);
    expect((await loadLocal('p1')).name).toBe('Andere Version');
    const copy = await loadLocal(info.conflictCopy!.id);
    expect(copy.name).toBe(info.conflictCopy!.name);
    // the copy has its own image record with the same content
    const copyImage = await localDb.getImageBlob(copy.images[0]!.id);
    expect(copyImage?.projectId).toBe(copy.id);
    expect(await localDb.getSyncState(copy.id)).toBeNull();
    expect(await localDb.getSyncState('p1')).toMatchObject({ remoteRevision: 2, status: 'idle' });

    // afterwards everything is in sync again
    server.calls = [];
    await e.sync('p1');
    expect(server.calls).toEqual(['get:p1']);
  });

  it('uploads blobs reported by a 422 and retries the document', async () => {
    const server = new FakeServer();
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }]));
    const sha = await storeImage('p1', 'i1', 'jpeg-1');
    // the server claims to have the blob in the missing check, but not when writing
    server.api.findMissingBlobs = async () => [];
    const info = await engine(server).enable('p1');
    expect(info.phase).toBe('idle');
    expect(server.calls).toEqual(['put:p1@0', `upload:${sha.slice(0, 6)}`, 'put:p1@0']);
  });

  it('keeps failed uploads in the outbox with backoff (pending) and finishes later', async () => {
    const server = new FakeServer();
    server.failUploads = 1;
    const retries: number[] = [];
    let now = 1_000_000;
    const e = engine(server, { now: () => now, scheduleRetry: (_id, ms) => retries.push(ms) });
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }]));
    await storeImage('p1', 'i1', 'jpeg-1');

    const first = await e.enable('p1');
    expect(first).toMatchObject({ phase: 'pending', pendingUploads: 1 });
    expect(retries).toEqual([1000]);
    expect(server.docs.size).toBe(0);
    expect((await localDb.listOutbox('p1'))[0]).toMatchObject({ attempts: 1, lastError: 'Der Server ist nicht erreichbar.' });

    now += 1000;
    const second = await e.sync('p1');
    expect(second).toMatchObject({ phase: 'idle', remoteRevision: 1, pendingUploads: 0 });
    expect(await localDb.listOutbox('p1')).toEqual([]);
  });

  it('loads cloud-import images via their URL and hashes them; unreachable ones are counted', async () => {
    const server = new FakeServer();
    const fetchImage = vi.fn(async (url: string) =>
      url.includes('ok') ? new Blob(['remote-image'], { type: 'image/jpeg' }) : null,
    );
    await localDb.saveProject(
      makeProject('p1', [
        { id: 'c1', path: 'https://immich.example/ok.jpg' },
        { id: 'c2', path: 'https://immich.example/gone.jpg' },
      ]),
    );
    const e = engine(server, { fetchImage });
    const info = await e.enable('p1');
    expect(info).toMatchObject({ phase: 'idle', unavailableImages: 1 });
    const stored = await localDb.getImageBlob('c1');
    expect(stored?.sha256).toBe(await sha256Hex(new Blob(['remote-image'])));
    const remote = server.docs.get('p1')!.document as unknown as BookProject;
    expect(remote.images[0]!.metadata).toMatchObject({ sha256: stored!.sha256, path: '' });
    expect(remote.images[1]!.metadata.sha256).toBeUndefined();

    // unreachable images are not fetched again in the same session
    await e.sync('p1');
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it('syncs the project without an original the server refuses', async () => {
    const server = new FakeServer();
    const good = await storeImage('p1', 'i1', 'jpeg-ok');
    const bad = await storeImage('p1', 'i2', 'jpeg-broken');
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }, { id: 'i2' }]));
    const upload = server.api.uploadBlob;
    server.api.uploadBlob = async (sha256, blob, type) => {
      if (sha256 === bad) throw new BlobRejectedError(415, 'Die Datei ist kein lesbares Bild.');
      return upload(sha256, blob, type);
    };
    const info = await engine(server).enable('p1');
    expect(info).toMatchObject({ phase: 'idle', remoteRevision: 1, unavailableImages: 1 });
    expect(info.message).toBeUndefined();
    const remote = server.docs.get('p1')!.document as unknown as BookProject;
    expect(remote.images.map((i) => i.metadata.sha256)).toEqual([good, undefined]);
    expect(await localDb.listOutbox('p1')).toEqual([]);
  });

  it('reports a missing login and does not touch the base', async () => {
    const server = new FakeServer();
    server.api.findMissingBlobs = async () => {
      throw new AuthRequiredError();
    };
    await localDb.saveProject(makeProject('p1', [{ id: 'i1' }]));
    await storeImage('p1', 'i1', 'jpeg-1');
    const info = await engine(server).enable('p1');
    expect(info).toMatchObject({ phase: 'error', needsLogin: true });
    expect(await localDb.getSyncState('p1')).toMatchObject({ base: null, status: 'error' });
  });

  it('does not overwrite unsaved editor edits when pulling', async () => {
    const server = new FakeServer();
    let open: BookProject | null = null;
    const e = engine(server, { getOpenProject: () => open });
    await localDb.saveProject(makeProject('p1'));
    await e.enable('p1');
    const doc = server.docs.get('p1')!;
    server.docs.set('p1', { revision: 2, document: { ...doc.document, name: 'Remote' } });
    open = { ...makeProject('p1'), name: 'noch nicht gespeichert' };

    const info = await e.sync('p1');
    expect(info.phase).toBe('pending');
    expect((await loadLocal('p1')).name).toBe('Urlaub');
  });

  it('serialises runs per project', async () => {
    const server = new FakeServer();
    const e = engine(server);
    await localDb.saveProject(makeProject('p1'));
    await e.enable('p1');
    server.calls = [];
    await Promise.all([e.sync('p1'), e.sync('p1'), e.sync('p1')]);
    expect(server.calls).toEqual(['get:p1', 'get:p1']); // one run + one follow-up
  });
});
