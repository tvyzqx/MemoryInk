import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './fonts';
import './styles/index.css';
import { startSync } from './sync/runtime';
import { installAppHeightVar } from './utils/viewport';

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
