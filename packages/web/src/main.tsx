import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './fonts';
import './styles/index.css';
import { useAppStore } from './store';
import { watchForUpdates } from './utils/app-update';
import { startSync } from './sync/runtime';
import { installAppHeightVar } from './utils/viewport';
import { loginCodeFromUrl, loginWithLink } from './api/client';

/** Vite's dev server has no service worker */
function installUpdates() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let touched = false;
  for (const type of ['pointerdown', 'keydown', 'drop'] as const) {
    window.addEventListener(type, () => (touched = true), { once: true, capture: true });
  }
  watchForUpdates({
    container: navigator.serviceWorker,
    doc: document,
    canReloadSilently: () => !touched && !useAppStore.getState().project,
    reload: () => window.location.reload(),
    onUpdateReady: () => useAppStore.setState({ updateReady: true }),
  }).catch((err) => console.warn('Service Worker:', err));
}

function start() {
  startSync();
  installAppHeightVar();
  installUpdates();

  const root = document.getElementById('root');
  if (root) {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  }
}

// Login link from another device (#login=…): log in first, so sync and account start logged in
const loginCode = loginCodeFromUrl();
if (loginCode) {
  // The code is single-use: remove it from the address bar and the history right away
  history.replaceState(null, '', window.location.pathname + window.location.search);
  loginWithLink(loginCode)
    .catch((err: unknown) => {
      setTimeout(() => window.alert(err instanceof Error ? err.message : String(err)), 0);
    })
    .finally(start);
} else {
  start();
}
