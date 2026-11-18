import { useEffect, useState } from 'react';
import { useAppStore } from '../store';
import { useSyncStore, refreshRemoteProjects, downloadRemoteProject, dismissNotice, syncLibraryNow } from '../sync/runtime';
import { DeleteProjectDialog } from './DeleteProjectDialog';
import { getSession, type AuthMode } from '../api/client';
import { LoginDialog } from './LoginDialog';

const dateFormat = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

const itemStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--spacing-sm)',
  padding: 'var(--spacing-sm) var(--spacing-md)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-md)',
} as const;

const listStyle = { listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 'var(--spacing-sm)' } as const;

function formatDate(iso: string): string {
  return isNaN(Date.parse(iso)) ? '' : dateFormat.format(new Date(iso));
}

/**
 * Projects stored locally in IndexedDB (auto-saved while editing), with a cloud symbol for
 * synced ones, and cloud projects that are not on this device yet (stage 3).
 */
export function SavedProjects() {
  const { savedProjects, loadSavedProjects, openProject, deleteProject, project } = useAppStore();
  const { syncedIds, remoteOnly, remoteError, notice, infos } = useSyncStore();
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loginMode, setLoginMode] = useState<AuthMode | null>(null);

  useEffect(() => {
    void loadSavedProjects();
    void refreshRemoteProjects();
  }, [loadSavedProjects]);

  const others = savedProjects.filter((p) => p.id !== project?.id);
  if (others.length === 0 && remoteOnly.length === 0 && remoteError !== 'login' && !notice) return null;

  const download = async (id: string) => {
    setLoading(id);
    setError(null);
    try {
      await downloadRemoteProject(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="card" style={{ maxWidth: '600px', width: '100%' }} data-testid="saved-projects">
      {notice && (
        <div
          role="status"
          data-testid="sync-notice"
          style={{ display: 'flex', gap: 'var(--spacing-sm)', alignItems: 'center', fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}
        >
          <span style={{ flex: 1 }}>{notice}</span>
          <button className="btn btn-secondary" onClick={dismissNotice} aria-label="Hinweis schließen">
            ×
          </button>
        </div>
      )}
      {others.length > 0 && (
        <>
          <h3 style={{ marginBottom: 'var(--spacing-md)' }}>Zuletzt bearbeitet</h3>
          <ul style={listStyle}>
            {others.map((p) => (
              <li key={p.id} style={itemStyle}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {syncedIds.includes(p.id) && (
                      <span title="In der Cloud gesichert" data-testid="synced-badge" style={{ marginRight: '0.35rem' }}>
                        ☁
                      </span>
                    )}
                    {p.name}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                    {formatDate(p.updatedAt)}
                    {infos[p.id]?.phase === 'deleted' && (
                      <span data-testid="remote-deleted-badge" style={{ color: '#c0392b' }}>
                        {' '}
                        · in der Cloud gelöscht – öffnen zum Wiederherstellen
                      </span>
                    )}
                  </div>
                </div>
                <button className="btn btn-primary" onClick={() => void openProject(p.id)}>
                  Öffnen
                </button>
                <button
                  className="btn btn-secondary"
                  title={`„${p.name}“ löschen`}
                  onClick={async () => {
                    // Synced (and not already deleted in the cloud): only here or everywhere?
                    if (syncedIds.includes(p.id) && infos[p.id]?.phase !== 'deleted') {
                      setDeleting({ id: p.id, name: p.name });
                    } else if (window.confirm(`Projekt „${p.name}“ mit allen Bildern löschen?`)) {
                      await deleteProject(p.id);
                    }
                  }}
                >
                  Löschen
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {(remoteOnly.length > 0 || remoteError === 'login') && (
        <div data-testid="remote-projects" style={{ marginTop: others.length > 0 ? 'var(--spacing-lg)' : 0 }}>
          <h3 style={{ marginBottom: 'var(--spacing-md)' }}>In der Cloud</h3>
          {remoteError === 'login' ? (
            <p style={{ fontSize: '0.875rem' }}>
              <button
                className="btn btn-secondary"
                onClick={async () => setLoginMode((await getSession())?.authMode ?? 'token')}
              >
                Anmelden
              </button>{' '}
              um Projekte aus der Cloud zu sehen.
            </p>
          ) : (
            <ul style={listStyle}>
              {remoteOnly.map((p) => (
                <li key={p.id} style={itemStyle}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>☁ {p.name}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                      {formatDate(p.updatedAt)} · nicht auf diesem Gerät
                    </div>
                  </div>
                  <button className="btn btn-primary" disabled={loading !== null} onClick={() => void download(p.id)}>
                    {loading === p.id ? 'Lädt …' : 'Laden'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <div role="alert" style={{ color: '#c0392b', fontSize: '0.875rem', marginTop: 'var(--spacing-sm)' }}>
              {error}
            </div>
          )}
        </div>
      )}

      {deleting && (
        <DeleteProjectDialog
          project={deleting}
          onDone={(deleted) => {
            setDeleting(null);
            if (deleted) void refreshRemoteProjects({ full: true });
          }}
        />
      )}

      {loginMode && (
        <LoginDialog
          purpose="sync"
          authMode={loginMode}
          onCancel={() => setLoginMode(null)}
          onLoggedIn={() => {
            setLoginMode(null);
            void refreshRemoteProjects();
            void syncLibraryNow();
          }}
        />
      )}
    </div>
  );
}
