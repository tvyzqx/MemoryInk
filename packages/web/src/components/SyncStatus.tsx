import { useState } from 'react';
import { useAppStore } from '../store';
import { useSyncStore, enableSync, disableSync, syncNow } from '../sync/runtime';
import { getSession, type AuthMode } from '../api/client';
import { LoginDialog } from './LoginDialog';

const timeFormat = new Intl.DateTimeFormat('de-DE', { timeStyle: 'short' });

/**
 * Cloud status of the open project in the header (stage 3, minimal):
 * opt-in per project, progress, errors with login/retry, hint about a conflict copy.
 */
export function SyncStatus() {
  const project = useAppStore((s) => s.project);
  const info = useSyncStore((s) => (project ? s.infos[project.id] : undefined));
  const [loginMode, setLoginMode] = useState<AuthMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  if (!project) return null;
  const id = project.id;

  const start = async () => {
    setBusy(true);
    try {
      const session = await getSession();
      if (!session) {
        window.alert('Der Server ist nicht erreichbar. Läuft die MemoryInk-API?');
        return;
      }
      if (session.authMode !== 'none' && !session.authenticated) {
        setLoginMode(session.authMode);
        return;
      }
      await enableSync(id);
    } finally {
      setBusy(false);
    }
  };

  const phase = info?.phase ?? 'off';
  let label: string;
  let tone = 'var(--color-text-muted)';
  switch (phase) {
    case 'off':
      label = 'Nur lokal';
      break;
    case 'syncing':
      label = info?.pendingUploads ? `${info.pendingUploads} Bild(er) werden hochgeladen …` : 'Wird synchronisiert …';
      break;
    case 'pending':
      label = info?.pendingUploads ? `${info.pendingUploads} Bild(er) ausstehend` : 'Ausstehend';
      break;
    case 'error':
      label = info?.needsLogin ? 'Cloud: Anmeldung nötig' : 'Cloud: Fehler';
      tone = '#c0392b';
      break;
    default:
      label = `In der Cloud${info?.lastSyncAt ? ` · ${timeFormat.format(new Date(info.lastSyncAt))}` : ''}`;
      tone = 'var(--color-success)';
  }

  return (
    <div style={{ marginLeft: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', position: 'relative' }}>
      <button
        type="button"
        data-testid="sync-status"
        data-phase={phase}
        data-revision={info?.remoteRevision ?? 0}
        onClick={() => setShowDetails((v) => !v)}
        style={{ background: 'none', border: 'none', color: tone, cursor: 'pointer', fontSize: '0.875rem' }}
        title={info?.message ?? label}
      >
        {phase === 'off' ? '○' : '☁'} {label}
      </button>

      {phase === 'off' && (
        <button className="btn btn-secondary" data-testid="sync-enable" onClick={() => void start()} disabled={busy}>
          In der Cloud sichern
        </button>
      )}
      {phase === 'error' && (
        <button
          className="btn btn-secondary"
          onClick={async () => {
            if (info?.needsLogin) {
              const session = await getSession();
              setLoginMode(session?.authMode ?? 'token');
            } else void syncNow(id);
          }}
        >
          {info?.needsLogin ? 'Anmelden' : 'Erneut versuchen'}
        </button>
      )}

      {info?.conflictCopy && (
        <span data-testid="sync-conflict" style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
          Konflikt: Kopie „{info.conflictCopy.name}“ angelegt
        </span>
      )}

      {showDetails && phase !== 'off' && (
        <div
          className="card"
          data-testid="sync-details"
          style={{ position: 'absolute', top: '100%', right: 0, zIndex: 50, minWidth: '280px', fontSize: '0.875rem' }}
        >
          {info?.message && <p style={{ marginBottom: '0.5rem' }}>{info.message}</p>}
          <p style={{ marginBottom: '0.5rem', color: 'var(--color-text-muted)' }}>
            Revision {info?.remoteRevision ?? 0}
            {info?.unavailableImages
              ? ` · ${info.unavailableImages} Bild(er) ohne Original (Cloud-Import), fehlen auf anderen Geräten`
              : ''}
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => void syncNow(id)}>
              Jetzt abgleichen
            </button>
            <button
              className="btn btn-secondary"
              onClick={() => {
                if (window.confirm('Synchronisation für dieses Projekt ausschalten? Die Kopie in der Cloud bleibt erhalten.')) {
                  void disableSync(id);
                  setShowDetails(false);
                }
              }}
            >
              Ausschalten
            </button>
          </div>
        </div>
      )}

      {loginMode && (
        <LoginDialog
          purpose="sync"
          authMode={loginMode}
          onCancel={() => setLoginMode(null)}
          onLoggedIn={() => {
            setLoginMode(null);
            void (phase === 'off' ? enableSync(id) : syncNow(id));
          }}
        />
      )}
    </div>
  );
}
