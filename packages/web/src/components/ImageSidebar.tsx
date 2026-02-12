import { useAppStore } from '../store';

export function ImageSidebar() {
  const { project, pageTemplates, selectedPageIndex, changePageTemplate } =
    useAppStore();

  if (!project) return null;

  const currentPage =
    selectedPageIndex === 0
      ? project.cover
      : project.pages[selectedPageIndex - 1];

  const unusedImages = project.images.filter((img) => !img.used);
  const usedImages = project.images.filter((img) => img.used);

  return (
    <aside className="sidebar sidebar-right">
      {/* Template switcher */}
      <div className="section-title">Seiten-Template</div>
      <div className="template-grid" style={{ marginBottom: 'var(--spacing-lg)' }}>
        {pageTemplates.map((template) => (
          <div
            key={template.id}
            className={`template-card ${currentPage?.templateId === template.id ? 'selected' : ''}`}
            onClick={() => {
              if (selectedPageIndex === 0) {
                // Can't change cover template this way for now
              } else {
                changePageTemplate(selectedPageIndex - 1, template.id);
              }
            }}
            title={template.name}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.625rem',
                color: 'var(--color-text-muted)',
                textAlign: 'center',
                padding: '0.25rem',
              }}
            >
              {template.name}
            </div>
          </div>
        ))}
      </div>

      {/* Unused images */}
      <div className="section-title">
        Verfügbare Bilder ({unusedImages.length})
      </div>
      <div className="image-grid">
        {unusedImages.slice(0, 30).map((img) => (
          <div
            key={img.id}
            className="image-thumbnail"
            style={{
              background: `url(${img.metadata.thumbnailPath || img.metadata.path}) center/cover`,
            }}
            title={img.metadata.filename}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('imageId', img.id);
            }}
          />
        ))}
      </div>

      {unusedImages.length > 30 && (
        <div
          style={{
            textAlign: 'center',
            padding: 'var(--spacing-sm)',
            color: 'var(--color-text-muted)',
            fontSize: '0.75rem',
          }}
        >
          +{unusedImages.length - 30} weitere
        </div>
      )}

      {/* Used images */}
      {usedImages.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 'var(--spacing-lg)' }}>
            Verwendet ({usedImages.length})
          </div>
          <div className="image-grid">
            {usedImages.slice(0, 12).map((img) => (
              <div
                key={img.id}
                className="image-thumbnail used"
                style={{
                  background: `url(${img.metadata.thumbnailPath || img.metadata.path}) center/cover`,
                }}
                title={`${img.metadata.filename} (verwendet)`}
              />
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
