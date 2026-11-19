import { getPageAt, selectionToPageIndex } from '@memoryink/core';
import { useAppStore } from '../store';
import { VirtualImageGrid } from './VirtualImageGrid';
import { PageTemplatePreview } from './PageTemplatePreview';

/**
 * Right sidebar of the editor: photos and the page layout. On tablets (769–1024 px) it is a
 * drawer opened from the editor bar.
 */
export function ImageSidebar() {
  const project = useAppStore((s) => s.project);
  const drawerOpen = useAppStore((s) => s.imageDrawerOpen);
  const setDrawerOpen = useAppStore((s) => s.setImageDrawerOpen);
  if (!project) return null;

  return (
    <aside className={`sidebar sidebar-right${drawerOpen ? ' drawer-open' : ''}`} data-testid="image-sidebar">
      <button
        type="button"
        className="btn btn-secondary drawer-close"
        onClick={() => setDrawerOpen(false)}
        aria-label="Fotos und Layout schließen"
      >
        ✕
      </button>
      {/* tablet drawer: make room for the tap on the slot */}
      <ImagePanel onPicked={(placed) => !placed && setDrawerOpen(false)} />
      <div style={{ marginTop: 'var(--spacing-lg)' }}>
        <LayoutPanel />
      </div>
    </aside>
  );
}

/**
 * Photos of the project: the tray „Zum Einsetzen“, the available and the used ones. Drag a photo
 * onto an image slot — or tap it and then the slot (touch).
 */
export function ImagePanel({ onPicked }: { onPicked?: (placed: boolean) => void }) {
  const project = useAppStore((s) => s.project);
  const clearPendingImages = useAppStore((s) => s.clearPendingImages);
  const pickImage = useAppStore((s) => s.pickImage);
  const placing = useAppStore((s) => s.placing);
  const setPlacing = useAppStore((s) => s.setPlacing);

  if (!project) return null;

  const pickedId = placing?.kind === 'image' ? placing.imageId : null;
  const pick = (imageId: string) => {
    // a second tap on the picked photo puts it back
    if (pickedId === imageId) {
      setPlacing(null);
      return;
    }
    // not `onPicked?.(pickImage(…))`: without a callback that would skip the pick itself
    const placed = pickImage(imageId);
    onPicked?.(placed);
  };

  // taken out of the book and not placed again: their own tray, so they are not forgotten
  const pendingImages = project.images.filter((img) => !img.used && img.pending);
  const unusedImages = project.images.filter((img) => !img.used && !img.pending);
  const usedImages = project.images.filter((img) => img.used);
  const hint = (
    <>
      <span className="hint-fine">Bild auf einen Bildplatz der Seite ziehen oder anklicken und dann den Platz wählen.</span>
      <span className="hint-coarse">Foto antippen, dann den Bildplatz auf der Seite antippen.</span>
    </>
  );

  return (
    <div className="image-panel">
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
          <p className="sidebar-hint">Aus dem Buch genommen — auf einen Bildplatz ziehen oder antippen.</p>
          <VirtualImageGrid images={pendingImages} maxVisible={30} draggable onPick={pick} pickedId={pickedId} />
        </section>
      )}

      {/* Photos first: placing them on the page is the main editing action */}
      <div className="section-title">Verfügbare Bilder ({unusedImages.length})</div>
      <p className="sidebar-hint">{hint}</p>
      <VirtualImageGrid images={unusedImages} maxVisible={30} draggable onPick={pick} pickedId={pickedId} />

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
            onPick={pick}
            pickedId={pickedId}
          />
        </>
      )}
    </div>
  );
}

/** Layout of the selected page: switch the page template, edit it or design a new one */
export function LayoutPanel() {
  const { project, pageTemplates, builtInPageTemplates, selectedPageIndex, changePageTemplate, openTemplateEditor } = useAppStore();
  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);

  // Template previews in the book's proportions
  const previewW = 60;
  const previewH = Math.round((previewW * project.size.height) / project.size.width);

  return (
    <div className="layout-panel">
      <div className="section-title">Seiten-Layout</div>
      <div className="template-grid template-grid-compact">
        {pageTemplates.map((template) => {
          const own = !builtInPageTemplates.some((t) => t.id === template.id);
          const selected = currentPage?.templateId === template.id;
          return (
            <div
              key={template.id}
              className={`template-card ${selected ? 'selected' : ''} ${own ? 'template-card-own' : ''}`}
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
    </div>
  );
}
