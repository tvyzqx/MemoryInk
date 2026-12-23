import { useCallback, useEffect, useRef, useState } from 'react';
import {
  allSpreads,
  coverGeometryFor,
  firstPageSide,
  getPageAt,
  masterFor,
  pageBackground,
  selectionToPageIndex,
  sizeToMm,
  spreadFor,
  type BookProject,
  type ImageSlotContent,
  type PageTemplate,
  type TextSlotContent,
} from '@memoryink/core';
import { useAppStore } from '../store';
import { SlotImage } from './SlotImage';
import { MasterLayer } from './MasterLayer';
import { printTextCss, resolveTextStyle } from './slotText';
import { swipeDirection } from '../utils/gestures';

/**
 * Read-only page true to print: background, images (fit, zoom/pan, rotation, filters) and
 * texts in print size — the trim area as the bound book shows it, without guides or placeholders.
 */
export function PageView({
  project,
  templates,
  selection,
  sizeMm,
}: {
  project: BookProject;
  templates: PageTemplate[];
  selection: number;
  /** Size the slots refer to (cover as one surface); default: the book page */
  sizeMm?: { width: number; height: number };
}) {
  const page = getPageAt(project, selectionToPageIndex(selection));
  const template = templates.find((t) => t.id === page?.templateId);
  const pageMm = sizeMm ?? sizeToMm(project.size);
  const master = selection > 0 ? masterFor(project, selection) : undefined;
  return (
    <div
      className="book-preview-page"
      data-testid="book-preview-page"
      data-selection={selection}
      style={{
        aspectRatio: `${pageMm.width} / ${pageMm.height}`,
        background: page ? pageBackground(page, template, master) : '#ffffff',
        containerType: 'inline-size',
      }}
    >
      {page && master && <MasterLayer project={project} master={master} pageNumber={selection} page={page} template={template} />}
      {page &&
        template?.slots.map((slot) => {
          const content = page.content.find((c) => c.slotId === slot.id);
          const box: React.CSSProperties = {
            position: 'absolute',
            left: `${slot.x}%`,
            top: `${slot.y}%`,
            width: `${slot.width}%`,
            height: `${slot.height}%`,
            overflow: 'hidden',
            transform: slot.rotation ? `rotate(${slot.rotation}deg)` : undefined,
          };
          if (slot.type === 'image') {
            const ic = content?.type === 'image' ? (content as ImageSlotContent) : undefined;
            const src = ic?.imageId ? project.images.find((i) => i.id === ic.imageId)?.metadata.path : undefined;
            if (!ic || !src) return null; // empty slots stay white, like in the PDF
            return (
              <div key={slot.id} style={box}>
                <SlotImage
                  src={src}
                  fit={ic.fit ?? slot.imageFit ?? 'cover'}
                  slotAspect={(slot.width * pageMm.width) / (slot.height * pageMm.height)}
                  zoom={ic.zoom}
                  panX={ic.panX}
                  panY={ic.panY}
                  cropX={ic.cropX}
                  cropY={ic.cropY}
                  rotation={ic.rotation}
                  flipX={ic.flipX}
                  filter={ic.filter}
                />
              </div>
            );
          }
          const tc = content?.type === 'text' ? (content as TextSlotContent) : undefined;
          if (!tc?.text.trim()) return null;
          return (
            <div key={slot.id} style={box}>
              <div style={printTextCss(resolveTextStyle(slot, tc), pageMm.width)}>{tc.text}</div>
            </div>
          );
        })}
    </div>
  );
}

/**
 * Leaf through the whole book (Blättervorschau): spreads as in the bound book — the cover
 * (back | front), then 1, 2|3, 4|5 … Arrow keys / buttons, Esc closes, works offline.
 */
