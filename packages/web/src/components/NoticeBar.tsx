import { useState } from 'react';
import { useAppStore } from '../store';

/** Messages that must be seen on every step (below the header, dismissible) */
export function NoticeBar() {
  const importError = useAppStore((s) => s.importError);
  const setImportError = useAppStore((s) => s.setImportError);
  const updateReady = useAppStore((s) => s.updateReady);
  const [later, setLater] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const showUpdate = updateReady && !later;
  if (!importError && !showUpdate) return null;

  const reload = async () => {
    try {
      await useAppStore.getState().saveOpenProject();
      window.location.reload();
    } catch {
      setSaveError(true); // a reload now would lose the last changes
    }
  };

  return (
    <div className="notice-bar">
      {importError && (
        <div className="notice notice-error" role="alert" data-testid="import-error">
          <span className="notice-text">{importError}</span>
          <button type="button" className="btn btn-secondary" onClick={() => setImportError(null)} aria-label="Meldung schließen">
            ×
          </button>
        </div>
      )}
      {showUpdate && (
        <div className="notice" role="status" data-testid="update-ready">
          <span className="notice-text">
            {saveError ? 'Das Buch konnte nicht gespeichert werden, daher wurde nicht neu geladen.' : 'Eine neue Version von MemoryInk ist da.'}
          </span>
          <button type="button" className="btn btn-primary" onClick={() => void reload()}>
            {saveError ? 'Erneut versuchen' : 'Neu laden'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setLater(true)}>
            Später
          </button>
        </div>
      )}
    </div>
  );
}
