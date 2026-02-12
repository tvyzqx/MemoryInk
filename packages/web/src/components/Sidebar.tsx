import { useAppStore } from '../store';

export function Sidebar() {
  const {
    project,
    pageTemplates,
    selectedPageIndex,
    setSelectedPageIndex,
    addPage,
    removePage,
  } = useAppStore();

  if (!project) return null;

  const allPages = [project.cover, ...project.pages];

  return (
    <aside className="sidebar">
      <div className="section-title">Seiten ({allPages.length})</div>

      <div className="page-list">
        {allPages.map((page, index) => {
          const template = pageTemplates.find((t) => t.id === page.templateId);
          const isCover = index === 0;
          const isSelected = index === selectedPageIndex;

          return (
            <div
              key={page.id}
              className={`page-thumbnail ${isSelected ? 'selected' : ''}`}
              onClick={() => setSelectedPageIndex(index)}
              style={{ position: 'relative' }}
            >
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.25rem',
                  left: '0.25rem',
                  fontSize: '0.625rem',
                  background: 'rgba(0,0,0,0.6)',
                  color: 'white',
                  padding: '0.125rem 0.25rem',
                  borderRadius: '0.125rem',
                }}
              >
                {isCover ? 'Cover' : index}
              </div>
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.25rem',
                  right: '0.25rem',
                  fontSize: '0.5rem',
                  color: 'var(--color-text-muted)',
                }}
              >
                {template?.name}
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 'var(--spacing-md)' }}>
        <button
          className="btn btn-secondary"
          style={{ width: '100%' }}
          onClick={() => {
            const firstTemplate = pageTemplates[0];
            if (firstTemplate) {
              addPage(project.pages.length, firstTemplate.id);
            }
          }}
        >
          + Seite hinzufügen
        </button>
      </div>

      {selectedPageIndex > 0 && (
        <div style={{ marginTop: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={{ width: '100%', color: 'var(--color-danger)' }}
            onClick={() => removePage(selectedPageIndex - 1)}
          >
            Seite löschen
          </button>
        </div>
      )}
    </aside>
  );
}
