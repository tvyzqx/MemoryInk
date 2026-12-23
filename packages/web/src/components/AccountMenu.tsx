import { useEffect, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import { createLoginLink, getSession, logout, type SessionInfo } from '../api/client';
import { LoginDialog } from './LoginDialog';

const timeFormat = new Intl.DateTimeFormat('de-DE', { timeStyle: 'short' });

/** SVG data URL of a QR code for `text` */
export function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createDataURL(4, 2);
}

/**
 * Account in the header: log in (token), the logged-in name with „Anderes Gerät anmelden“
 * (one-time link and QR code) and „Abmelden“ (to use another account). After a login or logout
 * the app reloads, so sync, cloud account and imports start with the new identity.
 */
export function AccountMenu() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [linkError, setLinkError] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    getSession().then((s) => alive && setSession(s));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!session || session.authMode === 'none') return null;

  if (!session.authenticated) {
    if (session.authMode !== 'token') return null;
    return (
      <div className="account-menu">
        <button type="button" className="btn btn-secondary" data-testid="account-login" onClick={() => setLoginOpen(true)} aria-label="Anmelden" title="Anmelden">
          <span className="label-long">Anmelden</span>
          <span className="label-short" aria-hidden="true">👤</span>
        </button>
        {loginOpen && (
          <LoginDialog
            authMode="token"
            purpose="account"
            onCancel={() => setLoginOpen(false)}
            onLoggedIn={() => window.location.reload()}
          />
        )}
      </div>
    );
  }

  const name = session.user?.name ?? '';

  const makeLink = async () => {
    setBusy(true);
    setLinkError('');
    setCopied(false);
    try {
      setLink(await createLoginLink());
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    await logout();
    window.location.reload();
  };

  return (
    <div className="account-menu" ref={ref}>
      <button
        type="button"
        className="btn btn-secondary account-menu-button"
        data-testid="account-menu"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Konto ${name}`}
        title={`Angemeldet als ${name}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden="true">👤</span> <span className="account-menu-name">{name}</span>
      </button>

      {open && (
        <div className="card account-menu-popover" role="dialog" aria-label="Konto">
          <div style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            Angemeldet als <strong>{name}</strong>
          </div>

          {session.authMode === 'token' && (
            <>
              {link ? (
                <div data-testid="login-link" style={{ marginBottom: 'var(--spacing-sm)' }}>
                  <img
                    src={qrDataUrl(link.url)}
                    alt="QR-Code des Anmeldelinks"
                    width={176}
                    height={176}
                    style={{ display: 'block', margin: '0 auto var(--spacing-sm)', imageRendering: 'pixelated' }}
                  />
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginBottom: 'var(--spacing-xs)' }}>
                    Mit dem anderen Gerät scannen oder den Link dort öffnen. Er gilt einmal und bis{' '}
                    {timeFormat.format(new Date(link.expiresAt))} Uhr.
                  </p>
                  <div style={{ display: 'flex', gap: 'var(--spacing-xs)' }}>
                    <input
                      readOnly
                      value={link.url}
                      aria-label="Anmeldelink"
                      onFocus={(e) => e.currentTarget.select()}
                      style={{ flex: 1, minWidth: 0, fontSize: '0.75rem', padding: '4px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ fontSize: '0.75rem' }}
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(link.url);
                          setCopied(true);
                        } catch {
                          setCopied(false);
                        }
                      }}
                    >
                      {copied ? 'Kopiert' : 'Kopieren'}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: '100%', marginBottom: 'var(--spacing-sm)' }}
                  disabled={busy}
                  onClick={() => void makeLink()}
                >
                  Anderes Gerät anmelden (Link / QR-Code)
                </button>
              )}
              {linkError && (
                <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.8125rem', marginBottom: 'var(--spacing-sm)' }}>
                  {linkError}
                </div>
              )}
              <button type="button" className="btn btn-secondary" style={{ width: '100%' }} disabled={busy} onClick={() => void signOut()}>
                Abmelden
              </button>
              <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: 'var(--spacing-xs)' }}>
                Danach kannst du dich mit einem anderen Konto anmelden. Lokale Projekte bleiben in diesem Browser.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
