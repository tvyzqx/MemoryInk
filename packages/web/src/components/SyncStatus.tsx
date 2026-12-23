import { useEffect, useState } from 'react';
import { useAppStore } from '../store';
import {
  useSyncStore,
  enableSync,
  disableSync,
  syncNow,
  listOverwritten,
  restoreOverwritten,
  dismissOverwritten,
  setOffline,
  restoreDeletedProject,
  syncLibraryNow,
  type OverwrittenEntry,
} from '../sync/runtime';
import { describeConflict } from '../sync/describe';
import { getSession, type AuthMode } from '../api/client';
import { LoginDialog } from './LoginDialog';

const timeFormat = new Intl.DateTimeFormat('de-DE', { timeStyle: 'short' });

/**
 * Cloud status of the open project in the header: opt-in per project, progress, errors with
 * login/retry, and the notice about units of another device overwritten by a merge (stage 4).
 */
export function SyncStatus() {
  const project = useAppStore((s) => s.project);
  const info = useSyncStore((s) => (project ? s.infos[project.id] : undefined));
  const [loginMode, setLoginMode] = useState<AuthMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showOverwritten, setShowOverwritten] = useState(false);
  const overwrittenCount = info?.overwritten ?? 0;
  useEffect(() => {
    if (overwrittenCount === 0) setShowOverwritten(false);
  }, [overwrittenCount]);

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
      label = info?.needsLogin ? 'Cloud: Anmeldung nötig' : info?.quotaFull ? 'Cloud-Speicher voll' : 'Cloud: Fehler';
      tone = '#c0392b';
      break;
    case 'deleted':
      label = 'In der Cloud gelöscht';
      tone = '#c0392b';
      break;
    default:
      label = `In der Cloud${info?.lastSyncAt ? ` · ${timeFormat.format(new Date(info.lastSyncAt))}` : ''}`;
      tone = 'var(--color-success)';
  }

  return (
    <div className="sync-status-wrap">
      <button
        type="button"
        data-testid="sync-status"
        data-phase={phase}
        data-revision={info?.remoteRevision ?? 0}
        onClick={() => {
          setShowDetails((v) => !v);
          setShowOverwritten(false);
        }}
        className="sync-status-button"
        style={{ color: tone }}
        title={info?.message ?? label}
        aria-label={label}
      >
        <span aria-hidden="true">{phase === 'off' ? '○' : '☁'}</span> <span className="sync-status-label">{label}</span>
      </button>

      {phase === 'off' && (
        <button className="btn btn-secondary" data-testid="sync-enable" onClick={() => void start()} disabled={busy} aria-label="In der Cloud sichern" title="In der Cloud sichern">
          <span className="label-long">In der Cloud sichern</span>
          <span className="label-short" aria-hidden="true">☁↑</span>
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

      {phase === 'deleted' && (
        <>
          <button
            className="btn btn-secondary"
            data-testid="sync-restore"
            disabled={busy}
            title="Dieses Projekt mit den Änderungen dieses Geräts wieder in der Cloud sichern"
            onClick={async () => {
              setBusy(true);
              try {
                await restoreDeletedProject(id);
              } finally {
                setBusy(false);
              }
            }}
          >
            Wiederherstellen
          </button>
          <button
            className="btn btn-secondary"
            data-testid="sync-delete-here"
            disabled={busy}
            onClick={async () => {
              if (window.confirm(`„${project.name}“ auch auf diesem Gerät löschen? Die Änderungen dieses Geräts gehen verloren.`)) {
                await useAppStore.getState().deleteProject(id);
              }
            }}
          >
            Auch hier löschen
          </button>
        </>
      )}

      {overwrittenCount > 0 && (
        <button
          type="button"
          data-testid="sync-overwritten"
          data-count={overwrittenCount}
          onClick={() => {
            setShowOverwritten((v) => !v);
            setShowDetails(false);
          }}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            fontSize: '0.75rem',
            color: 'var(--color-text-muted)',
            textDecoration: 'underline',
          }}
        >
          {overwrittenLabel(overwrittenCount, info?.overwrittenRemote ?? 0)}
        </button>
      )}

      {showOverwritten && overwrittenCount > 0 && (
        <OverwrittenPanel projectId={id} count={overwrittenCount} onClose={() => setShowOverwritten(false)} />
      )}

      {showDetails && phase !== 'off' && (
        <div
          className="card sync-popover"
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
          <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem' }}>
            <input
              type="checkbox"
              data-testid="sync-offline"
              checked={info?.offline ?? false}
              disabled={busy || phase === 'deleted'}
              onChange={async (e) => {
                setBusy(true);
                try {
                  await setOffline(id, e.target.checked);
                } finally {
                  setBusy(false);
                }
              }}
            />
            Offline verfügbar halten (alle Originale auf diesem Gerät)
          </label>
          {(info?.previewImages ?? 0) > 0 && (
            <p data-testid="sync-previews" style={{ marginBottom: '0.5rem', color: 'var(--color-text-muted)' }}>
              {info?.previewImages} Bild(er) nur als Vorschau – das Original liegt in der Cloud
              {busy && info?.offline ? ' (wird geladen …)' : ''}
            </p>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => void syncNow(id)}>
              Jetzt abgleichen
            </button>
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm('Synchronisation für dieses Projekt ausschalten? Die Kopie in der Cloud bleibt erhalten.')) return;
                setBusy(true);
                try {
                  await disableSync(id);
                  setShowDetails(false);
                } catch (err) {
                  window.alert(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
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
            void syncLibraryNow();
          }}
        />
      )}
    </div>
  );
}

