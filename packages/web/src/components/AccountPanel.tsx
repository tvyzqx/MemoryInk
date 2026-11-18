import { useCallback, useEffect, useRef, useState } from 'react';
import { getSession, AuthRequiredError, type AuthMode } from '../api/client';
import {
  ACCOUNT_EXPORT_URL,
  formatBytes,
  getAccount,
  importAccountZip,
  type AccountImportReport,
  type AccountInfo,
} from '../api/account';
import {
  deleteAccountCloudData,
  localCopiesOf,
  prepareAccountDataDeletion,
  reconnectProjects,
  refreshRemoteProjects,
  syncLibraryNow,
  useSyncStore,
} from '../sync/runtime';
import { TemplateLibraryDialog, useTemplateLibraryCounts } from './TemplateLibraryDialog';

const backdropStyle = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(0, 0, 0, 0.45)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 1000,
  padding: 'var(--spacing-md)',
} as const;

/**
 * Cloud account on the start screen (stage 6): storage and quota, download of all data (ZIP)
 * and „Cloud-Daten löschen“. Shown when logged in (token/proxy) or, without login, once the
 * server holds data of the implicit user.
 */
export function AccountPanel() {
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryCounts = useTemplateLibraryCounts();
  const fileInput = useRef<HTMLInputElement>(null);
  const syncedCount = useSyncStore((s) => s.syncedIds.length);
  // Template counts change with the library sync
  const libraryAt = useSyncStore((s) => s.library.at);

  const load = useCallback(async () => {
    const session = await getSession();
    if (!session?.authenticated) {
      setAccount(null);
      return;
    }
    setAuthMode(session.authMode);
    try {
      setAccount(await getAccount());
    } catch (err) {
      if (err instanceof AuthRequiredError) setAccount(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, syncedCount, libraryAt]);

  if (!account) return null;
  const { storage } = account;
  const templates = (storage.pageTemplates ?? 0) + (storage.bookTemplates ?? 0);
  if (authMode === 'none' && storage.blobs === 0 && storage.projects === 0 && templates === 0) return null;

  const quota = storage.quotaBytes;
  const share = quota ? Math.min(1, storage.usedBytes / quota) : 0;

  return (
    <div className="card" style={{ maxWidth: '600px', width: '100%' }} data-testid="account-panel">
      <h3 style={{ marginBottom: 'var(--spacing-sm)' }}>Cloud-Konto{authMode !== 'none' ? ` „${account.user.name}“` : ''}</h3>
      <div style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }} data-testid="account-storage">
        {formatBytes(storage.usedBytes)} {quota ? `von ${formatBytes(quota)} ` : ''}belegt · {storage.projects} Projekt
        {storage.projects === 1 ? '' : 'e'}, {storage.blobs} Bild{storage.blobs === 1 ? '' : 'er'}
        {storage.pageTemplates !== undefined && (
          <span data-testid="account-templates">
            {' '}
            · {storage.pageTemplates} Seitenvorlage{storage.pageTemplates === 1 ? '' : 'n'}, {storage.bookTemplates ?? 0}{' '}
            Buch-Template{storage.bookTemplates === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {quota !== null && (
        <div
          role="meter"
          aria-label="Belegter Cloud-Speicher"
          aria-valuemin={0}
          aria-valuemax={quota}
          aria-valuenow={storage.usedBytes}
          style={{ height: '6px', background: 'var(--color-border)', borderRadius: '3px', marginBottom: 'var(--spacing-md)' }}
        >
          <div
            style={{
              width: `${(share * 100).toFixed(1)}%`,
              height: '100%',
              borderRadius: '3px',
              background: share > 0.9 ? 'var(--color-danger)' : 'var(--color-primary)',
            }}
          />
        </div>
      )}
      <div style={{ display: 'flex', gap: 'var(--spacing-sm)', flexWrap: 'wrap' }}>
        <a className="btn btn-secondary" href={ACCOUNT_EXPORT_URL} download data-testid="account-export">
          Alle Daten herunterladen (ZIP)
        </a>
        <button
          className="btn btn-secondary"
          style={{ color: 'var(--color-danger)' }}
          onClick={() => setDeleting(true)}
          disabled={storage.blobs === 0 && storage.projects === 0 && templates === 0}
        >
          Cloud-Daten löschen …
        </button>
        {libraryCounts.templates > 0 && (
          <button className="btn btn-secondary" onClick={() => setLibraryOpen(true)} data-testid="account-templates-manage">
            Eigene Vorlagen …
            {libraryCounts.conflicts > 0 && (
              <span
                style={{
                  marginLeft: 'var(--spacing-xs)',
                  padding: '0 0.4em',
                  borderRadius: '0.6em',
                  background: 'var(--color-danger)',
                  color: '#fff',
                  fontSize: '0.75rem',
                }}
                title="Auf zwei Geräten geändert"
                data-testid="account-templates-conflicts"
              >
                {libraryCounts.conflicts}
              </span>
            )}
          </button>
        )}
        <button className="btn btn-secondary" onClick={() => fileInput.current?.click()} data-testid="account-import">
          Aus ZIP wiederherstellen …
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".zip,application/zip"
          hidden
          data-testid="account-import-file"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = '';
            if (file) setImportFile(file);
          }}
        />
      </div>
      {libraryOpen && <TemplateLibraryDialog onClose={() => setLibraryOpen(false)} />}
      {importFile && (
        <ImportAccountDialog
          file={importFile}
          onDone={() => {
            setImportFile(null);
            void load();
          }}
        />
      )}
      {deleting && (
        <DeleteAccountDataDialog
          name={account.user.name}
          onDone={() => {
            setDeleting(false);
            void load();
          }}
        />
      )}
    </div>
  );
}

function DeleteAccountDataDialog({ name, onDone }: { name: string; onDone: () => void }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Originals that stay previews on this device; asked once more */
  const [missing, setMissing] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = async (acceptMissing: boolean) => {
    setError(null);
    try {
      if (!acceptMissing) {
        setBusy('Originale werden auf dieses Gerät geladen …');
        const prepared = await prepareAccountDataDeletion();
        if (prepared.missingOriginals > 0) {
          setMissing(prepared.missingOriginals);
          setBusy(null);
          return;
        }
      }
      setBusy('Cloud-Daten werden gelöscht …');
      const result = await deleteAccountCloudData(typed.trim());
      setDone(
        `Gelöscht: ${result.projects} Projekt${result.projects === 1 ? '' : 'e'} und ${result.blobs} Bild${result.blobs === 1 ? '' : 'er'} (${formatBytes(result.bytes)}). Die Projekte auf diesem Gerät bleiben als lokale Projekte erhalten; eigene Vorlagen bleiben auf den Geräten und werden beim nächsten Abgleich wieder gesichert.`,
      );
    } catch (err) {
      setError(
        err instanceof TypeError
          ? 'Der Server ist nicht erreichbar.'
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={backdropStyle} onClick={() => !busy && onDone()}>
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-account-title"
        style={{ maxWidth: '460px', width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="delete-account-title" style={{ marginBottom: 'var(--spacing-md)' }}>
          Cloud-Daten löschen
        </h3>
        {done ? (
          <>
            <p role="status" style={{ fontSize: '0.875rem' }}>
              {done}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'var(--spacing-md)' }}>
              <button className="btn btn-primary" onClick={onDone}>
                Schließen
              </button>
            </div>
          </>
        ) : (
          <>
            <p style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
              Alle Projekte und Originalbilder dieses Kontos werden vom Server gelöscht. Das lässt sich nicht
              rückgängig machen. Projekte auf diesem Gerät bleiben als lokale Projekte erhalten, auf anderen
              Geräten ebenso (ohne Synchronisation). Die Vorlagen-Bibliothek wird geleert; eigene Vorlagen bleiben auf
              den Geräten und werden beim nächsten Abgleich wieder gesichert. Vorher am besten „Alle Daten
              herunterladen“.
            </p>
            {missing !== null && (
              <p role="alert" style={{ fontSize: '0.875rem', color: 'var(--color-danger)', marginBottom: 'var(--spacing-sm)' }}>
                {missing} Bild{missing === 1 ? '' : 'er'} liegt auf diesem Gerät nur als Vorschau vor. Nach dem Löschen
                gibt es das Original nirgends mehr (außer auf einem anderen Gerät oder im ZIP).
              </p>
            )}
            <label className="section-title" htmlFor="delete-account-name">
              Zur Bestätigung den Kontonamen „{name}“ eingeben
            </label>
            <input
              id="delete-account-name"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              style={{
                width: '100%',
                padding: 'var(--spacing-sm)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                marginBottom: 'var(--spacing-sm)',
              }}
            />
            {busy && (
              <div role="status" style={{ fontSize: '0.875rem' }}>
                {busy}
              </div>
            )}
            {error && (
              <div role="alert" style={{ color: '#c0392b', fontSize: '0.875rem' }}>
                {error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end', marginTop: 'var(--spacing-md)' }}>
              <button className="btn btn-secondary" onClick={onDone} disabled={busy !== null}>
                Abbrechen
              </button>
              <button
                className="btn btn-primary"
                style={{ background: 'var(--color-danger)', borderColor: 'var(--color-danger)' }}
                disabled={busy !== null || typed.trim() !== name}
                onClick={() => void run(missing !== null)}
              >
                {missing !== null ? 'Trotzdem löschen' : 'Endgültig löschen'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ImportAccountDialog({ file, onDone }: { file: File; onDone: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AccountImportReport | null>(null);
  /** Local projects with an imported ID and the sync off */
  const [localCopies, setLocalCopies] = useState<string[]>([]);
  const [reconnected, setReconnected] = useState(false);

  const run = async () => {
    setError(null);
    setBusy('Hochladen … 0 %');
    try {
      const result = await importAccountZip(file, (share) => {
        setBusy(share < 1 ? `Hochladen … ${Math.round(share * 100)} %` : 'Wird eingespielt …');
      });
      setReport(result);
      const imported = result.projects
        .filter((p) => p.result === 'created' || p.result === 'revived')
        .map((p) => p.id);
      setLocalCopies(await localCopiesOf(imported));
      await refreshRemoteProjects({ full: true });
      void syncLibraryNow();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const reconnect = async () => {
    setBusy('Synchronisation wird eingeschaltet …');
    try {
      await reconnectProjects(localCopies);
      setReconnected(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const count = (r: string) => report?.projects.filter((p) => p.result === r).length ?? 0;
  const imported = count('created') + count('revived') + count('renamed');
  const missing = report?.projects.reduce((sum, p) => sum + (p.missingImages ?? 0), 0) ?? 0;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <div style={backdropStyle} onClick={() => !busy && onDone()}>
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-account-title"
        style={{ maxWidth: '480px', width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="import-account-title" style={{ marginBottom: 'var(--spacing-md)' }}>
          Aus ZIP wiederherstellen
        </h3>
        {report ? (
          <div role="status" style={{ fontSize: '0.875rem' }} data-testid="account-import-report">
            <p style={{ marginBottom: 'var(--spacing-sm)' }}>
              {plural(imported, 'Projekt', 'Projekte')} und {plural(report.images.imported, 'Bild', 'Bilder')} (
              {formatBytes(report.images.bytes)}) eingespielt.
              {count('exists') > 0 && ` ${plural(count('exists'), 'Projekt war', 'Projekte waren')} schon in der Cloud und ${count('exists') === 1 ? 'blieb' : 'blieben'} unverändert.`}
            </p>
            {report.templates && report.templates.pageTemplates + report.templates.bookTemplates + report.templates.skipped > 0 && (
              <p style={{ marginBottom: 'var(--spacing-sm)' }} data-testid="account-import-templates">
                Vorlagen: {plural(report.templates.pageTemplates, 'Seitenvorlage', 'Seitenvorlagen')} und{' '}
                {plural(report.templates.bookTemplates, 'Buch-Template', 'Buch-Templates')} eingespielt
                {report.templates.skipped > 0 && `, ${report.templates.skipped} schon vorhanden (unverändert)`}.
              </p>
            )}
            {count('renamed') > 0 && (
              <p style={{ marginBottom: 'var(--spacing-sm)' }}>
                {plural(count('renamed'), 'Projekt hat', 'Projekte haben')} eine neue ID bekommen (die alte gehört einem
                anderen Konto auf diesem Server).
              </p>
            )}
            {missing > 0 && (
              <p style={{ marginBottom: 'var(--spacing-sm)' }}>
                Für {plural(missing, 'Bild', 'Bilder')} enthielt die Datei kein Original. Geräte, die es haben, laden es beim
                nächsten Abgleich hoch.
              </p>
            )}
            {(count('invalid') > 0 || report.images.invalid > 0) && (
              <p role="alert" style={{ marginBottom: 'var(--spacing-sm)', color: 'var(--color-danger)' }}>
                Übersprungen (fehlerhaft): {plural(count('invalid'), 'Projekt', 'Projekte')},{' '}
                {plural(report.images.invalid, 'Bild', 'Bilder')}.
              </p>
            )}
            {localCopies.length > 0 &&
              (reconnected ? (
                <p style={{ marginBottom: 'var(--spacing-sm)' }}>
                  Die Synchronisation ist für {plural(localCopies.length, 'Projekt', 'Projekte')} auf diesem Gerät wieder an.
                </p>
              ) : (
                <p style={{ marginBottom: 'var(--spacing-sm)' }}>
                  {plural(localCopies.length, 'Projekt liegt', 'Projekte liegen')} auch auf diesem Gerät, ohne
                  Synchronisation. Wieder verbinden führt beide Stände zusammen.
                </p>
              ))}
          </div>
        ) : (
          <p style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            Spielt Projekte, Originalbilder und Vorlagen aus „{file.name}“ ({formatBytes(file.size)}) in dieses Konto ein. Projekte,
            die schon in der Cloud sind, bleiben unverändert; gelöschte werden wiederhergestellt.
          </p>
        )}
        {busy && (
          <div role="status" style={{ fontSize: '0.875rem' }} data-testid="account-import-progress">
            {busy}
          </div>
        )}
        {error && (
          <div role="alert" style={{ color: '#c0392b', fontSize: '0.875rem' }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end', marginTop: 'var(--spacing-md)' }}>
          {report ? (
            <>
              {localCopies.length > 0 && !reconnected && (
                <button className="btn btn-secondary" onClick={() => void reconnect()} disabled={busy !== null}>
                  Wieder verbinden
                </button>
              )}
              <button className="btn btn-primary" onClick={onDone} disabled={busy !== null}>
                Schließen
              </button>
            </>
          ) : (
            <>
              <button className="btn btn-secondary" onClick={onDone} disabled={busy !== null}>
                Abbrechen
              </button>
              <button className="btn btn-primary" onClick={() => void run()} disabled={busy !== null}>
                Importieren
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
