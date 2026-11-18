/**
 * Wiring of the sync engine into the app: triggers (auto-save, open, focus, online, interval),
 * status for the UI and the list of cloud projects that are not on this device.
 */
import { create } from 'zustand';
import { applyMergeConflict, type BookProject, type MergeConflict } from '@memoryink/core';
import * as localDb from '../store/local-db.js';
import * as syncApi from '../api/sync.js';
import * as accountApi from '../api/account.js';
import { API_BASE, apiFetch, getSession, isApiUrl, AuthRequiredError } from '../api/client.js';
import * as libraryApi from '../api/library.js';
import { LibrarySync, type LibrarySyncState } from './library.js';
import { sha256Hex } from '../utils/hash.js';
import { SyncEngine, type SyncInfo } from './engine.js';
import {
  useAppStore,
  setObjectUrl,
  getObjectUrl,
  revokeObjectUrl,
  replaceProjectFromSync,
  restoreProjectFromSync,
} from '../store/index.js';

/** Bundle edits: sync this long after the last change (auto-save runs after 500 ms) */
const PUSH_DELAY_MS = 2000;
/** Pull interval while a synced project is open */
const PULL_INTERVAL_MS = 60_000;

interface SyncUiState {
  /** Status per project id */
  infos: Record<string, SyncInfo>;
  /** Projects with sync switched on (for the cloud symbol on the start screen) */
  syncedIds: string[];
  /** Cloud projects that are not on this device */
  remoteOnly: syncApi.RemoteProjectInfo[];
  remoteError: string | null;
  /** Notice on the start screen (e.g. a project deleted everywhere from another device) */
  notice: string | null;
  /** Template library: synced with the account, needs a login, or unreachable */
  library: { status: 'unknown' | 'synced' | 'login' | 'error'; at?: number; error?: string };
}

export const useSyncStore = create<SyncUiState>(() => ({
  infos: {},
  syncedIds: [],
  remoteOnly: [],
  remoteError: null,
  notice: null,
  library: { status: 'unknown' },
}));

