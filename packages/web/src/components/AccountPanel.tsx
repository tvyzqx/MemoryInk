import { useCallback, useEffect, useState } from 'react';
import { getSession, AuthRequiredError, type AuthMode } from '../api/client';
import { ACCOUNT_EXPORT_URL, formatBytes, getAccount, type AccountInfo } from '../api/account';
import { deleteAccountCloudData, prepareAccountDataDeletion, useSyncStore } from '../sync/runtime';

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
  const syncedCount = useSyncStore((s) => s.syncedIds.length);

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
  }, [load, syncedCount]);

  if (!account) return null;
  const { storage } = account;
  if (authMode === 'none' && storage.blobs === 0 && storage.projects === 0) return null;

  const quota = storage.quotaBytes;
  const share = quota ? Math.min(1, storage.usedBytes / quota) : 0;

  return (
    <div className="card" style={{ maxWidth: '600px', width: '100%' }} data-testid="account-panel">
      <h3 style={{ marginBottom: 'var(--spacing-sm)' }}>Cloud-Konto{authMode !== 'none' ? ` „${account.user.name}“` : ''}</h3>
      <div style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }} data-testid="account-storage">
        {formatBytes(storage.usedBytes)} {quota ? `von ${formatBytes(quota)} ` : ''}belegt · {storage.projects} Projekt
        {storage.projects === 1 ? '' : 'e'}, {storage.blobs} Bild{storage.blobs === 1 ? '' : 'er'}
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
          disabled={storage.blobs === 0 && storage.projects === 0}
        >
          Cloud-Daten löschen …
        </button>
      </div>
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
        `Gelöscht: ${result.projects} Projekt${result.projects === 1 ? '' : 'e'} und ${result.blobs} Bild${result.blobs === 1 ? '' : 'er'} (${formatBytes(result.bytes)}). Die Projekte auf diesem Gerät bleiben als lokale Projekte erhalten.`,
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
              Geräten ebenso (ohne Synchronisation). Vorher am besten „Alle Daten herunterladen“.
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
