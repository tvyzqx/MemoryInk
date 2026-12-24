import { useEffect, useRef } from 'react';
import { useAppStore } from '../store';
import { PageActions, PageList } from './Sidebar';
import { PageMasterSelect } from './MasterDialog';

/**
 * All pages of the book as a grid over the whole screen: reorder by drag & drop, insert between
 * two pages, duplicate, delete. Double-click opens a page in the editor, Esc closes.
 */
export function PageOverview() {
  const open = useAppStore((s) => s.pageOverviewOpen);
  return open ? <Overview /> : null;
}

function Overview() {
  const pageCount = useAppStore((s) => s.project?.pages.length ?? 0);
  const setOpen = useAppStore((s) => s.setPageOverviewOpen);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // the master dialog on top closes first
      if (e.key === 'Escape' && !useAppStore.getState().masterDialogOpen) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // also when the editor is left (e.g. project closed) with the overview open
      setOpen(false);
    };
  }, [setOpen]);

  return (
    <div className="page-overview" role="dialog" aria-modal="true" aria-label="Seitenübersicht" data-testid="page-overview">
      <div className="page-overview-bar">
        <strong>
          Seitenübersicht <span className="page-overview-count">({pageCount} Seiten)</span>
        </strong>
        <PageActions compact />
        <PageMasterSelect />
        <button ref={closeRef} type="button" className="btn btn-primary" data-testid="page-overview-close" onClick={() => setOpen(false)}>
          Fertig
        </button>
      </div>
      <p className="sidebar-hint page-overview-hint">
        <span className="hint-fine">Seiten an die neue Stelle ziehen, zwischen zwei Seiten auf „+“ klicken, Doppelklick öffnet eine Seite.</span>
        <span className="hint-coarse">Seite antippen, dann oben verschieben, duplizieren oder löschen.</span>
      </p>
      <div className="page-overview-body" data-page-scroll>
        <PageList layout="grid" />
      </div>
    </div>
  );
}
