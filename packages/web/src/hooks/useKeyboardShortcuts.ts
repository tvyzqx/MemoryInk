import { useEffect } from 'react';
import { useAppStore } from '../store';

export function useKeyboardShortcuts() {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const state = useAppStore.getState();
      const mod = e.ctrlKey || e.metaKey;

      // Ignore shortcuts when editing text (contentEditable, input, textarea)
      const target = e.target as HTMLElement;
      const isEditing = target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';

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

      // Delete/Backspace: Remove content from active slot
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (state.activeSlotId && state.step === 'edit' && state.project) {
          e.preventDefault();
          const pageIndex = state.selectedPageIndex === 0 ? -1 : state.selectedPageIndex - 1;
          if (pageIndex >= 0) {
            const page = state.project.pages[pageIndex];
            const content = page?.content.find((c) => c.slotId === state.activeSlotId);
            if (content?.type === 'image') {
              // Remove image from slot by setting empty content
              state.setSlotImage(pageIndex, state.activeSlotId, '');
            }
          }
          state.setActiveSlotId(null);
          return;
        }
      }

      // Arrow keys: Navigate between pages
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        if (state.step === 'edit' && state.selectedPageIndex > 0) {
          e.preventDefault();
          state.setSelectedPageIndex(state.selectedPageIndex - 1);
          state.setActiveSlotId(null);
          return;
        }
      }

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        if (state.step === 'edit' && state.project) {
          const maxIndex = state.project.pages.length; // cover = 0, pages = 1..n
          if (state.selectedPageIndex < maxIndex) {
            e.preventDefault();
            state.setSelectedPageIndex(state.selectedPageIndex + 1);
            state.setActiveSlotId(null);
            return;
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