export function BookPreview({ onClose }: { onClose: () => void }) {
  const project = useAppStore((s) => s.project);
  const templates = useAppStore((s) => s.pageTemplates);
  const selected = useAppStore((s) => s.selectedPageIndex);
  const setSelectedPageIndex = useAppStore((s) => s.setSelectedPageIndex);
  const exportSettings = useAppStore((s) => s.exportSettings);
  const n = project?.pages.length ?? 0;
  const first = project ? firstPageSide(project) : 'right';
  const spreads = allSpreads(n, first);
  const startSpread = spreadFor(selected, n, first);
  const [index, setIndex] = useState(() =>
    Math.max(0, spreads.findIndex((s) => s.kind === startSpread.kind && s.left === startSpread.left && s.right === startSpread.right)),
  );
  const go = useCallback((delta: number) => setIndex((i) => Math.min(spreads.length - 1, Math.max(0, i + delta))), [spreads.length]);
  // swipe to leaf through (touch)
  const swipe = useRef<{ id: number; x: number; y: number; t: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') go(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1);
      else if (e.key === 'Home') setIndex(0);
      else if (e.key === 'End') setIndex(spreads.length - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    // capture: the editor's own shortcuts must not react while the preview is open
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, onClose, spreads.length]);

  if (!project) return null;
  const spread = spreads[index] ?? spreads[0]!;
  const portrait = project.size.height > project.size.width;
  const label =
    spread.kind === 'cover'
      ? 'Umschlag: Rückseite | Vorderseite'
      : [spread.left, spread.right].filter((s) => s !== null).length > 1
        ? `Seiten ${spread.left}–${spread.right}`
        : `Seite ${spread.left ?? spread.right}`;

  // cover as one surface: one wide page instead of back | front
  const surface = spread.kind === 'cover' && project.coverSpread ? coverGeometryFor(project, exportSettings) : null;

  const side = (selection: number | null) => {
    if (selection === null || (selection < 0 && !project.backCover)) {
      return <div className="book-preview-page book-preview-empty" style={{ aspectRatio: `${project.size.width} / ${project.size.height}` }} />;
    }
    return (
      <button
        type="button"
        className="book-preview-open"
        title="Diese Seite im Editor öffnen"
        onClick={() => {
          setSelectedPageIndex(selection);
          onClose();
        }}
      >
        <PageView project={project} templates={templates} selection={selection} />
      </button>
    );
  };

  return (
    <div className="book-preview" role="dialog" aria-modal="true" aria-label="Blättervorschau" data-testid="book-preview">
      <div className="book-preview-bar">
        <span data-testid="book-preview-label">
          {label} <span style={{ opacity: 0.6 }}>· {index + 1} / {spreads.length}</span>
        </span>
        <button type="button" className="btn btn-secondary" onClick={onClose} data-testid="book-preview-close">
          Schließen (Esc)
        </button>
      </div>
      <div
        className="book-preview-stage"
        data-testid="book-preview-stage"
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' && e.isPrimary) swipe.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp };
        }}
        onPointerUp={(e) => {
          const start = swipe.current;
          swipe.current = null;
          if (!start || start.id !== e.pointerId) return;
          const dir = swipeDirection(e.clientX - start.x, e.clientY - start.y, e.timeStamp - start.t);
          if (dir) go(dir === 'next' ? 1 : -1);
        }}
        onPointerCancel={() => {
          swipe.current = null;
        }}
      >
        <button type="button" className="book-preview-nav" onClick={() => go(-1)} disabled={index === 0} aria-label="Zurückblättern">
          ‹
        </button>
        <div
          className={`book-preview-spread${spread.kind === 'cover' ? ' book-preview-cover' : ''}`}
          style={{ maxWidth: portrait ? `calc((var(--app-height, 100vh) - var(--book-preview-chrome, 9rem)) * ${(2 * project.size.width) / project.size.height})` : undefined }}
        >
          {surface ? (
            <button
              type="button"
              className="book-preview-open"
              title="Den Umschlag im Editor öffnen"
              onClick={() => {
                setSelectedPageIndex(0);
                onClose();
              }}
            >
              <PageView project={project} templates={templates} selection={0} sizeMm={{ width: surface.trimWidth, height: surface.trimHeight }} />
            </button>
          ) : (
            <>
              {side(spread.left)}
              {side(spread.right)}
            </>
          )}
        </div>
        <button
          type="button"
          className="book-preview-nav"
          onClick={() => go(1)}
          disabled={index === spreads.length - 1}
          aria-label="Weiterblättern"
          data-testid="book-preview-next"
        >
          ›
        </button>
      </div>
    </div>
  );
}
