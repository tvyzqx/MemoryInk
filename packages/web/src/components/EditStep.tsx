import { useAppStore } from '../store';
import { TextToolbar } from './TextToolbar';
import { ImageToolbar } from './ImageToolbar';
import { BookPreview } from './BookPreview';
import { PageCanvas } from './PageCanvas';
import {
  getPageAt,
  pageBackground,
  selectionLabel,
  selectionToPageIndex,
  spreadFor,
  coverGeometryFor,
  type ImageSlotContent,
  type TextSlotContent,
} from '@memoryink/core';

/** `<input type="color">` only takes `#rrggbb` */
function colorInputValue(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  return '#ffffff';
}

export function EditStep() {
  const { project, pageTemplates, selectedPageIndex, setSelectedPageIndex, ensureBackCover, activeSlotId, undo, redo, canUndo, canRedo } = useAppStore();
  const showGuides = useAppStore((s) => s.showGuides);
  const setShowGuides = useAppStore((s) => s.setShowGuides);
  const showSpreads = useAppStore((s) => s.showSpreads);
  const setShowSpreads = useAppStore((s) => s.setShowSpreads);
  const setPageBackground = useAppStore((s) => s.setPageBackground);
  const bookPreviewOpen = useAppStore((s) => s.bookPreviewOpen);
  const extraSlotIds = useAppStore((s) => s.extraSlotIds);
  const setBookPreviewOpen = useAppStore((s) => s.setBookPreviewOpen);
  const exportSettings = useAppStore((s) => s.exportSettings);

  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const currentPage = getPageAt(project, pageIndex);
  const template = pageTemplates.find((t) => t.id === currentPage?.templateId);

  if (!currentPage || !template) return null;

  // Check if active slot is a text slot
  const activeSlot = activeSlotId ? template.slots.find((s) => s.id === activeSlotId) : null;
  const activeTextContent = activeSlotId
    ? currentPage.content.find((c) => c.slotId === activeSlotId && c.type === 'text') as TextSlotContent | undefined
    : undefined;
  const isTextSlotActive = activeSlot?.type === 'text';
  const activeImageContent = activeSlotId
    ? (currentPage.content.find((c) => c.slotId === activeSlotId && c.type === 'image') as ImageSlotContent | undefined)
    : undefined;
  // further image slots of a multiple selection (Shift/Ctrl-click) — edited together
  const otherImages = extraSlotIds.flatMap((id) => {
    const slot = template.slots.find((s) => s.id === id && s.type === 'image');
    const content = currentPage.content.find((c) => c.slotId === id && c.type === 'image') as ImageSlotContent | undefined;
    return slot && content?.imageId ? [{ slotId: id, content, slotFit: slot.imageFit }] : [];
  });

  const spread = showSpreads ? spreadFor(selectedPageIndex, project.pages.length) : null;
  const portrait = project.size.height > project.size.width;
  // cover spread true to scale: panels as printed (hardcover boards) and the spine width
  const coverGeo = spread?.kind === 'cover' ? coverGeometryFor(project, exportSettings) : null;
  const sideAspect = coverGeo
    ? `${coverGeo.frontPanel.width} / ${coverGeo.frontPanel.height}`
    : `${project.size.width} / ${project.size.height}`;

  /** One side of the spread: a page, the "design back cover" button or an empty placeholder */
  const renderSide = (selection: number | null, side: 'left' | 'right') => {
    if (selection === null) {
      return <div className="page-spread-empty" data-testid={`spread-empty-${side}`} style={{ aspectRatio: sideAspect }} />;
    }
    if (selection < 0 && !project.backCover) {
      return (
        <button
          className="page-spread-empty page-spread-add-back"
          style={{ aspectRatio: sideAspect }}
          onClick={() => {
            ensureBackCover();
            setSelectedPageIndex(-1);
          }}
        >
          + Rückseite gestalten
        </button>
      );
    }
    return <PageCanvas selection={selection} selected={selection === selectedPageIndex} inSpread side={side} />;
  };

  return (
    <>
      {/* Page title on its own single line: its length must never change the height of the
          bar (a shifting page makes the second click of a double-click miss the slot) */}
      <div className="editor-page-title" data-testid="editor-page-title">
        <span style={{ color: 'var(--color-text-muted)' }}>{selectionLabel(selectedPageIndex, project.pages.length)}</span>
        <span style={{ margin: '0 0.5rem', color: 'var(--color-text-muted)' }}>·</span>
        <span style={{ fontWeight: 500 }}>{template.name}</span>
      </div>
      <div className="editor-bar">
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
        <button
          className={`btn btn-secondary editor-view-toggle${showSpreads ? ' active' : ''}`}
          onClick={() => setShowSpreads(!showSpreads)}
          aria-pressed={showSpreads}
          title="Linke und rechte Seite nebeneinander anzeigen (D)"
        >
          Doppelseite
        </button>
        <button
          className="btn btn-secondary editor-view-toggle"
          onClick={() => setBookPreviewOpen(true)}
          data-testid="open-book-preview"
          title="Das ganze Buch durchblättern, wie es gedruckt aussieht (B)"
        >
          Blättern
        </button>
        <label className="page-color-control" title="Hintergrundfarbe dieser Seite — wird im PDF bis in den Beschnitt gedruckt">
          Seitenfarbe
          <input
            type="color"
            data-testid="page-color"
            value={colorInputValue(pageBackground(currentPage, template))}
            onChange={(e) => setPageBackground(pageIndex, e.target.value)}
          />
          {/* always takes its space (hidden without own colour): the bar must not change its
              wrapping from page to page */}
          {
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem', visibility: currentPage.background ? 'visible' : 'hidden' }}
              data-testid="page-color-reset"
              onClick={() => setPageBackground(pageIndex, undefined)}
              disabled={!currentPage.background}
              aria-hidden={!currentPage.background}
              tabIndex={currentPage.background ? undefined : -1}
              title="Farbe der Seitenvorlage verwenden"
            >
              Vorlage
            </button>
          }
        </label>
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
        {activeSlot?.type === 'image' && activeImageContent?.imageId && (
          <ImageToolbar
            pageIndex={pageIndex}
            slotId={activeSlot.id}
            content={activeImageContent}
            slotFit={activeSlot.imageFit}
            others={otherImages}
          />
        )}
      </div>

      {spread ? (
        <div
          className={`page-spread page-spread-${spread.kind}`}
          data-testid="page-spread"
          style={{
            // two pages side by side; portrait books get a narrower spread
            maxWidth: portrait ? `calc(1000px * ${project.size.width / project.size.height})` : '1000px',
          }}
        >
          {renderSide(spread.left, 'left')}
          {spread.kind === 'cover' ? (
            <div
              className="page-spread-spine"
              data-testid="spread-spine"
              title={`Buchrücken ${coverGeo!.spineWidth.toLocaleString('de-DE')} mm`}
              style={{
                // share of the cover width; pages are flex: 1 1 0 → spine / (2 × panel + spine)
                flex: `0 0 ${(coverGeo!.spineWidth / (2 * coverGeo!.frontPanel.width + coverGeo!.spineWidth)) * 100}%`,
              }}
            >
              <span>Rücken {coverGeo!.spineWidth.toLocaleString('de-DE')} mm</span>
            </div>
          ) : (
            <div className="page-spread-gutter" aria-hidden="true" />
          )}
          {renderSide(spread.right, 'right')}
        </div>
      ) : (
        <PageCanvas selection={selectedPageIndex} selected />
      )}

      {bookPreviewOpen && <BookPreview onClose={() => setBookPreviewOpen(false)} />}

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
