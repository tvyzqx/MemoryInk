import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './fonts';
import './styles/index.css';
import { startSync } from './sync/runtime';
import { installAppHeightVar } from './utils/viewport';
import { loginCodeFromUrl, loginWithLink } from './api/client';

function start() {
  startSync();
  installAppHeightVar();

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
