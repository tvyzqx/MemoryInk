import { getPageAt, selectionToPageIndex } from '@memoryink/core';
import { useAppStore } from '../store';
import { VirtualImageGrid } from './VirtualImageGrid';
import { PageTemplatePreview } from './PageTemplatePreview';

export function ImageSidebar() {
  const { project, pageTemplates, builtInPageTemplates, selectedPageIndex, changePageTemplate, openTemplateEditor } =
    useAppStore();
  const clearPendingImages = useAppStore((s) => s.clearPendingImages);

  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);

  // taken out of the book and not placed again: their own tray, so they are not forgotten
  const pendingImages = project.images.filter((img) => !img.used && img.pending);
  const unusedImages = project.images.filter((img) => !img.used && !img.pending);
  const usedImages = project.images.filter((img) => img.used);

  // Template previews in the book's proportions
  const previewW = 60;
  const previewH = Math.round((previewW * project.size.height) / project.size.width);

  return (
    <aside className="sidebar sidebar-right">
      {pendingImages.length > 0 && (
        <section className="image-tray" data-testid="image-tray" aria-label="Zum Einsetzen">
          <div className="image-tray-head">
            <span className="section-title image-tray-title">Zum Einsetzen ({pendingImages.length})</span>
            <button
              type="button"
              className="btn btn-secondary image-tray-clear"
              data-testid="image-tray-clear"
              onClick={() => clearPendingImages()}
              title="Fotos ohne Einsetzen zu den verfügbaren Bildern zurücklegen"
            >
              Zurücklegen
            </button>
          </div>
          <p className="sidebar-hint">Aus dem Buch genommen — auf einen Bildplatz ziehen.</p>
          <VirtualImageGrid images={pendingImages} maxVisible={30} draggable />
        </section>
      )}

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
        {pageTemplates.map((template) => {
          const own = !builtInPageTemplates.some((t) => t.id === template.id);
          return (
            <div
              key={template.id}
              className={`template-card ${currentPage?.templateId === template.id ? 'selected' : ''} ${own ? 'template-card-own' : ''}`}
              data-testid={own ? 'own-template-card' : undefined}
              onClick={() => changePageTemplate(pageIndex, template.id)}
              title={own ? `${template.name} (eigene Vorlage)` : template.name}
            >
              <PageTemplatePreview template={template} width={previewW} height={previewH} fluid />
            </div>
          );
        })}
      </div>
      <div className="sidebar-actions" style={{ display: 'flex', gap: 'var(--spacing-xs)', marginTop: 'var(--spacing-sm)' }}>
        <button
          className="btn btn-secondary"
          style={{ flex: 1, fontSize: '0.8rem' }}
          data-testid="edit-page-template"
          disabled={!currentPage}
          onClick={() => openTemplateEditor(currentPage?.templateId ?? null)}
          title="Layout dieser Seite im Vorlagen-Editor anpassen (eingebaute Layouts als Kopie)"
        >
          Layout anpassen…
        </button>
        <button
          className="btn btn-secondary"
          style={{ fontSize: '0.8rem' }}
          onClick={() => openTemplateEditor(null)}
          title="Neue eigene Vorlage entwerfen"
        >
          + Neu
        </button>
      </div>
    </aside>
  );
}
