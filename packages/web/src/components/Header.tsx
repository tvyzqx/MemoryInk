import { useAppStore } from '../store';
import { SyncStatus } from './SyncStatus';
import { AccountMenu } from './AccountMenu';

export function Header() {
  const { step, setStep, project, closeProject } = useAppStore();

  const steps = [
    { id: 'import', label: 'Bilder importieren', short: 'Bilder' },
    { id: 'template', label: 'Template wählen', short: 'Template' },
    { id: 'edit', label: 'Bearbeiten', short: 'Bearbeiten' },
    { id: 'export', label: 'Exportieren', short: 'Export' },
  ] as const;

  return (
    <header className="header">
      <h1 className="header-logo">
        {/* back to the start screen: continue this book or start a new one */}
        <button
          type="button"
          className="header-logo-button"
          data-testid="header-home"
          onClick={() => void closeProject()}
          title={project ? 'Zur Startseite: Fotobuch weiterbearbeiten oder ein neues beginnen' : 'Zur Startseite'}
          aria-label="Zur Startseite"
        >
          <span className="header-logo-text">MemoryInk</span>
          <span className="header-logo-home" aria-hidden="true">⌂</span>
        </button>
      </h1>

      <nav className="header-steps" aria-label="Schritte">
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
              className={`btn header-step ${isActive ? 'btn-primary active' : 'btn-secondary'}`}
              onClick={() => !isDisabled && setStep(s.id)}
              disabled={isDisabled}
              aria-current={isActive ? 'step' : undefined}
              aria-label={s.label}
              title={s.label}
            >
              <span className={`header-step-badge${isCompleted ? ' done' : ''}`} aria-hidden="true">
                {isCompleted ? '✓' : index + 1}
              </span>
              {/* phones: only the active step shows its (short) name */}
              <span className="header-step-label">{s.label}</span>
              <span className="header-step-short">{s.short}</span>
            </button>
          );
        })}
      </nav>

      {project && <div className="header-project">{project.name}</div>}
      {project && <SyncStatus />}
      <AccountMenu />
    </header>
  );
}
