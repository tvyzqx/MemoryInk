import { getPageAt, selectionOrder, selectionToPageIndex } from '@memoryink/core';
import { useEffect } from 'react';
import { useAppStore } from '../store';

export function useKeyboardShortcuts() {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const state = useAppStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      // the book preview handles its own keys; nothing in the editor may change meanwhile
      if (state.bookPreviewOpen) return;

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
        if (state.project?.pages.length) {
          state.setStep('export');
        }
        return;
      }

      // Skip remaining shortcuts when editing text
      if (isEditing) return;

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

      // Arrow keys: navigate cover → back cover → content pages
      const isPrev = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      const isNext = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      if ((isPrev || isNext) && state.step === 'edit' && state.project) {
        const order = selectionOrder(state.project);
        const pos = order.indexOf(state.selectedPageIndex);
        const target = order[pos + (isNext ? 1 : -1)];
        if (target !== undefined) {
          e.preventDefault();
          if (target < 0) state.ensureBackCover();
          state.setSelectedPageIndex(target);
          state.setActiveSlotId(null);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
