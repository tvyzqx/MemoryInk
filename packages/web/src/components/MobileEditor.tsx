import { useEffect, useRef, useState } from 'react';
import { coverGeometryFor, firstPageSide, getPageAt, selectionLabel, selectionToPageIndex, spreadFor, type ImageSlotContent } from '@memoryink/core';
import { useAppStore } from '../store';
import { useElementSize } from '../hooks/useElementSize';
import { fitSize, swipeDirection } from '../utils/gestures';
import { EditorCanvas, PlacingBanner, SlotToolbars, UndoRedo, ViewControls } from './EditStep';
import { PageActions, PageList } from './Sidebar';
import { ImagePanel, LayoutPanel, useEmptySlotSelected } from './ImageSidebar';
import { BookPreview } from './BookPreview';
import { PageOverview } from './PageOverview';
import { SyncStatus } from './SyncStatus';

type SheetId = 'pages' | 'photos' | 'layout' | 'edit' | 'view';

const SHEETS: { id: SheetId; label: string; icon: string }[] = [
  { id: 'pages', label: 'Seiten', icon: '▤' },
  { id: 'photos', label: 'Fotos', icon: '🖼' },
  { id: 'layout', label: 'Layout', icon: '▦' },
  { id: 'edit', label: 'Bearbeiten', icon: '✎' },
  { id: 'view', label: 'Mehr', icon: '⋯' },
];

/** Padding around the page inside the stage (px, both sides together) */
const STAGE_GAP = 16;

/**
 * Editor on phones: the page fills the screen; pages, photos, layout, edit tools and view
 * options open as bottom sheets from the tab bar. Swipe to change pages, tap a photo and
 * then a slot to place it, pinch the selected image to zoom.
 */
export function MobileEditor() {
  const project = useAppStore((s) => s.project);
  const pageTemplates = useAppStore((s) => s.pageTemplates);
  const selectedPageIndex = useAppStore((s) => s.selectedPageIndex);
  const showSpreads = useAppStore((s) => s.showSpreads);
  const exportSettings = useAppStore((s) => s.exportSettings);
  const activeSlotId = useAppStore((s) => s.activeSlotId);
  const placing = useAppStore((s) => s.placing);
  const setPlacing = useAppStore((s) => s.setPlacing);
  const setSlotImage = useAppStore((s) => s.setSlotImage);
  const setStep = useAppStore((s) => s.setStep);
  const navigatePage = useAppStore((s) => s.navigatePage);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  const bookPreviewOpen = useAppStore((s) => s.bookPreviewOpen);
  const setBookPreviewOpen = useAppStore((s) => s.setBookPreviewOpen);
  const [sheet, setSheet] = useState<SheetId | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const stage = useElementSize(stageRef);
  const swipe = useRef<{ id: number; x: number; y: number; t: number } | null>(null);

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const page = project ? getPageAt(project, pageIndex) : undefined;
  const template = pageTemplates.find((t) => t.id === page?.templateId);
  const activeSlot = template?.slots.find((s) => s.id === activeSlotId);
  const activeImage = page?.content.find((c) => c.slotId === activeSlotId && c.type === 'image') as ImageSlotContent | undefined;
  const emptyImageSlot = useEmptySlotSelected();

  // tapping an empty image slot: show the photos, the next tapped photo goes there
  useEffect(() => {
    if (emptyImageSlot && !placing) setSheet('photos');
  }, [emptyImageSlot, activeSlotId, placing]);

  if (!project || !page || !template) return null;

  // proportions as drawn by the editor: cover panels in board size, spine true to scale
  const spread = showSpreads ? spreadFor(selectedPageIndex, project.pages.length, firstPageSide(project)) : null;
  const coverGeo = selectedPageIndex <= 0 ? coverGeometryFor(project, exportSettings) : null;
  const pageAspect = coverGeo ? coverGeo.frontPanel.width / coverGeo.frontPanel.height : project.size.width / project.size.height;
  // cover as one surface: the whole cover on one canvas
  const surface = selectedPageIndex === 0 && project.coverSpread && coverGeo ? coverGeo : null;
  const aspect = surface
    ? surface.trimWidth / surface.trimHeight
    : !spread
    ? pageAspect
    : spread.kind === 'cover' && coverGeo
      ? (2 * coverGeo.frontPanel.width + coverGeo.spineWidth) / coverGeo.frontPanel.height
      : 2 * pageAspect;
  const fitWidth = fitSize(stage.width - STAGE_GAP, stage.height - STAGE_GAP, aspect).width;

  const toggleSheet = (id: SheetId) => setSheet((cur) => (cur === id ? null : id));
  const sheetLabel = SHEETS.find((s) => s.id === sheet)?.label ?? '';

  return (
    <div className="m-editor" data-testid="mobile-editor">
      <div className="m-topbar">
        <UndoRedo />
        <div className="m-pagenav">
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => navigatePage(-1)}
            aria-label="Vorherige Seite"
            data-testid="m-prev-page"
          >
            ‹
          </button>
          <button
            type="button"
            className="m-pagenav-label"
            onClick={() => toggleSheet('pages')}
            data-testid="editor-page-title"
            aria-label={`${selectionLabel(selectedPageIndex, project.pages.length, false, project.coverSpread === true)} – Seitenübersicht`}
          >
            {selectionLabel(selectedPageIndex, project.pages.length, true, project.coverSpread === true)}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={() => navigatePage(1)}
            aria-label="Nächste Seite"
            data-testid="m-next-page"
          >
            ›
          </button>
        </div>
        <SyncStatus />
        <button type="button" className="btn btn-primary" onClick={() => setStep('export')} aria-label="Exportieren →">
          Export
        </button>
      </div>

      <div
        ref={stageRef}
        className="m-stage"
        data-testid="m-stage"
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' || !e.isPrimary) return;
          swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
        }}
        onPointerUp={(e) => {
          const start = swipe.current;
          swipe.current = null;
          if (!start || start.id !== e.pointerId) return;
          const dir = swipeDirection(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
          if (dir) navigatePage(dir === 'next' ? 1 : -1);
        }}
        onPointerCancel={() => {
          swipe.current = null;
        }}
        onClick={(e) => {
          // a tap next to the page ends the selection (full-page images leave no other place)
          if (e.target === e.currentTarget) setActiveSlotId(null);
        }}
      >
        <PlacingBanner />
        {fitWidth > 0 && (
          <div className="m-fit" style={{ width: fitWidth }}>
            <EditorCanvas fill />
          </div>
        )}
        {/* the usual actions of a tapped photo without opening the tools (over the stage: the page keeps its place) */}
        {activeSlot?.type === 'image' && activeImage?.imageId && !sheet && !placing && (
          <div className="m-quick" role="toolbar" aria-label="Foto" data-testid="m-quick" onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setPlacing({ kind: 'slot', pageIndex, slotId: activeSlot.id })} data-testid="m-quick-swap">
              Tauschen
            </button>
            <button type="button" onClick={() => setSheet('photos')} data-testid="m-quick-replace">
              Ersetzen
            </button>
            <button
              type="button"
              className="m-quick-danger"
              data-testid="m-quick-remove"
              onClick={() => {
                setSlotImage(pageIndex, activeSlot.id, '');
                setActiveSlotId(null);
              }}
            >
              Entfernen
            </button>
          </div>
        )}
      </div>

      {sheet && (
        <section className={`m-sheet m-sheet-${sheet}`} aria-label={sheetLabel} data-testid={`m-sheet-${sheet}`}>
          <div className="m-sheet-head">
            <span className="m-sheet-title">{sheetLabel}</span>
            <button type="button" className="btn btn-secondary btn-icon" onClick={() => setSheet(null)} aria-label="Bereich schließen">
              ✕
            </button>
          </div>
          <div className="m-sheet-body">
            {sheet === 'pages' && (
              <>
                <PageList layout="strip" />
                <PageActions compact />
              </>
            )}
            {sheet === 'photos' && <ImagePanel />}
            {sheet === 'layout' && <LayoutPanel />}
            {sheet === 'edit' && <EditSheet />}
            {sheet === 'view' && (
              <div className="m-view-controls">
                <button type="button" className="btn btn-secondary" data-testid="m-home" onClick={() => void useAppStore.getState().closeProject()}>
                  ⌂ Zur Startseite
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setStep('template')}>
                  ← Template ändern
                </button>
                <ViewControls />
              </div>
            )}
          </div>
        </section>
      )}

      <nav className="m-tabbar" aria-label="Werkzeuge">
        {SHEETS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`m-tab${sheet === s.id ? ' active' : ''}`}
            aria-pressed={sheet === s.id}
            data-testid={`m-tab-${s.id}`}
            onClick={() => toggleSheet(s.id)}
          >
            <span className="m-tab-icon" aria-hidden="true">
              {s.icon}
            </span>
            <span className="m-tab-label">{s.label}</span>
            {s.id === 'edit' && activeSlotId && <span className="m-tab-dot" aria-hidden="true" />}
          </button>
        ))}
      </nav>

      {bookPreviewOpen && <BookPreview onClose={() => setBookPreviewOpen(false)} />}
      <PageOverview />
    </div>
  );
}

