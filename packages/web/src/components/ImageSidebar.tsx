import { useAppStore } from '../store';
import { VirtualImageGrid } from './VirtualImageGrid';
import { PageTemplatePreview } from './PageTemplatePreview';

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
              if (selectedPageIndex > 0) {
                changePageTemplate(selectedPageIndex - 1, template.id);
              }
            }}
            title={template.name}
          >
            <PageTemplatePreview template={template} width={40} height={30} />
          </div>
        ))}
      </div>

      {/* Unused images */}
      <div className="section-title">
        Verfügbare Bilder ({unusedImages.length})
      </div>
      <VirtualImageGrid
        images={unusedImages}
        maxVisible={30}
        draggable
      />

      {/* Used images */}
      {usedImages.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 'var(--spacing-lg)' }}>
            Verwendet ({usedImages.length})
          </div>
          <VirtualImageGrid
            images={usedImages}
            thumbnailClassName="image-thumbnail used"
            maxVisible={12}
          />
        </>
      )}
    </aside>
  );
}
