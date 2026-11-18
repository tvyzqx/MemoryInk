/**
 * Sync of the template library (own page templates and book templates) with the account.
 *
 * Runs automatically whenever the server is reachable and the user is logged in (or the server
 * runs without login). The last synced state (`base`) is kept per server and account in
 * localStorage; the merge works per template id (core: mergeLibraries). When both sides changed a
 * template, the other device's version keeps the id and this device's version stays as a copy.
 */
import { canonicalJson, mergeLibraries, sanitizeLibrary, type LibraryConflictCopy, type TemplateLibrary } from '@memoryink/core';
import type { GetLibraryResult, PutLibraryResult, RemoteLibrary } from '../api/library.js';

/** Persisted state of the last successful sync */
export interface LibrarySyncState {
  /** Server and account the base belongs to */
  account: string;
  revision: number;
  base: TemplateLibrary;
  /** Server time of the last sync (compared with `resetAt`) */
  syncedAt: string | null;
}

export interface LibrarySyncDeps {
  api: {
    getLibrary(knownRevision?: number): Promise<GetLibraryResult>;
    putLibrary(library: TemplateLibrary, baseRevision: number, deviceId?: string): Promise<PutLibraryResult>;
  };
  /** Server + account key; null if not logged in (nothing is synced) */
  account(): Promise<string | null>;
  /** Library of this device right now */
  local(): TemplateLibrary;
  /** Replace the library of this device */
  apply(library: TemplateLibrary): void;
  loadState(): LibrarySyncState | null;
  saveState(state: LibrarySyncState): void;
  deviceId?: () => string | undefined;
  /** Templates of this device kept as a copy after a conflict */
  onCopies?: (copies: LibraryConflictCopy[]) => void;
}

export type LibrarySyncResult =
  | { status: 'synced'; revision: number; pushed: boolean; pulled: boolean; copies: LibraryConflictCopy[] }
  | { status: 'login' };

const MAX_ATTEMPTS = 5;

const same = (a: TemplateLibrary, b: TemplateLibrary) => canonicalJson(a) === canonicalJson(b);

export class LibrarySync {
  private running: Promise<LibrarySyncResult> | null = null;
  private again = false;

  constructor(private readonly deps: LibrarySyncDeps) {}

  /** Run a sync; a call during a run starts one more run afterwards */
  sync(): Promise<LibrarySyncResult> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        let result: LibrarySyncResult;
        do {
          this.again = false;
          result = await this.run();
        } while (this.again);
        return result;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async run(): Promise<LibrarySyncResult> {
    const { deps } = this;
    const account = await deps.account();
    if (!account) return { status: 'login' };
    const stored = deps.loadState();
    let known = stored && stored.account === account ? stored : null;

    // Current server state (304: still the revision of our base)
    let remote: RemoteLibrary;
    const got = await deps.api.getLibrary(known?.revision);
    if (got.kind === 'unchanged' && known) {
      remote = { revision: known.revision, library: known.base, serverTime: null, resetAt: null };
    } else if (got.kind === 'ok') {
      remote = got.remote;
    } else {
      // 304 without a base cannot happen; read again without a revision
      const again = await deps.api.getLibrary();
      if (again.kind !== 'ok') throw new Error('Vorlagen konnten nicht geladen werden.');
      remote = again.remote;
    }

    const allCopies: LibraryConflictCopy[] = [];
    let pushed = false;
    let pulled = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      // Cloud data deleted (or a fresh server): no base, so nothing is deleted on this device
      if (known && (remote.revision < known.revision || (remote.resetAt && (!known.syncedAt || known.syncedAt < remote.resetAt)))) {
        known = null;
      }
      const local = sanitizeLibrary(deps.local()).library;
      const { library: merged, copies } = mergeLibraries(known?.base ?? null, local, remote.library);
      allCopies.push(...copies);
      if (!same(merged, local)) {
        deps.apply(merged);
        pulled = true;
      }
      if (same(merged, remote.library)) {
        deps.saveState({ account, revision: remote.revision, base: merged, syncedAt: remote.serverTime ?? known?.syncedAt ?? null });
        if (allCopies.length > 0) deps.onCopies?.(allCopies);
        return { status: 'synced', revision: remote.revision, pushed, pulled, copies: allCopies };
      }
      const put = await deps.api.putLibrary(merged, remote.revision, deps.deviceId?.());
      if (put.kind === 'ok') {
        deps.saveState({ account, revision: put.revision, base: merged, syncedAt: put.serverTime ?? remote.serverTime ?? null });
        if (allCopies.length > 0) deps.onCopies?.(allCopies);
        return { status: 'synced', revision: put.revision, pushed: true, pulled, copies: allCopies };
      }
      // Another device wrote in between: merge again against its state (our merged state is the new local)
      pushed = false;
      known = { account, revision: remote.revision, base: remote.library, syncedAt: remote.serverTime ?? known?.syncedAt ?? null };
      remote = put.remote;
    }
    throw new Error('Die Vorlagen ändern sich gerade auf einem anderen Gerät — bitte später erneut versuchen.');
  }
}
