import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../store';
import { PageMiniature } from './PageMiniature';
import { PageOverview } from './PageOverview';
import { edgeScrollSpeed } from '../utils/edge-scroll';
import { coverGeometryFor, isCoverSpreadTemplate } from '@memoryink/core';

/** Pages of the book: desktop sidebar (column) or the page strip of the phone editor */
export function Sidebar() {
  const project = useAppStore((st) => st.project);
  if (!project) return null;
  return (
    <aside className="sidebar" data-page-scroll>
      {/* stays visible while the pages scroll: no way down to the end of a long book */}
      <div className="sidebar-sticky" data-page-scroll-header>
        <div className="section-title">Seiten ({project.pages.length + 1})</div>
        <PageActions />
      </div>
      <PageList />
      <PageOverview />
    </aside>
  );
}

/** Insert an empty page at `position` (0-based) and select it */
function useInsertPage() {
  const addPage = useAppStore((s) => s.addPage);
  const setSelectedPageIndex = useAppStore((s) => s.setSelectedPageIndex);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  return (position: number) => {
    const template = useAppStore.getState().pageTemplates.find((t) => !isCoverSpreadTemplate(t));
    if (!template) return;
    addPage(position, template.id);
    setSelectedPageIndex(position + 1);
    setActiveSlotId(null);
  };
}

/**
 * While a page is dragged, the scroll container (`data-page-scroll`) scrolls when the pointer is
 * near its upper or lower edge — the faster, the closer.
 */
