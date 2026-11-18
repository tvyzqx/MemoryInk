import { describe, it, expect } from 'vitest';
import { canonicalJson, emptyLibrary, type PageTemplate, type TemplateLibrary } from '@memoryink/core';
import { LibrarySync, type LibrarySyncState } from './library.js';
import type { GetLibraryResult, PutLibraryResult } from '../api/library.js';

const page = (id: string, name = id): PageTemplate => ({
  id,
  name,
  category: 'custom',
  slots: [{ id: 's', type: 'image', x: 0, y: 0, width: 100, height: 100 }],
});
const lib = (...pages: PageTemplate[]): TemplateLibrary => ({ pageTemplates: pages, bookTemplates: [] });
const names = (l: TemplateLibrary) => l.pageTemplates.map((t) => t.name);

/** In-memory server with revisions and resetAt */
class FakeServer {
  revision = 0;
  library: TemplateLibrary = emptyLibrary();
  resetAt: string | null = null;
  clock = 1000;
  puts = 0;
  /** Called before a PUT is answered (simulate another device writing in between) */
  beforePut: (() => void) | null = null;
  time() {
    return new Date(this.clock++ * 1000).toISOString();
  }
  write(library: TemplateLibrary) {
    this.library = structuredClone(library);
    this.revision++;
  }
  reset() {
    this.library = emptyLibrary();
    this.revision++;
    this.resetAt = this.time();
  }
  api = {
    getLibrary: async (known?: number): Promise<GetLibraryResult> => {
      if (known === this.revision) return { kind: 'unchanged' };
      return { kind: 'ok', remote: { revision: this.revision, library: structuredClone(this.library), serverTime: this.time(), resetAt: this.resetAt } };
    },
    putLibrary: async (library: TemplateLibrary, base: number): Promise<PutLibraryResult> => {
      this.puts++;
      const hook = this.beforePut;
      this.beforePut = null;
      hook?.();
      if (base !== this.revision) {
        return { kind: 'conflict', remote: { revision: this.revision, library: structuredClone(this.library), serverTime: this.time(), resetAt: this.resetAt } };
      }
      this.write(library);
      return { kind: 'ok', revision: this.revision, serverTime: this.time() };
    },
  };
}

/** A device with its own library and stored sync state */
function device(server: FakeServer, initial: TemplateLibrary = emptyLibrary(), account = 'srv|anna') {
  const d = {
    library: structuredClone(initial),
    state: null as LibrarySyncState | null,
    account: account as string | null,
    copies: [] as string[],
  };
  const sync = new LibrarySync({
    api: server.api,
    account: async () => d.account,
    local: () => d.library,
    apply: (l) => {
      d.library = structuredClone(l);
    },
    loadState: () => (d.state ? structuredClone(d.state) : null),
    saveState: (s) => {
      d.state = structuredClone(s);
    },
    onCopies: (c) => d.copies.push(...c.map((x) => x.name)),
  });
  return Object.assign(d, { sync: () => sync.sync() });
}

describe('LibrarySync', () => {
  it('uploads the first library and brings it to a second device (union without base)', async () => {
    const server = new FakeServer();
    const a = device(server, lib(page('custom-a', 'A')));
    const b = device(server, lib(page('custom-b', 'B')));
    expect(await a.sync()).toMatchObject({ status: 'synced', revision: 1, pushed: true });
    expect(await b.sync()).toMatchObject({ status: 'synced', revision: 2, pushed: true, pulled: true });
    expect(names(b.library)).toEqual(['A', 'B']);
    expect(await a.sync()).toMatchObject({ revision: 2, pulled: true, pushed: false });
    expect(names(a.library)).toEqual(['A', 'B']);
    // nothing changed: one GET with If-None-Match, no PUT
    const puts = server.puts;
    expect(await a.sync()).toMatchObject({ revision: 2, pushed: false, pulled: false });
    expect(server.puts).toBe(puts);
  });

  it('applies deletions of other devices and keeps both versions on a conflict', async () => {
    const server = new FakeServer();
    const a = device(server, lib(page('custom-a', 'A'), page('custom-b', 'B')));
    await a.sync();
    const b = device(server);
    await b.sync();
    // A deletes B and edits A; B edits A differently
    a.library = lib(page('custom-a', 'A von a'));
    await a.sync();
    b.library = lib(page('custom-a', 'A von b'), page('custom-b', 'B'));
    await b.sync();
    expect(names(b.library)).toEqual(['A von a', 'A von b (dieses Gerät)']);
    expect(b.copies).toEqual(['A von b (dieses Gerät)']);
    await a.sync();
    expect(canonicalJson(a.library)).toBe(canonicalJson(b.library));
  });

  it('merges again when another device writes during the upload', async () => {
    const server = new FakeServer();
    const a = device(server, lib(page('custom-a', 'A')));
    await a.sync();
    a.library = lib(page('custom-a', 'A'), page('custom-c', 'C'));
    server.beforePut = () => server.write(lib(page('custom-a', 'A'), page('custom-d', 'D')));
    expect(await a.sync()).toMatchObject({ status: 'synced', revision: 3, pushed: true });
    expect(names(a.library)).toEqual(['A', 'D', 'C']);
    expect(names(server.library)).toEqual(['A', 'D', 'C']);
  });

  it('keeps the templates of the device after „Cloud-Daten löschen“ and uploads them again', async () => {
    const server = new FakeServer();
    const a = device(server, lib(page('custom-a', 'A')));
    await a.sync();
    server.reset();
    await a.sync();
    expect(names(a.library)).toEqual(['A']);
    expect(names(server.library)).toEqual(['A']);
  });

  it('does not use the base of another account and does nothing without login', async () => {
    const server = new FakeServer();
    const a = device(server, lib(page('custom-a', 'A')));
    await a.sync();
    // other account (empty library on the server): the base of anna must not delete A
    const other = new FakeServer();
    const switched = device(other, a.library, 'srv|ben');
    switched.state = a.state;
    await switched.sync();
    expect(names(switched.library)).toEqual(['A']);
    switched.account = null;
    expect(await switched.sync()).toEqual({ status: 'login' });
  });
});
