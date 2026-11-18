import { useState } from 'react';
import { deleteEverywhere } from '../sync/runtime';
import { useAppStore } from '../store';
import { AuthRequiredError } from '../api/client';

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
 * Deleting a synced project (stage 5): only on this device (the cloud copy stays and shows up
 * under „In der Cloud“) or everywhere (tombstone; other devices remove their copy).
 */
export function DeleteProjectDialog({
  project,
  onDone,
}: {
  project: { id: string; name: string };
  onDone: (deleted: 'local' | 'everywhere' | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const local = async () => {
    setBusy(true);
    await useAppStore.getState().deleteProject(project.id);
    onDone('local');
  };

  const everywhere = async () => {
    setBusy(true);
    setError(null);
    try {
      const deleted = await deleteEverywhere(project.id, () =>
        window.confirm(`„${project.name}“ wurde inzwischen auf einem anderen Gerät geändert. Trotzdem überall löschen?`),
      );
      onDone(deleted ? 'everywhere' : null);
    } catch (err) {
      setError(
        err instanceof AuthRequiredError
          ? 'Zum Löschen in der Cloud bitte zuerst anmelden (z. B. über „In der Cloud“).'
          : err instanceof TypeError
            ? 'Der Server ist nicht erreichbar. In der Cloud löschen geht nur online.'
            : err instanceof Error
              ? err.message
              : String(err),
      );
      setBusy(false);
    }
  };

  return (
    <div style={backdropStyle} onClick={() => !busy && onDone(null)}>
      <div
        className="card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-project-title"
        data-testid="delete-dialog"
        style={{ maxWidth: '440px', width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="delete-project-title" style={{ marginBottom: 'var(--spacing-md)' }}>
          „{project.name}“ löschen
        </h3>
        <p style={{ fontSize: '0.875rem', marginBottom: 'var(--spacing-md)' }}>
          Das Projekt ist in der Cloud gesichert. <strong>Nur auf diesem Gerät</strong> entfernt die lokale Kopie, das
          Projekt bleibt unter „In der Cloud“. <strong>Überall</strong> löscht es auch in der Cloud und auf deinen
          anderen Geräten.
        </p>
        {error && (
          <div role="alert" style={{ color: '#c0392b', fontSize: '0.875rem', marginBottom: 'var(--spacing-sm)' }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 'var(--spacing-sm)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={() => onDone(null)} disabled={busy}>
            Abbrechen
          </button>
          <button type="button" className="btn btn-secondary" data-testid="delete-local" onClick={() => void local()} disabled={busy}>
            Nur auf diesem Gerät
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="delete-everywhere"
            onClick={() => void everywhere()}
            disabled={busy}
            style={{ background: '#c0392b', borderColor: '#c0392b' }}
          >
            Überall (auch in der Cloud)
          </button>
        </div>
      </div>
    </div>
  );
}