function deviceId(): string | undefined {
  try {
    const key = 'memoryink:device';
    let id = localStorage.getItem(key);
    if (!id) {
      id = `dev-${crypto.randomUUID().slice(0, 18)}`;
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return undefined;
  }
}

async function fetchImage(url: string): Promise<Blob | null> {
  const res = isApiUrl(url) ? await apiFetch(url) : await fetch(url, { credentials: 'include' });
  return res.ok ? res.blob() : null;
}

/** Point the editor's images to object URLs of the local originals */
function withObjectUrls(project: BookProject): BookProject {
  return {
    ...project,
    images: project.images.map((img) => {
      const url = getObjectUrl(img.id);
      return url ? { ...img, metadata: { ...img.metadata, path: url } } : img;
    }),
  };
}

export const syncEngine = new SyncEngine({
  db: localDb,
  api: syncApi,
  hash: sha256Hex,
  fetchImage,
  deviceId: deviceId(),
  getOpenProject: () => useAppStore.getState().project,
  onRemoteApplied: async (project) => {
    const open = useAppStore.getState().project;
    if (open?.id === project.id) {
      const blobs = await localDb.getProjectImageBlobs(project.id);
      for (const b of blobs) if (!getObjectUrl(b.id)) setObjectUrl(b.id, URL.createObjectURL(b.blob));
      replaceProjectFromSync(withObjectUrls(project));
    }
    void refreshSavedProjects();
  },
  onImageDownloaded: (projectId, imageId, blob) => {
    // An original replaces a preview: new object URL
    revokeObjectUrl(imageId);
    setObjectUrl(imageId, URL.createObjectURL(blob));
    const open = useAppStore.getState().project;
    if (open?.id === projectId) replaceProjectFromSync(withObjectUrls(open), { keepHistory: true });
  },
  onLocalRemoved: (projectId) => void onLocalRemoved(projectId),
  onDetached: (projectId) => void onDetached(projectId),
  onInfo: (projectId, info) => {
    useSyncStore.setState((s) => ({ infos: { ...s.infos, [projectId]: info } }));
  },
  scheduleRetry: (projectId, delayMs) => schedule(projectId, Math.max(delayMs, 250)),
});

// ============================================
// Template library (own page templates and book templates)
// ============================================

const LIBRARY_SYNC_KEY = 'memoryink:library-sync';

/** True while the sync writes the library into the store (no push for that change) */
let applyingLibrary = false;

export const librarySync = new LibrarySync({
  api: libraryApi,
  account: async () => {
    const session = await getSession();
    if (!session) throw new Error('Server nicht erreichbar');
    if (!session.authenticated) return null;
    return `${API_BASE}|${session.user?.id ?? 'local'}`;
  },
  local: () => {
    const { customTemplates, customBookTemplates } = useAppStore.getState();
    return { pageTemplates: customTemplates, bookTemplates: customBookTemplates };
  },
  apply: (library) => {
    applyingLibrary = true;
    try {
      useAppStore.getState().setTemplateLibrary(library);
    } finally {
      applyingLibrary = false;
    }
  },
  loadState: () => {
    try {
      const raw = localStorage.getItem(LIBRARY_SYNC_KEY);
      return raw ? (JSON.parse(raw) as LibrarySyncState) : null;
    } catch {
      return null;
    }
  },
  saveState: (state) => {
    try {
      localStorage.setItem(LIBRARY_SYNC_KEY, JSON.stringify(state));
    } catch {
      /* quota / private mode: the next sync merges without a base (nothing is lost) */
    }
  },
  deviceId,
  onCopies: (copies) => {
    const names = copies.map((c) => `„${c.name}“`).join(', ');
    useSyncStore.setState({
      notice:
        copies.length === 1
          ? `Eine Vorlage wurde auch auf einem anderen Gerät geändert. Deine Fassung ist als ${names} gespeichert – unter „Eigene Vorlagen …“ im Cloud-Konto wählst du, welche bleibt.`
          : `${copies.length} Vorlagen wurden auch auf einem anderen Gerät geändert. Deine Fassungen sind gespeichert als ${names} – unter „Eigene Vorlagen …“ im Cloud-Konto wählst du, welche bleiben.`,
    });
  },
});

let libraryTimer: ReturnType<typeof setTimeout> | null = null;

/** Sync the template library now (errors only end up in the status) */
export async function syncLibraryNow(): Promise<void> {
  if (libraryTimer) {
    clearTimeout(libraryTimer);
    libraryTimer = null;
  }
  try {
    const result = await librarySync.sync();
    useSyncStore.setState({ library: { status: result.status, at: Date.now() } });
  } catch (err) {
    useSyncStore.setState({
      library: err instanceof AuthRequiredError ? { status: 'login' } : { status: 'error', error: err instanceof Error ? err.message : String(err) },
    });
  }
}

function scheduleLibrary(delayMs = PUSH_DELAY_MS): void {
  if (libraryTimer) clearTimeout(libraryTimer);
  libraryTimer = setTimeout(() => void syncLibraryNow(), delayMs);
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function schedule(projectId: string, delayMs = PUSH_DELAY_MS): void {
  const existing = timers.get(projectId);
  if (existing) clearTimeout(existing);
  timers.set(
    projectId,
    setTimeout(() => {
      timers.delete(projectId);
      void syncNow(projectId);
    }, delayMs),
  );
}

async function isSyncEnabled(projectId: string): Promise<boolean> {
  return (await localDb.getSyncState(projectId))?.enabled === true;
}

/** Sync a project now (no-op if its sync is off) */
export async function syncNow(projectId: string): Promise<SyncInfo> {
  const info = await syncEngine.sync(projectId);
  const open = useAppStore.getState().project;
  if (open?.id === projectId && info.phase === 'idle') void loadImages(projectId, info.offline);
  return info;
}

/** Stage 5: previews for images without a local original, originals for „Offline verfügbar halten“ */
async function loadImages(projectId: string, offline: boolean): Promise<void> {
  await syncEngine.loadPreviews(projectId);
  if (offline) await syncEngine.downloadOriginals(projectId);
}

/** „Offline verfügbar halten“ for a synced project */
export async function setOffline(projectId: string, offline: boolean): Promise<void> {
  await syncEngine.setOffline(projectId, offline);
}

/** Originals of these images (export without the server); returns how many are still missing */
export async function ensureOriginals(projectId: string, imageIds: ReadonlySet<string>): Promise<number> {
  return (await syncEngine.downloadOriginals(projectId, imageIds)).missing;
}

/** The project was deleted everywhere from another device: the local copy is gone */
async function onLocalRemoved(projectId: string): Promise<void> {
  const app = useAppStore.getState();
  const name = app.project?.id === projectId ? app.project.name : app.savedProjects.find((p) => p.id === projectId)?.name;
  // Object URLs and the open editor (the data in IndexedDB is already deleted)
  if (app.project?.id === projectId) for (const img of app.project.images) revokeObjectUrl(img.id);
  await app.deleteProject(projectId);
  useSyncStore.setState((s) => {
    const { [projectId]: _gone, ...infos } = s.infos;
    return {
      infos,
      syncedIds: s.syncedIds.filter((id) => id !== projectId),
      remoteOnly: s.remoteOnly.filter((p) => p.id !== projectId),
      notice: `„${name ?? 'Ein Projekt'}“ wurde auf einem anderen Gerät überall gelöscht und auf diesem Gerät entfernt.`,
    };
  });
}

/** The account's cloud data were deleted on another device: the project stays here, local only */
async function onDetached(projectId: string): Promise<void> {
  const app = useAppStore.getState();
  const name = app.project?.id === projectId ? app.project.name : app.savedProjects.find((p) => p.id === projectId)?.name;
  await refreshSyncedIds();
  useSyncStore.setState({
    notice: `Die Cloud-Daten wurden gelöscht. „${name ?? 'Ein Projekt'}“ ist jetzt nur noch auf diesem Gerät.`,
  });
}

/**
 * „Cloud-Daten löschen“ (stage 6): first the originals of all synced projects are loaded onto
 * this device (`missingOriginals` reports images that would stay previews), then the server data
 * are deleted and the sync of every local project is switched off.
 */
export async function prepareAccountDataDeletion(): Promise<{ projects: number; missingOriginals: number }> {
  let projects = 0;
  let missingOriginals = 0;
  for (const p of await localDb.listProjects()) {
    if (!(await isSyncEnabled(p.id))) continue;
    projects++;
    missingOriginals += (await syncEngine.downloadOriginals(p.id)).missing;
  }
  return { projects, missingOriginals };
}

export async function deleteAccountCloudData(confirmName: string): Promise<accountApi.DeletedAccountData> {
  const result = await accountApi.deleteAccountData(confirmName);
  for (const p of await localDb.listProjects()) {
    const state = await localDb.getSyncState(p.id);
    if (state) await syncEngine.detach(p.id);
  }
  await refreshSyncedIds();
  await refreshRemoteProjects({ full: true });
  return result;
}

/**
 * After an account import: local projects with the same ID whose sync is off (e.g. detached by
 * „Cloud-Daten löschen“) — `reconnect` switches it on again, which merges with the imported state.
 */
export async function localCopiesOf(ids: readonly string[]): Promise<string[]> {
  const wanted = new Set(ids);
  const result: string[] = [];
  for (const p of await localDb.listProjects()) {
    if (wanted.has(p.id) && !(await isSyncEnabled(p.id))) result.push(p.id);
  }
  return result;
}

export async function reconnectProjects(ids: readonly string[]): Promise<void> {
  for (const id of ids) await syncEngine.enable(id);
  await refreshSyncedIds();
  await refreshRemoteProjects({ full: true });
}

/** „In der Cloud sichern“ for a project */
export async function enableSync(projectId: string): Promise<SyncInfo> {
  // Make sure the latest editor state is in IndexedDB before the first upload
  const open = useAppStore.getState().project;
  if (open?.id === projectId) await localDb.saveProject(open);
  const info = await syncEngine.enable(projectId);
  await refreshSyncedIds();
  return info;
}

/**
 * Switch the sync off. Previews are not enough for a local-only project: the originals are
 * downloaded first, and the sync stays on if that fails.
 */
export async function disableSync(projectId: string): Promise<void> {
  const { missing } = await syncEngine.downloadOriginals(projectId);
  if (missing > 0) {
    throw new Error(
      `${missing} Original(e) konnten nicht geladen werden. Ohne sie bliebe auf diesem Gerät nur die Vorschau – die Synchronisation bleibt an.`,
    );
  }
  await syncEngine.disable(projectId);
  await refreshSyncedIds();
}

/** „Wiederherstellen“ of a project deleted in the cloud while this device had changes */
export async function restoreDeletedProject(projectId: string): Promise<SyncInfo> {
  return syncEngine.restoreDeleted(projectId);
}

/**
 * „Überall löschen“. `confirmNewer` is asked when the project changed on another device
 * meanwhile; returns false if nothing was deleted.
 */
export async function deleteEverywhere(projectId: string, confirmNewer: () => boolean): Promise<boolean> {
  let result = await syncEngine.deleteEverywhere(projectId);
  if (result.kind === 'conflict') {
    if (!confirmNewer()) return false;
    result = await syncEngine.deleteEverywhere(projectId, result.revision);
    if (result.kind === 'conflict') throw new Error('Das Projekt wird gerade auf einem anderen Gerät geändert. Bitte erneut versuchen.');
  }
  await useAppStore.getState().deleteProject(projectId);
  useSyncStore.setState((s) => ({
    syncedIds: s.syncedIds.filter((id) => id !== projectId),
    remoteOnly: s.remoteOnly.filter((p) => p.id !== projectId),
  }));
  return true;
}

async function refreshSyncedIds(): Promise<void> {
  const projects = await localDb.listProjects();
  const ids: string[] = [];
  for (const p of projects) {
    if (!(await isSyncEnabled(p.id))) continue;
    ids.push(p.id);
    // Status also for projects that are not open (e.g. „in der Cloud gelöscht“ on the start screen)
    if (!useSyncStore.getState().infos[p.id]) await syncEngine.refreshInfo(p.id);
  }
  useSyncStore.setState({ syncedIds: ids });
}

async function refreshSavedProjects(): Promise<void> {
  await useAppStore.getState().loadSavedProjects();
  await refreshSyncedIds();
}

// ============================================
// Overwritten units (stage 4): notice in the editor, restore one by one
// ============================================

export type OverwrittenEntry = localDb.OverwrittenEntry<MergeConflict>;

export function listOverwritten(projectId: string): Promise<OverwrittenEntry[]> {
  return localDb.listOverwritten<MergeConflict>(projectId);
}

async function updateOverwrittenCount(projectId: string): Promise<void> {
  const entries = await localDb.listOverwritten(projectId);
  const overwritten = entries.length;
  const overwrittenRemote = entries.filter((e) => e.remote).length;
  useSyncStore.setState((s) => {
    const info = s.infos[projectId];
    return info ? { infos: { ...s.infos, [projectId]: { ...info, overwritten, overwrittenRemote } } } : s;
  });
}

/**
 * „Zurückholen“: put the overwritten value into the open project (an undoable edit that is synced
 * like any other). Returns false if the page or image no longer exists (the entry stays).
 */
export async function restoreOverwritten(entry: OverwrittenEntry): Promise<boolean> {
  const open = useAppStore.getState().project;
  if (!open || open.id !== entry.projectId) return false;
  const next = applyMergeConflict(open, entry.conflict);
  if (!next) return false;
  // Images re-added by the restore: show the local original if there is one
  for (const img of entry.conflict.images ?? []) {
    if (getObjectUrl(img.id)) continue;
    const stored = await localDb.getImageBlob(img.id);
    if (stored) setObjectUrl(img.id, URL.createObjectURL(stored.blob));
  }
  restoreProjectFromSync(withObjectUrls(next));
  await localDb.removeOverwritten(entry.id);
  await updateOverwrittenCount(entry.projectId);
  if (entry.conflict.images?.length) void loadImages(entry.projectId, syncEngine.info(entry.projectId).offline);
  return true;
}

/** Hide one entry (or all entries of the project) without restoring */
export async function dismissOverwritten(projectId: string, id?: number): Promise<void> {
  if (id === undefined) await localDb.clearOverwritten(projectId);
  else await localDb.removeOverwritten(id);
  await updateOverwrittenCount(projectId);
}

/** All cloud projects of the account (stage 5: kept up to date with `since`) */
const remoteProjects = new Map<string, syncApi.RemoteProjectInfo>();
let remoteServerTime: string | null = null;
let remoteRefresh: Promise<void> | null = null;

/**
 * Cloud projects that are not on this device (start screen). The first call loads the whole
 * list, later calls only the changes since the server time of the previous one. Tombstones of
 * local synced projects run the deletion rule of the sync engine.
 */
export function refreshRemoteProjects(options: { full?: boolean } = {}): Promise<void> {
  if (remoteRefresh) return remoteRefresh;
  remoteRefresh = (async () => {
    try {
      const since = options.full ? undefined : (remoteServerTime ?? undefined);
      const { projects, serverTime, resetAt } = await syncApi.listRemoteProjects(since);
      if (!since) remoteProjects.clear();
      for (const p of projects) remoteProjects.set(p.id, p);
      remoteServerTime = serverTime;

      const local = new Set((await localDb.listProjects()).map((p) => p.id));
      for (const p of projects) {
        if (p.deleted && local.has(p.id)) void syncEngine.checkRemoteDeleted(p.id);
      }
      // Cloud data deleted on another device: copies synced before detach on their next run
      if (resetAt) {
        for (const id of local) {
          const state = await localDb.getSyncState(id);
          if (state?.enabled && (!state.lastSyncAt || state.lastSyncAt < resetAt)) void syncEngine.sync(id);
        }
      }
      useSyncStore.setState({
        remoteOnly: [...remoteProjects.values()]
          .filter((p) => !p.deleted && !local.has(p.id))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        remoteError: null,
      });
    } catch (err) {
      remoteServerTime = null;
      useSyncStore.setState({
        remoteOnly: [],
        remoteError: err instanceof AuthRequiredError ? 'login' : null,
      });
    } finally {
      remoteRefresh = null;
    }
  })();
  return remoteRefresh;
}

export function dismissNotice(): void {
  useSyncStore.setState({ notice: null });
}

/** Load a cloud project onto this device and open it */
export async function downloadRemoteProject(id: string): Promise<void> {
  const result = await syncApi.getRemoteProject(id);
  if (result.kind !== 'ok') throw new Error('Das Projekt ist nicht mehr in der Cloud.');
  await syncEngine.adoptRemote(result.doc);
  await refreshSavedProjects();
  await refreshRemoteProjects();
  await useAppStore.getState().openProject(id);
}

let started = false;

/** Install the triggers (once, from main.tsx) */
export function startSync(): void {
  if (started) return;
  started = true;

  // Opened/created project: load its status, pull, fetch missing originals
  useAppStore.subscribe(
    (s) => s.project?.id,
    (id) => {
      if (!id) return;
      void syncEngine.refreshInfo(id).then((info) => {
        if (info.phase !== 'off') void syncNow(id);
      });
    },
  );

  // Edits: push after the auto-save (bundled)
  useAppStore.subscribe(
    (s) => s.project,
    (project, previous) => {
      if (!project || project.id !== previous?.id) return;
      // In-memory list instead of an IndexedDB read per edit (zoom/pan changes the project continuously)
      if (useSyncStore.getState().syncedIds.includes(project.id)) schedule(project.id);
    },
  );

  // Template library: push edits (bundled), pull with the other triggers
  useAppStore.subscribe(
    (s) => [s.customTemplates, s.customBookTemplates] as const,
    () => {
      if (!applyingLibrary) scheduleLibrary();
    },
    { equalityFn: (a, b) => a[0] === b[0] && a[1] === b[1] },
  );
  void syncLibraryNow();

  const pullOpen = () => {
    void syncLibraryNow();
    const id = useAppStore.getState().project?.id;
    if (id) void isSyncEnabled(id).then((enabled) => enabled && schedule(id, 0));
    // Start screen: keep the list „In der Cloud“ current (only once it could be loaded)
    else if (remoteServerTime) void refreshRemoteProjects();
  };
  window.addEventListener('online', pullOpen);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullOpen();
  });
  setInterval(pullOpen, PULL_INTERVAL_MS);

  // Outbox left over from a previous visit
  void refreshSyncedIds().then(async () => {
    for (const id of useSyncStore.getState().syncedIds) {
      if ((await localDb.listOutbox(id)).length > 0) schedule(id, 0);
    }
  });
}
