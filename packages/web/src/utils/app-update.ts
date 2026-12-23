/**
 * New versions of the installed app. The service worker (vite-plugin-pwa, autoUpdate) stores a new
 * version in the background and takes over at once, but a page that is already open keeps running
 * the old code — on phones for days, because Safari only brings the tab back to the front.
 * So: look for a new version when the page becomes visible, and reload or offer to.
 */

export interface AppUpdateOptions {
  container: Pick<ServiceWorkerContainer, 'controller' | 'register' | 'addEventListener'>;
  doc: Pick<Document, 'visibilityState' | 'addEventListener'>;
  /** Nothing would be lost by a reload (start screen, not touched yet) */
  canReloadSilently: () => boolean;
  reload: () => void;
  /** A new version is ready, the user decides when to reload */
  onUpdateReady: () => void;
  now?: () => number;
}

/** Pause between two checks when switching back and forth between apps */
export const UPDATE_CHECK_PAUSE_MS = 60_000;

export async function watchForUpdates({ container, doc, canReloadSilently, reload, onUpdateReady, now = Date.now }: AppUpdateOptions): Promise<void> {
  // The version this page was loaded with; null: first visit, nothing to replace
  let running = container.controller;
  let done = false;

  const compare = () => {
    const current = container.controller;
    if (done || !current || current === running) return;
    if (!running) {
      running = current; // first installation takes over the page
      return;
    }
    done = true;
    if (canReloadSilently()) reload();
    else onUpdateReady();
  };
  container.addEventListener('controllerchange', compare);

  // „none“: ask the server for sw.js, never the browser cache
  const registration = await container.register('/sw.js', { scope: '/', updateViaCache: 'none' });

  let lastCheck = now();
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    compare(); // the event may have been missed while the page was frozen
    if (now() - lastCheck < UPDATE_CHECK_PAUSE_MS) return;
    lastCheck = now();
    // offline: next time
    registration.update().catch(() => undefined);
  });
}
