/**
 * Wiring of the sync engine into the app: triggers (auto-save, open, focus, online, interval),
 * status for the UI and the list of cloud projects that are not on this device.
 */
import { create } from 'zustand';
import { applyMergeConflict, type BookProject, type MergeConflict } from '@memoryink/core';
import * as localDb from '../store/local-db.js';
import * as syncApi from '../api/sync.js';
import { apiFetch, isApiUrl, AuthRequiredError } from '../api/client.js';
import { sha256Hex } from '../utils/hash.js';
import { SyncEngine, type SyncInfo } from './engine.js';
import { useAppStore, setObjectUrl, getObjectUrl, replaceProjectFromSync, restoreProjectFromSync } from '../store/index.js';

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
}

export const useSyncStore = create<SyncUiState>(() => ({
  infos: {},
  syncedIds: [],
  remoteOnly: [],
  remoteError: null,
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
    if (!getObjectUrl(imageId)) setObjectUrl(imageId, URL.createObjectURL(blob));
    const open = useAppStore.getState().project;
    if (open?.id === projectId) replaceProjectFromSync(withObjectUrls(open), { keepHistory: true });
  },
  onInfo: (projectId, info) => {
    useSyncStore.setState((s) => ({ infos: { ...s.infos, [projectId]: info } }));
  },
  scheduleRetry: (projectId, delayMs) => schedule(projectId, Math.max(delayMs, 250)),
});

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
  if (open?.id === projectId && info.phase === 'idle') void syncEngine.downloadMissingImages(projectId);
  return info;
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

export async function disableSync(projectId: string): Promise<void> {
  await syncEngine.disable(projectId);
  await refreshSyncedIds();
}

async function refreshSyncedIds(): Promise<void> {
  const projects = await localDb.listProjects();
  const ids: string[] = [];
  for (const p of projects) if (await isSyncEnabled(p.id)) ids.push(p.id);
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
  const overwritten = (await localDb.listOverwritten(projectId)).length;
  useSyncStore.setState((s) => {
    const info = s.infos[projectId];
    return info ? { infos: { ...s.infos, [projectId]: { ...info, overwritten } } } : s;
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
  if (entry.conflict.images?.length) void syncEngine.downloadMissingImages(entry.projectId);
  return true;
}

/** Hide one entry (or all entries of the project) without restoring */
export async function dismissOverwritten(projectId: string, id?: number): Promise<void> {
  if (id === undefined) await localDb.clearOverwritten(projectId);
  else await localDb.removeOverwritten(id);
  await updateOverwrittenCount(projectId);
}

/** Cloud projects that are not on this device (start screen) */
export async function refreshRemoteProjects(): Promise<void> {
  try {
    const { projects } = await syncApi.listRemoteProjects();
    const local = new Set((await localDb.listProjects()).map((p) => p.id));
    useSyncStore.setState({ remoteOnly: projects.filter((p) => !p.deleted && !local.has(p.id)), remoteError: null });
  } catch (err) {
    useSyncStore.setState({
      remoteOnly: [],
      remoteError: err instanceof AuthRequiredError ? 'login' : null,
    });
  }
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

  const pullOpen = () => {
    const id = useAppStore.getState().project?.id;
    if (id) void isSyncEnabled(id).then((enabled) => enabled && schedule(id, 0));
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