function useEdgeScroll() {
  const frame = useRef(0);
  const speed = useRef(0);
  const container = useRef<HTMLElement | null>(null);

  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    speed.current = 0;
  }, []);
  useEffect(() => stop, [stop]);

  const update = useCallback((el: HTMLElement, clientY: number) => {
    container.current = el;
    const box = el.getBoundingClientRect();
    // the sticky header covers the upper part of the list
    const header = el.querySelector('[data-page-scroll-header]')?.getBoundingClientRect().height ?? 0;
    speed.current = edgeScrollSpeed(clientY, box.top + header, box.bottom);
    if (speed.current === 0 || frame.current) return;
    const step = () => {
      if (speed.current === 0) {
        frame.current = 0;
        return;
      }
      container.current?.scrollBy(0, speed.current);
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, []);

  return useMemo(() => ({ update, stop }), [update, stop]);
}

/**
 * Miniatures of cover, back cover and pages; reorder by drag & drop, insert between pages,
 * duplicate and delete on the miniature. `strip`: page strip of the phone editor (no tools),
 * `grid`: page overview.
 */
export function PageList({ layout = 'column' }: { layout?: 'column' | 'strip' | 'grid' }) {
  const { project, pageTemplates, selectedPageIndex, setSelectedPageIndex, setActiveSlotId, movePage, removePage, duplicatePage, ensureBackCover, exportSettings } =
    useAppStore();
  const strip = layout === 'strip';
  const insertPage = useInsertPage();
  const edgeScroll = useEdgeScroll();

  /** Dragged content page (0-based) and the position it would be inserted at (0 … page count) */
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // keep the selected page in view (also when changed by swiping or the arrow keys)
  useEffect(() => {
    // only the list scrolls (scrollIntoView would also move the surrounding layout)
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>('.page-thumbnail.selected');
    if (!list || !el) return;
    if (strip) {
      const item = el.closest<HTMLElement>('.page-item') ?? el;
      list.scrollTo({ left: item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2, behavior: 'smooth' });
      return;
    }
    const scroller = list.closest<HTMLElement>('[data-page-scroll]');
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    const top = box.top + (scroller.querySelector('[data-page-scroll-header]')?.getBoundingClientRect().height ?? 0);
    const item = el.getBoundingClientRect();
    if (item.top < top) scroller.scrollBy(0, item.top - top - 12);
    else if (item.bottom > box.bottom) scroller.scrollBy(0, item.bottom - box.bottom + 12);
  }, [strip, selectedPageIndex, project?.pages.length]);

  // The whole scroll container takes the dragged page, not only the list: its sticky header covers
  // the upper pages, and pulling a page up there must scroll on and must not lose the drop.
  useEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>('[data-page-scroll]') ?? list;
    if (dragIndex === null || !list || !scroller) return;
    let at: number | null = null;

    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      edgeScroll.update(scroller, e.clientY);
      const box = scroller.getBoundingClientRect();
      const header = scroller.querySelector('[data-page-scroll-header]')?.getBoundingClientRect().height ?? 0;
      // over the header: the uppermost visible page counts
      const y = Math.min(box.bottom - 2, Math.max(box.top + header + 2, e.clientY));
      const itemAt = (py: number) => document.elementFromPoint(e.clientX, py)?.closest<HTMLElement>('[data-item]');
      // (just below the header there can be the gap above a miniature)
      const item = itemAt(y) ?? (y > e.clientY ? itemAt(y + 16) : null);
      if (!item || !list.contains(item)) return; // between two miniatures: the last position stays
      const selection = Number(item.dataset.item);
      const r = item.getBoundingClientRect();
      const second = layout === 'column' ? y > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
      at = selection <= 0 ? 0 : second ? selection : selection - 1;
      setDropAt(at);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      if (at !== null) {
        // the page itself leaves a gap in front of later positions
        const to = at > dragIndex ? at - 1 : at;
        if (to !== dragIndex) movePage(dragIndex, to);
      }
      edgeScroll.stop();
      setDragIndex(null);
      setDropAt(null);
    };
    const onDragLeave = (e: DragEvent) => {
      // by position: not every browser names the element the pointer moves to
      const box = scroller.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) edgeScroll.stop();
    };
    // the list scrolls below the resting pointer: without accepting each new element the browser
    // cancels a drop that comes before the next dragover
    const onDragEnter = (e: DragEvent) => e.preventDefault();
    scroller.addEventListener('dragenter', onDragEnter);
    scroller.addEventListener('dragover', onDragOver);
    scroller.addEventListener('drop', onDrop);
    scroller.addEventListener('dragleave', onDragLeave);
    return () => {
      scroller.removeEventListener('dragenter', onDragEnter);
      scroller.removeEventListener('dragover', onDragOver);
      scroller.removeEventListener('drop', onDrop);
      scroller.removeEventListener('dragleave', onDragLeave);
    };
  }, [dragIndex, layout, movePage, edgeScroll]);

  if (!project) return null;

  // Selection values: 0 = cover, -1 = back cover, 1..n = content pages
  // a cover designed as one surface includes the back cover
  const surface = project.coverSpread ? coverGeometryFor(project, exportSettings) : null;
  const pageCount = project.pages.length;
  const entries: { selection: number; page: (typeof project.pages)[number] | undefined }[] = [
    { selection: 0, page: project.cover },
    ...(surface ? [] : [{ selection: -1, page: project.backCover }]),
    ...project.pages.map((page, i) => ({ selection: i + 1, page })),
  ];

  const endDrag = () => {
    edgeScroll.stop();
    setDragIndex(null);
    setDropAt(null);
  };

  const insertButton = (position: number, where: 'before' | 'after') => (
    <button
      type="button"
      className={`page-insert page-insert-${where}`}
      data-testid="insert-page"
      data-position={position}
      onClick={() => insertPage(position)}
      aria-label={position === 0 ? 'Seite am Anfang einfügen' : `Seite nach Seite ${position} einfügen`}
      title="Hier eine Seite einfügen"
    >
      <span aria-hidden="true">+</span>
    </button>
  );

  return (
    <div
      ref={listRef}
      className={`page-list${strip ? ' page-list-strip' : ''}${layout === 'grid' ? ' page-list-grid' : ''}${dragIndex !== null ? ' page-list-dragging' : ''}`}
      data-testid={strip ? 'page-strip' : undefined}
    >
      {entries.map(({ selection: index, page }) => {
        const isCoverPart = index <= 0;
        const isSelected = index === selectedPageIndex;

        if (!page) {
          // Back cover not designed yet
          return (
            <div key="back-cover-empty" className="page-item" data-item={index}>
              <button
                className="page-thumbnail page-thumbnail-empty"
                data-page="back"
                onClick={() => {
                  ensureBackCover();
                  setSelectedPageIndex(-1);
                }}
                title="Rückseite des Umschlags gestalten"
              >
                + Rückseite gestalten
              </button>
            </div>
          );
        }

        const template = pageTemplates.find((t) => t.id === page.templateId);
        const pageIndex = index - 1;
        const isDragging = dragIndex !== null && dragIndex === pageIndex;
        // no line where the page already is
        const moves = dragIndex !== null && dropAt !== null && dropAt !== dragIndex && dropAt !== dragIndex + 1;
        const dropBefore = moves && !isCoverPart && dropAt === pageIndex;
        const dropAfter = moves && !isCoverPart && dropAt === pageCount && index === pageCount;
        // first page of a chapter (selection values are 1-based for content pages)
        const chapterStart = index > 0 && !!page.chapterId && project.pages[index - 2]?.chapterId !== page.chapterId;
        const chapterTitle = chapterStart
          ? page.content.flatMap((c) => (c.type === 'text' && c.text.trim() ? [c.text.trim()] : []))[0]
          : undefined;

        return (
          <div
            key={page.id}
            className={`page-item${dropBefore ? ' drop-before' : ''}${dropAfter ? ' drop-after' : ''}`}
            data-item={index}
          >
            {!strip && !isCoverPart && insertButton(pageIndex, 'before')}
            <div
              className={`page-thumbnail${isSelected ? ' selected' : ''}`}
              data-page={index === 0 ? 'cover' : index < 0 ? 'back' : String(index)}
              onClick={() => {
                if (!isSelected) setActiveSlotId(null);
                setSelectedPageIndex(index);
                // export step: a click on a page opens it in the editor (the overview stays open)
                if (layout !== 'grid' && useAppStore.getState().step === 'export') useAppStore.getState().setStep('edit');
              }}
              onDoubleClick={
                layout === 'grid'
                  ? () => {
                      const state = useAppStore.getState();
                      state.setPageOverviewOpen(false);
                      if (state.step === 'export') state.setStep('edit');
                    }
                  : undefined
              }
              draggable={!isCoverPart}
              onDragStart={
                isCoverPart
                  ? undefined
                  : (e) => {
                      setDragIndex(pageIndex);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('pageIndex', String(index));
                    }
              }
              onDragEnd={endDrag}
              style={{
                position: 'relative',
                opacity: isDragging ? 0.4 : 1,
                cursor: isCoverPart ? 'pointer' : 'grab',
              }}
            >
              <PageMiniature
                page={page}
                template={template}
                project={project}
                pageNumber={isCoverPart ? undefined : index}
                sizeMm={index === 0 && surface ? { width: surface.trimWidth, height: surface.trimHeight } : undefined}
              />
              {chapterStart && (
                <div className="page-chapter-badge" data-testid="chapter-start" title={chapterTitle ? `Kapitel: ${chapterTitle}` : 'Kapitelanfang'}>
                  Kapitel
                </div>
              )}
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.25rem',
                  left: '0.25rem',
                  fontSize: '0.625rem',
                  background: 'rgba(0,0,0,0.6)',
                  color: 'white',
                  padding: '0.125rem 0.25rem',
                  borderRadius: '0.125rem',
                }}
              >
                {index === 0 ? (surface ? 'Umschlag' : 'Cover') : index < 0 ? 'Rückseite' : index}
              </div>
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.25rem',
                  right: '0.25rem',
                  fontSize: '0.5rem',
                  color: 'var(--color-text-muted)',
                }}
              >
                {template?.name}
              </div>
              {!strip && !isCoverPart && (
                <div className="page-tools" onDoubleClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    data-testid="thumb-duplicate"
                    aria-label={`Seite ${index} duplizieren`}
                    title="Seite duplizieren"
                    onClick={(e) => {
                      e.stopPropagation();
                      duplicatePage(pageIndex);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                      <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
                      <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="page-tool-delete"
                    data-testid="thumb-delete"
                    aria-label={`Seite ${index} löschen`}
                    title="Seite löschen (Strg+Z holt sie zurück)"
                    onClick={(e) => {
                      e.stopPropagation();
                      removePage(pageIndex);
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
                      <path d="M4 4l8 8M12 4l-8 8" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
            {!strip && index === pageCount && index > 0 && insertButton(pageCount, 'after')}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Add, duplicate, delete pages, open the overview. `compact`: one row of buttons (phone, page
 * overview), with buttons to move the page — drag & drop is awkward by touch.
 */
export function PageActions({ compact = false }: { compact?: boolean }) {
  const { project, selectedPageIndex, removePage, movePage, duplicatePage, removeBackCover, pageOverviewOpen, setPageOverviewOpen } = useAppStore();
  const insertPage = useInsertPage();
  if (!project) return null;
  const pageIndex = selectedPageIndex - 1;
  const onPage = selectedPageIndex > 0;

  return (
    <div className={compact ? 'page-actions page-actions-compact' : 'page-actions'}>
      {compact && onPage && (
        <>
          <button
            className="btn btn-secondary"
            data-testid="move-page-back"
            disabled={selectedPageIndex <= 1}
            onClick={() => movePage(pageIndex, pageIndex - 1)}
            aria-label="Seite nach vorne verschieben"
            title="Seite nach vorne verschieben"
          >
            ←
          </button>
          <button
            className="btn btn-secondary"
            data-testid="move-page-forward"
            disabled={selectedPageIndex >= project.pages.length}
            onClick={() => movePage(pageIndex, pageIndex + 1)}
            aria-label="Seite nach hinten verschieben"
            title="Seite nach hinten verschieben"
          >
            →
          </button>
        </>
      )}
      {!pageOverviewOpen && (
        <button
          className="btn btn-secondary"
          data-testid="open-page-overview"
          onClick={() => setPageOverviewOpen(true)}
          title="Alle Seiten auf einen Blick: verschieben, einfügen, löschen"
        >
          ▦ Übersicht
        </button>
      )}
      <button
        className="btn btn-secondary"
        onClick={() => insertPage(onPage ? selectedPageIndex : project.pages.length)}
        title={onPage ? `Leere Seite nach Seite ${selectedPageIndex} einfügen` : 'Leere Seite am Ende anhängen'}
        aria-label="+ Seite hinzufügen"
      >
        {compact ? '+ Seite' : '+ Seite hinzufügen'}
      </button>

      {selectedPageIndex < 0 && project.backCover && (
        <button
          className="btn btn-secondary"
          style={{ color: 'var(--color-danger)' }}
          data-testid="remove-back-cover"
          onClick={removeBackCover}
          title="Die Rückseite bekommt dann nur die Umschlagfarbe"
        >
          Rückseite entfernen
        </button>
      )}
      {onPage && (
        <div className="page-actions-page">
          <button
            className="btn btn-secondary"
            data-testid="duplicate-page"
            onClick={() => duplicatePage(pageIndex)}
            aria-label="Seite duplizieren"
            title="Kopie dieser Seite direkt dahinter einfügen"
          >
            Duplizieren
          </button>
          <button
            className="btn btn-secondary"
            style={{ color: 'var(--color-danger)' }}
            data-testid="delete-page"
            onClick={() => removePage(pageIndex)}
            aria-label="Seite löschen"
            title={`Seite ${selectedPageIndex} löschen (Strg+Z holt sie zurück)`}
          >
            Löschen
          </button>
        </div>
      )}
    </div>
  );
}
