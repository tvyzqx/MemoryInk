import { useAppStore } from '../store';
import { SyncStatus } from './SyncStatus';

export function Header() {
  const { step, setStep, project } = useAppStore();

  const steps = [
    { id: 'import', label: 'Bilder importieren' },
    { id: 'template', label: 'Template wählen' },
    { id: 'edit', label: 'Bearbeiten' },
    { id: 'export', label: 'Exportieren' },
  ] as const;

  return (
    <header className="header">
      <h1 style={{ fontSize: '1.25rem', fontWeight: 600 }}>MemoryInk</h1>

      <nav style={{ display: 'flex', gap: '0.5rem', marginLeft: 'auto' }}>
        {steps.map((s, index) => {
          const isActive = s.id === step;
          const isCompleted = steps.findIndex((st) => st.id === step) > index;
          const isDisabled =
            (s.id === 'template' && !project?.images.length) ||
            (s.id === 'edit' && !project?.pages.length) ||
            (s.id === 'export' && !project?.pages.length);

          return (
            <button
              key={s.id}
              className={`btn ${isActive ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => !isDisabled && setStep(s.id)}
              disabled={isDisabled}
              style={{
                opacity: isDisabled ? 0.5 : 1,
                cursor: isDisabled ? 'not-allowed' : 'pointer',
              }}
            >
              <span
                style={{
                  width: '1.5rem',
                  height: '1.5rem',
                  borderRadius: '50%',
                  background: isCompleted ? 'var(--color-success)' : 'transparent',
                  border: isCompleted ? 'none' : '2px solid currentColor',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.75rem',
                }}
              >
                {isCompleted ? '✓' : index + 1}
              </span>
              {s.label}
            </button>
          );
        })}
      </nav>

      {project && (
        <div style={{ marginLeft: '1rem', color: 'var(--color-text-muted)' }}>
          {project.name}
        </div>
      )}
      {project && <SyncStatus />}
    </header>
  );
}
