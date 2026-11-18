import { getPageAt, selectionToPageIndex } from '@memoryink/core';
import { useAppStore } from '../store';
import { VirtualImageGrid } from './VirtualImageGrid';
import { PageTemplatePreview } from './PageTemplatePreview';

export function ImageSidebar() {
  const { project, pageTemplates, selectedPageIndex, changePageTemplate } =
    useAppStore();

  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);

  const unusedImages = project.images.filter((img) => !img.used);
  const usedImages = project.images.filter((img) => img.used);

  // Template previews in the book's proportions
  const previewW = 60;
  const previewH = Math.round((previewW * project.size.height) / project.size.width);

  return (
    <aside className="sidebar sidebar-right">
      {/* Photos first: dragging them onto the page is the main editing action */}
      <div className="section-title">
        Verfügbare Bilder ({unusedImages.length})
      </div>
      <p className="sidebar-hint">Bild auf einen Bildplatz der Seite ziehen.</p>
      <VirtualImageGrid
        images={unusedImages}
        maxVisible={30}
        draggable
      />

      {usedImages.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 'var(--spacing-lg)' }}>
            Verwendet ({usedImages.length})
          </div>
          <VirtualImageGrid
            images={usedImages}
            thumbnailClassName="image-thumbnail used"
            maxVisible={12}
            draggable
          />
        </>
      )}

      {/* Template switcher */}
      <div className="section-title" style={{ marginTop: 'var(--spacing-lg)' }}>
        Seiten-Layout
      </div>
      <div className="template-grid template-grid-compact">
        {pageTemplates.map((template) => (
          <div
            key={template.id}
            className={`template-card ${currentPage?.templateId === template.id ? 'selected' : ''}`}
            onClick={() => changePageTemplate(pageIndex, template.id)}
            title={template.name}
          >
            <PageTemplatePreview template={template} width={previewW} height={previewH} fluid />
          </div>
        ))}
      </div>
    </aside>
  );
}