/** „N Änderungen … überschrieben – ansehen“: merged here, on another device, or both */
function overwrittenLabel(count: number, remote: number): string {
  const what = count === 1 ? '1 Änderung' : `${count} Änderungen`;
  if (remote === 0) return `${what} von einem anderen Gerät überschrieben – ansehen`;
  if (remote === count) return `${what} auf einem anderen Gerät überschrieben – ansehen`;
  return `${what} beim Zusammenführen überschrieben – ansehen`;
}

const dateFormat = new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' });

/** List of overwritten units with „Zurückholen“ per unit */
function OverwrittenPanel({ projectId, count, onClose }: { projectId: string; count: number; onClose: () => void }) {
  const project = useAppStore((s) => s.project);
  const [entries, setEntries] = useState<OverwrittenEntry[]>([]);
  const [gone, setGone] = useState<Set<number>>(new Set());

  useEffect(() => {
    let cancelled = false;
    void listOverwritten(projectId).then((list) => {
      if (!cancelled) setEntries(list);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, count]);

  return (
    <div
      className="card sync-popover"
      role="dialog"
      aria-label="Überschriebene Änderungen"
      data-testid="sync-overwritten-panel"
      style={{ position: 'absolute', top: '100%', right: 0, zIndex: 50, width: '360px', fontSize: '0.875rem' }}
    >
      <p style={{ marginBottom: '0.5rem' }}>
        {entries.some((e) => e.remote)
          ? 'Zwei Geräte haben dieselben Stellen geändert. Gespeichert ist die Fassung des Geräts, das zuletzt gespeichert hat; die überschriebene Fassung lässt sich hier zurückholen.'
          : 'Beide Geräte haben dieselben Stellen geändert. Gespeichert ist die Fassung dieses Geräts; die Fassung des anderen Geräts lässt sich hier zurückholen.'}
      </p>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, maxHeight: '300px', overflowY: 'auto' }}>
        {entries.map((entry) => {
          const d = describeConflict(entry.conflict, project);
          return (
            <li
              key={entry.id}
              data-testid="sync-overwritten-item"
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.375rem 0', borderTop: '1px solid var(--color-border)' }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>{d.label}</div>
                <div style={{ color: 'var(--color-text-muted)', fontSize: '0.75rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {entry.remote ? 'Überschrieben auf einem anderen Gerät' : 'Anderes Gerät'}: {d.value} ·{' '}
                  {dateFormat.format(new Date(entry.at))}
                  {gone.has(entry.id) && ' · nicht mehr vorhanden'}
                </div>
              </div>
              <button
                className="btn btn-secondary"
                disabled={gone.has(entry.id)}
                onClick={async () => {
                  if (!(await restoreOverwritten(entry))) setGone((g) => new Set(g).add(entry.id));
                }}
              >
                Zurückholen
              </button>
              <button
                className="btn btn-secondary"
                title="Ausblenden"
                aria-label="Ausblenden"
                onClick={() => void dismissOverwritten(projectId, entry.id)}
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
        <button className="btn btn-secondary" onClick={() => void dismissOverwritten(projectId).then(onClose)}>
          Alle ausblenden
        </button>
        <button className="btn btn-secondary" onClick={onClose}>
          Schließen
        </button>
      </div>
    </div>
  );
}
