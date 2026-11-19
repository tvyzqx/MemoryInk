import { useEffect, useRef, useState } from 'react';
import { API_BASE, loginWithToken, type AuthMode, type SessionInfo } from '../api/client';

interface LoginDialogProps {
  authMode: AuthMode;
  onLoggedIn: (session: SessionInfo) => void;
  onCancel: () => void;
  /** What the login is for (wording only) */
  purpose?: 'export' | 'sync' | 'account';
}

/**
 * Login before the export (and later the sync).
 * token: enter the access token from `memoryink user add <name>`.
 * proxy: the reverse proxy (Authelia, Authentik …) handles the login.
 */
export function LoginDialog({ authMode, onLoggedIn, onCancel, purpose = 'export' }: LoginDialogProps) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onLoggedIn(await loginWithToken(token));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="card modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
        style={{ maxWidth: '420px', width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="login-title" style={{ marginBottom: 'var(--spacing-md)' }}>
          {purpose === 'sync' ? 'Für die Cloud anmelden' : purpose === 'account' ? 'Anmelden' : 'Beim Export-Server anmelden'}
        </h3>

        {authMode === 'proxy' ? (
          <>
            <p style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
              Dieser Server erwartet eine Anmeldung über den Reverse-Proxy (z. B. Authelia oder Authentik). Öffne den
              Server, melde dich dort an und versuche den Export danach erneut.
            </p>
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={onCancel}>
                Abbrechen
              </button>
              <a className="btn btn-primary" href={`${API_BASE}/session`} target="_blank" rel="noreferrer">
                Zur Anmeldung
              </a>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <p style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
              {purpose === 'account'
                ? 'Mit dem Zugangs-Token deines Cloud-Kontos anmelden.'
                : `${purpose === 'sync' ? 'Für die Sicherung in der Cloud' : 'Für den Export'} ist eine Anmeldung nötig.`}{' '}
              Das Zugangs-Token erhältst du von der Person, die den Server betreibt (<code>memoryink user add &lt;name&gt;</code>
              ).{' '}
              {purpose === 'sync'
                ? 'Projekt und Originalbilder werden auf diesem Server gespeichert.'
                : purpose === 'export'
                  ? 'Deine Fotos bleiben im Browser und werden nur für den Export übertragen.'
                  : ''}{' '}
              Dieser Browser bleibt danach angemeldet, bis du dich abmeldest. Weitere Geräte meldest du einfach über einen
              Anmeldelink im Konto-Menü an.
            </p>
            <label className="section-title" htmlFor="login-token">
              Zugangs-Token
            </label>
            <input
              ref={inputRef}
              id="login-token"
              type="password"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="mi_…"
              style={{
                width: '100%',
                padding: 'var(--spacing-sm)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                marginBottom: 'var(--spacing-sm)',
                fontFamily: 'monospace',
              }}
            />
            {error && (
              <div role="alert" style={{ color: '#c0392b', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
                {error}
              </div>
            )}
            <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end', marginTop: 'var(--spacing-md)' }}>
              <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
                Abbrechen
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !token.trim()}>
                {busy ? 'Anmelden …' : 'Anmelden'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
