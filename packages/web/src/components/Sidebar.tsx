import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store';
import { PageMiniature } from './PageMiniature';
import { coverGeometryFor } from '@memoryink/core';

/** Pages of the book: desktop sidebar (column) or the page strip of the phone editor */
export function Sidebar() {
  const project = useAppStore((st) => st.project);
  if (!project) return null;
  return (
    <aside className="sidebar">
      <div className="section-title">Seiten ({project.pages.length + 1})</div>
      <PageList />
      <PageActions />
    </aside>
  );
}

/** Miniatures of cover, back cover and pages; reorder by drag & drop */
export function PageList({ strip = false }: { strip?: boolean }) {
  const { project, pageTemplates, selectedPageIndex, setSelectedPageIndex, movePage, ensureBackCover, exportSettings } = useAppStore();

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // page strip: keep the selected page in view (also when changed by swiping)
  useEffect(() => {
    if (!strip) return;
    // only the strip scrolls (scrollIntoView would also move the surrounding layout)
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>('.page-thumbnail.selected');
    if (!list || !el) return;
    list.scrollTo({ left: el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2, behavior: 'smooth' });
  }, [strip, selectedPageIndex]);

  if (!project) return null;

  // Selection values: 0 = cover, -1 = back cover, 1..n = content pages
  // a cover designed as one surface includes the back cover
  const surface = project.coverSpread ? coverGeometryFor(project, exportSettings) : null;
  const entries: { selection: number; page: (typeof project.pages)[number] | undefined }[] = [
    { selection: 0, page: project.cover },
    ...(surface ? [] : [{ selection: -1, page: project.backCover }]),
    ...project.pages.map((page, i) => ({ selection: i + 1, page })),
  ];

  const handleDragStart = (index: number) => (e: React.DragEvent) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('pageIndex', String(index));
  };

  const handleDragOver = (index: number) => (e: React.DragEvent) => {
    e.preventDefault();
    if (dragIndex === null || index <= 0) return;
    e.dataTransfer.dropEffect = 'move';
    setDropTarget(index);
  };

  const handleDragLeave = () => {
    setDropTarget(null);
  };

  const handleDrop = (targetIndex: number) => (e: React.DragEvent) => {
    e.preventDefault();
    setDropTarget(null);
    setDragIndex(null);
    if (dragIndex === null || dragIndex === targetIndex || targetIndex <= 0) return;
    // Convert from allPages indices (cover=0) to pages indices (0-based)
    const fromPageIndex = dragIndex - 1;
    const toPageIndex = targetIndex - 1;
    movePage(fromPageIndex, toPageIndex);
    setSelectedPageIndex(targetIndex);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDropTarget(null);
  };

  return (
    <div ref={listRef} className={`page-list${strip ? ' page-list-strip' : ''}`} data-testid={strip ? 'page-strip' : undefined}>
      {entries.map(({ selection: index, page }) => {
        const isCoverPart = index <= 0;
        const isSelected = index === selectedPageIndex;

        if (!page) {
          // Back cover not designed yet
          return (
            <button
              key="back-cover-empty"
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
          );
        }

        const template = pageTemplates.find((t) => t.id === page.templateId);
        const isDragging = dragIndex === index;
        const isDropTarget = dropTarget === index && dropTarget !== dragIndex;
        // first page of a chapter (selection values are 1-based for content pages)
        const chapterStart = index > 0 && !!page.chapterId && project.pages[index - 2]?.chapterId !== page.chapterId;
        const chapterTitle = chapterStart
          ? page.content.flatMap((c) => (c.type === 'text' && c.text.trim() ? [c.text.trim()] : []))[0]
          : undefined;

        return (
          <div
            key={page.id}
            className={`page-thumbnail${isSelected ? ' selected' : ''}${isDropTarget ? ' drop-target' : ''}`}
            data-page={index === 0 ? 'cover' : index < 0 ? 'back' : String(index)}
            onClick={() => {
              setSelectedPageIndex(index);
              // export step: a click on a page opens it in the editor
              if (useAppStore.getState().step === 'export') useAppStore.getState().setStep('edit');
            }}
            draggable={!isCoverPart}
            onDragStart={!isCoverPart ? handleDragStart(index) : undefined}
            onDragOver={handleDragOver(index)}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop(index)}
            onDragEnd={handleDragEnd}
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
          </div>
        );
      })}
    </div>
  );
}

/**
 * Add, duplicate, delete pages. `compact`: one row of buttons (phone), with buttons to move
 * the page — drag & drop does not work by touch.
 */
export function PageActions({ compact = false }: { compact?: boolean }) {
  const { project, pageTemplates, selectedPageIndex, setSelectedPageIndex, addPage, removePage, movePage, duplicatePage, removeBackCover } =
    useAppStore();
  if (!project) return null;
  const pageIndex = selectedPageIndex - 1;
  const full = compact ? undefined : { width: '100%' };

  return (
    <div className={compact ? 'page-actions page-actions-compact' : 'page-actions'}>
      {compact && selectedPageIndex > 0 && (
        <>
          <button
            className="btn btn-secondary"
            data-testid="move-page-back"
            disabled={selectedPageIndex <= 1}
            onClick={() => {
              movePage(pageIndex, pageIndex - 1);
              setSelectedPageIndex(selectedPageIndex - 1);
            }}
            aria-label="Seite nach vorne verschieben"
            title="Seite nach vorne verschieben"
          >
            ←
          </button>
          <button
            className="btn btn-secondary"
            data-testid="move-page-forward"
            disabled={selectedPageIndex >= project.pages.length}
            onClick={() => {
              movePage(pageIndex, pageIndex + 1);
              setSelectedPageIndex(selectedPageIndex + 1);
            }}
            aria-label="Seite nach hinten verschieben"
            title="Seite nach hinten verschieben"
          >
            →
          </button>
        </>
      )}
      <div style={compact ? undefined : { marginTop: 'var(--spacing-md)' }}>
        <button
          className="btn btn-secondary"
          style={full}
          onClick={() => {
            const firstTemplate = pageTemplates[0];
            if (firstTemplate) {
              addPage(project.pages.length, firstTemplate.id);
            }
          }}
        >
          + Seite hinzufügen
        </button>
      </div>

      {selectedPageIndex < 0 && project.backCover && (
        <div style={compact ? undefined : { marginTop: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={{ ...full, color: 'var(--color-danger)' }}
            data-testid="remove-back-cover"
            onClick={removeBackCover}
            title="Die Rückseite bekommt dann nur die Umschlagfarbe"
          >
            Rückseite entfernen
          </button>
        </div>
      )}
      {selectedPageIndex > 0 && (
        <div className="page-actions-page" style={compact ? undefined : { marginTop: 'var(--spacing-sm)', display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={full}
            data-testid="duplicate-page"
            onClick={() => duplicatePage(pageIndex)}
            title="Kopie dieser Seite direkt dahinter einfügen"
          >
            Seite duplizieren
          </button>
          <button
            className="btn btn-secondary"
            style={{ ...full, color: 'var(--color-danger)' }}
            onClick={() => removePage(pageIndex)}
          >
            Seite löschen
          </button>
        </div>
      )}
    </div>
  );
}