/** Tools of the selected slot; for images also move/swap and remove (no drag & drop by touch) */
function EditSheet() {
  const project = useAppStore((s) => s.project);
  const pageTemplates = useAppStore((s) => s.pageTemplates);
  const selectedPageIndex = useAppStore((s) => s.selectedPageIndex);
  const activeSlotId = useAppStore((s) => s.activeSlotId);
  const setPlacing = useAppStore((s) => s.setPlacing);
  const setSlotImage = useAppStore((s) => s.setSlotImage);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  if (!project) return null;

  const pageIndex = selectionToPageIndex(selectedPageIndex);
  const page = getPageAt(project, pageIndex);
  const slot = pageTemplates.find((t) => t.id === page?.templateId)?.slots.find((s) => s.id === activeSlotId);
  const hasImage = page?.content.some((c) => c.slotId === activeSlotId && c.type === 'image' && c.imageId);

  if (!slot) {
    return <p className="sidebar-hint">Tippe auf ein Bild oder einen Text der Seite, um es zu bearbeiten.</p>;
  }
  return (
    <div className="m-edit-sheet">
      <SlotToolbars />
      {slot.type === 'text' && <p className="sidebar-hint">Textplatz nochmal antippen, um zu schreiben.</p>}
      {slot.type === 'image' && hasImage && (
        <div className="m-edit-actions">
          <button
            type="button"
            className="btn btn-secondary"
            data-testid="m-move-image"
            onClick={() => setPlacing({ kind: 'slot', pageIndex, slotId: slot.id })}
          >
            Verschieben / Tauschen
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ color: 'var(--color-danger)' }}
            data-testid="m-remove-image"
            onClick={() => {
              setSlotImage(pageIndex, slot.id, '');
              setActiveSlotId(null);
            }}
          >
            Bild entfernen
          </button>
        </div>
      )}
      {slot.type === 'image' && !hasImage && <p className="sidebar-hint">Leerer Bildplatz: im Bereich „Fotos“ ein Foto antippen.</p>}
    </div>
  );
}
