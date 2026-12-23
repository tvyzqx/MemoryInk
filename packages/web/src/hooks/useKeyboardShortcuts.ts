import { getPageAt, selectionToPageIndex, type ImageSlotContent } from '@memoryink/core';
import { useEffect } from 'react';
import { useAppStore, type AppState } from '../store';
import { PAN_STEP, PAN_STEP_FINE, ZOOM_STEP, CENTRED, canFrame, panBy, withZoom, zoomPanOf, type Overhang, type ZoomPan } from '../utils/zoom-pan';
import { slotOverhang } from '../utils/slot-framing';

/** The single selected image slot of the page if its image can be zoomed ("Füllen") */
function zoomableSlot(state: AppState): { pageIndex: number; slotId: string; content: ImageSlotContent; over: Overhang } | null {
  if (state.step !== 'edit' || !state.project || !state.activeSlotId || state.extraSlotIds.length > 0) return null;
  const pageIndex = selectionToPageIndex(state.selectedPageIndex);
  const page = getPageAt(state.project, pageIndex);
  const content = page?.content.find((c) => c.slotId === state.activeSlotId);
  if (!page || content?.type !== 'image' || !content.imageId) return null;
  const slot = state.pageTemplates.find((t) => t.id === page.templateId)?.slots.find((s) => s.id === content.slotId);
  if (!slot || (content.fit ?? slot.imageFit ?? 'cover') !== 'cover') return null;
  return { pageIndex, slotId: content.slotId, content, over: slotOverhang(state.project, state.exportSettings, pageIndex, slot, content) };
}

/** Zoom keys (+ / − / 0) and arrow keys (framing, when part of the image is hidden) for the selected image */
function zoomPanKey(e: KeyboardEvent, current: ZoomPan, over: Overhang): ZoomPan | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === '+' || e.key === '=') return withZoom(current, current.zoom + ZOOM_STEP, over);
  if (e.key === '-') return withZoom(current, current.zoom - ZOOM_STEP, over);
  if (e.key === '0') return CENTRED;
  if (!canFrame(current.zoom, over) || !e.key.startsWith('Arrow')) return null;
  const step = e.shiftKey ? PAN_STEP_FINE : PAN_STEP;
  const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
  const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
  return panBy(current, dx, dy, over);
}

export function useKeyboardShortcuts() {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const state = useAppStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      // the book preview handles its own keys; nothing in the editor may change meanwhile
      if (state.bookPreviewOpen) return;
      // the template editors have their own undo; project shortcuts must not act behind them
      if (state.step === 'template-editor' || state.step === 'book-template-editor') return;

      // Ignore shortcuts when editing text (contentEditable, input, textarea, select)
      const target = e.target as HTMLElement;
      const isEditing =
        target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';

      // Ctrl+Z: Undo
      if (mod && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (state.canUndo()) state.undo();
        return;
      }

      // Ctrl+Shift+Z / Ctrl+Y: Redo
      if (mod && ((e.key === 'z' && e.shiftKey) || e.key === 'y')) {
        e.preventDefault();
        if (state.canRedo()) state.redo();
        return;
      }

      // Ctrl+S: Save (prevent browser save dialog, show feedback)
      if (mod && e.key === 's') {
        e.preventDefault();
        // Project is auto-saved in state; prevent default browser behavior
        return;
      }

      // Ctrl+E: Export
      if (mod && e.key === 'e') {
        e.preventDefault();
        if (!state.pageOverviewOpen && !state.masterDialogOpen && state.project?.pages.length) {
          state.setStep('export');
        }
        return;
      }

      // page overview and master pages cover the editor: only undo/redo (above) work there
      if (state.pageOverviewOpen || state.masterDialogOpen) return;

      // Skip remaining shortcuts when editing text
      if (isEditing) return;

      // Esc: cancel tap to place (a picked photo waiting for its slot)
      if (e.key === 'Escape' && state.placing) {
        e.preventDefault();
        state.setPlacing(null);
        return;
      }

      // G: toggle print guides (bleed / safety margin)
      if (!mod && !e.altKey && (e.key === 'g' || e.key === 'G') && state.step === 'edit') {
        e.preventDefault();
        state.setShowGuides(!state.showGuides);
        return;
      }

      // D: toggle spread view (left and right page side by side)
      if (!mod && !e.altKey && (e.key === 'd' || e.key === 'D') && state.step === 'edit') {
        e.preventDefault();
        state.setShowSpreads(!state.showSpreads);
        return;
      }

      // B: leaf through the book
      if (!mod && !e.altKey && (e.key === 'b' || e.key === 'B') && state.step === 'edit' && state.project) {
        e.preventDefault();
        state.setBookPreviewOpen(true);
        return;
      }

      // Delete/Backspace: Remove content from active slot
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.activeSlotId && state.step === 'edit' && state.project) {
          e.preventDefault();
          const pageIndex = selectionToPageIndex(state.selectedPageIndex);
          const page = getPageAt(state.project, pageIndex);
          // the active slot and a multiple selection (Shift/Ctrl-click)
          for (const slotId of [state.activeSlotId, ...state.extraSlotIds]) {
            const content = page?.content.find((c) => c.slotId === slotId);
            if (content?.type === 'image') state.setSlotImage(pageIndex, slotId, '');
          }
          state.setActiveSlotId(null);
          return;
        }
      }

      // Selected image: zoom with + / − / 0, move the framing with the arrow keys
      const zoomable = zoomableSlot(state);
      if (zoomable) {
        const next = zoomPanKey(e, zoomPanOf(zoomable.content, zoomable.over), zoomable.over);
        if (next) {
          e.preventDefault();
          state.setSlotZoomPan(zoomable.pageIndex, zoomable.slotId, next.zoom, next.panX, next.panY);
          return;
        }
      }

      // Arrow keys: navigate cover → back cover → content pages
      const isPrev = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      const isNext = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      if ((isPrev || isNext) && state.step === 'edit' && state.project) {
        if (state.navigatePage(isNext ? 1 : -1)) e.preventDefault();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
