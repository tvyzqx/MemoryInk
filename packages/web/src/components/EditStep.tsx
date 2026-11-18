import { useAppStore } from '../store';
import { SlotView } from './SlotView';
import { TextToolbar } from './TextToolbar';
import { PageGuides } from './PageGuides';
import {
  getPageAt,
  sizeToMm,
  slotInsideSafeArea,
  selectionLabel,
  selectionToPageIndex,
  type ImageSlotContent,
  type TextSlotContent,
} from '@memoryink/core';

export function EditStep() {
  const { project, pageTemplates, selectedPageIndex, setSlotImage, setActiveSlotId, activeSlotId, undo, redo, canUndo, canRedo } = useAppStore();
  const showGuides = useAppStore((s) => s.showGuides);
  const setShowGuides = useAppStore((s) => s.setShowGuides);

  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);
  const template = pageTemplates.find((t) => t.id === currentPage?.templateId);

  if (!currentPage || !template) return null;

  const handleDrop = (slotId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const imageId = e.dataTransfer.getData('imageId');
    if (imageId) setSlotImage(pageIndex, slotId, imageId);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  // Find images for slots
  const getSlotImage = (slotId: string) => {
    const content = currentPage.content.find((c) => c.slotId === slotId);
    if (content?.type !== 'image') return null;
    return project.images.find((img) => img.id === (content as ImageSlotContent).imageId) ?? null;
  };

  // Check if active slot is a text slot
  const activeSlot = activeSlotId ? template.slots.find((s) => s.id === activeSlotId) : null;
  const activeTextContent = activeSlotId
    ? currentPage.content.find((c) => c.slotId === activeSlotId && c.type === 'text') as TextSlotContent | undefined
    : undefined;
  const isTextSlotActive = activeSlot?.type === 'text';
  const pageMm = sizeToMm(project.size);

  return (
    <>
      <div style={{ marginBottom: 'var(--spacing-md)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--spacing-md)' }}>
        <div className="undo-redo-group">
          <button
            className="btn btn-secondary btn-icon"
            onClick={undo}
            disabled={!canUndo()}
            title="Rückgängig (Ctrl+Z)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3 8h9a3 3 0 0 1 0 6H9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><path d="M6 5L3 8l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={redo}
            disabled={!canRedo()}
            title="Wiederholen (Ctrl+Shift+Z)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M13 8H4a3 3 0 0 0 0 6h3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><path d="M10 5l3 3-3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
        </div>
        <div>
          <span style={{ color: 'var(--color-text-muted)' }}>
            {selectionLabel(selectedPageIndex, project.pages.length)}
          </span>
          <span style={{ margin: '0 0.5rem', color: 'var(--color-text-muted)' }}>·</span>
          <span style={{ fontWeight: 500 }}>{template.name}</span>
        </div>
        <button
          className={`btn btn-secondary editor-view-toggle${showGuides ? ' active' : ''}`}
          onClick={() => setShowGuides(!showGuides)}
          aria-pressed={showGuides}
          title="Beschnitt und Sicherheitsabstand einblenden (G)"
        >
          Hilfslinien
        </button>
      </div>

      {/* Fixed slot for the toolbar: showing it must not shift the page
          (otherwise the second click of a double-click misses the slot) */}
      <div className="text-toolbar-slot">
        {isTextSlotActive && activeSlotId && (
          <TextToolbar
            pageIndex={pageIndex}
            slotId={activeSlotId}
            currentStyle={activeTextContent?.style ?? {}}
            templateStyle={activeSlot?.textStyle}
          />
        )}
      </div>

      <div
        className="page-preview"
        data-testid="page-preview"
        style={{
          position: 'relative',
          background: template.background ?? 'white',
          // true page proportions; container queries scale text to print size
          aspectRatio: `${project.size.width} / ${project.size.height}`,
          containerType: 'inline-size',
          maxWidth: project.size.height > project.size.width
            ? `calc(600px * ${project.size.width / project.size.height})`
            : undefined,
        }}
        onClick={() => setActiveSlotId(null)}
      >
        {template.slots.map((slot) => {
          const image = slot.type === 'image' ? getSlotImage(slot.id) : null;
          const content = currentPage.content.find((c) => c.slotId === slot.id);

          return (
            <SlotView
              key={slot.id}
              slot={slot}
              image={image}
              content={content}
              pageIndex={pageIndex}
              onDrop={handleDrop(slot.id)}
              onDragOver={handleDragOver}
              unsafe={
                showGuides &&
                slot.type === 'text' &&
                content?.type === 'text' &&
                !!(content as TextSlotContent).text.trim() &&
                !slotInsideSafeArea(slot, pageMm.width, pageMm.height)
              }
            />
          );
        })}
        {showGuides && (
          <PageGuides pageIndex={pageIndex} widthMm={pageMm.width} heightMm={pageMm.height} bleed={project.bleed} />
        )}
      </div>

      <div
        style={{
          marginTop: 'var(--spacing-lg)',
          display: 'flex',
          gap: 'var(--spacing-md)',
        }}
      >
        <button
          className="btn btn-secondary"
          onClick={() => useAppStore.getState().setStep('template')}
        >
          ← Template ändern
        </button>
        <button
          className="btn btn-primary"
          onClick={() => useAppStore.getState().setStep('export')}
        >
          Exportieren →
        </button>
      </div>
    </>
  );
}
