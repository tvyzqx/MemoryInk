import { useState } from 'react';
import { useAppStore } from '../store';
import { PageMiniature } from './PageMiniature';

export function Sidebar() {
  const {
    project,
    pageTemplates,
    selectedPageIndex,
    setSelectedPageIndex,
    addPage,
    removePage,
    movePage,
    duplicatePage,
    ensureBackCover,
    removeBackCover,
  } = useAppStore();

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  if (!project) return null;

  // Selection values: 0 = cover, -1 = back cover, 1..n = content pages
  const entries: { selection: number; page: (typeof project.pages)[number] | undefined }[] = [
    { selection: 0, page: project.cover },
    { selection: -1, page: project.backCover },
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
    <aside className="sidebar">
      <div className="section-title">Seiten ({project.pages.length + 1})</div>

      <div className="page-list">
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

          return (
            <div
              key={page.id}
              className={`page-thumbnail${isSelected ? ' selected' : ''}${isDropTarget ? ' drop-target' : ''}`}
              data-page={index === 0 ? 'cover' : index < 0 ? 'back' : String(index)}
              onClick={() => setSelectedPageIndex(index)}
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
              <PageMiniature page={page} template={template} project={project} />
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
                {index === 0 ? 'Cover' : index < 0 ? 'Rückseite' : index}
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

      <div style={{ marginTop: 'var(--spacing-md)' }}>
        <button
          className="btn btn-secondary"
          style={{ width: '100%' }}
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
        <div style={{ marginTop: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={{ width: '100%', color: 'var(--color-danger)' }}
            data-testid="remove-back-cover"
            onClick={removeBackCover}
            title="Die Rückseite bekommt dann nur die Umschlagfarbe"
          >
            Rückseite entfernen
          </button>
        </div>
      )}
      {selectedPageIndex > 0 && (
        <div style={{ marginTop: 'var(--spacing-sm)', display: 'flex', flexDirection: 'column', gap: 'var(--spacing-sm)' }}>
          <button
            className="btn btn-secondary"
            style={{ width: '100%' }}
            data-testid="duplicate-page"
            onClick={() => duplicatePage(selectedPageIndex - 1)}
            title="Kopie dieser Seite direkt dahinter einfügen"
          >
            Seite duplizieren
          </button>
          <button
            className="btn btn-secondary"
            style={{ width: '100%', color: 'var(--color-danger)' }}
            onClick={() => removePage(selectedPageIndex - 1)}
          >
            Seite löschen
          </button>
        </div>
      )}
    </aside>
  );
}
