import { useAppStore } from '../store';

/** Messages that must be seen on every step (below the header, dismissible) */
export function NoticeBar() {
  const importError = useAppStore((s) => s.importError);
  const setImportError = useAppStore((s) => s.setImportError);

  if (!importError) return null;
  return (
    <div className="notice-bar">
      <div className="notice notice-error" role="alert" data-testid="import-error">
        <span className="notice-text">{importError}</span>
        <button type="button" className="btn btn-secondary" onClick={() => setImportError(null)} aria-label="Meldung schließen">
          ×
        </button>
      </div>
    </div>
  );
}
