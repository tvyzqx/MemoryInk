import { useEffect } from 'react';
import { useAppStore } from '../store';

const dateFormat = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Projects stored locally in IndexedDB (auto-saved while editing).
 * Shown on the start screen so work can be continued after a reload.
 */
export function SavedProjects() {
  const { savedProjects, loadSavedProjects, openProject, deleteProject, project } = useAppStore();

  useEffect(() => {
    void loadSavedProjects();
  }, [loadSavedProjects]);

  const others = savedProjects.filter((p) => p.id !== project?.id);
  if (others.length === 0) return null;

  return (
    <div className="card" style={{ maxWidth: '600px', width: '100%' }} data-testid="saved-projects">
      <h3 style={{ marginBottom: 'var(--spacing-md)' }}>Zuletzt bearbeitet</h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 'var(--spacing-sm)' }}>
        {others.map((p) => (
          <li
            key={p.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--spacing-sm)',
              padding: 'var(--spacing-sm) var(--spacing-md)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.name}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                {isNaN(Date.parse(p.updatedAt)) ? '' : dateFormat.format(new Date(p.updatedAt))}
              </div>
            </div>
            <button className="btn btn-primary" onClick={() => void openProject(p.id)}>
              Öffnen
            </button>
            <button
              className="btn btn-secondary"
              title={`„${p.name}“ löschen`}
              onClick={() => {
                if (window.confirm(`Projekt „${p.name}“ mit allen Bildern löschen?`)) void deleteProject(p.id);
              }}
            >
              Löschen
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
