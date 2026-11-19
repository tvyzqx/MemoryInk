import { useRef, useState, useEffect, useCallback } from 'react';
import type { ProjectImage } from '@memoryink/core';

// ============================================
// Virtual / Lazy Image Grid
// ============================================
// Renders a grid of image thumbnails with:
// - Intersection Observer based lazy loading (images outside viewport not loaded)
// - Windowed rendering: only renders a visible window + buffer
// - Optional drag support

interface VirtualImageGridProps {
  images: ProjectImage[];
  /** CSS class for each thumbnail element */
  thumbnailClassName?: string;
  /** Max images to render in total (0 = all) */
  maxVisible?: number;
  /** Whether to support drag-and-drop */
  draggable?: boolean;
  /** Called when an image is dragged */
  onDragStart?: (imageId: string) => void;
  /** Tap/click on a photo (tap to place); the thumbnails become buttons */
  onPick?: (imageId: string) => void;
  /** Photo picked for placing (highlighted) */
  pickedId?: string | null;
  /** Remove a photo from the project (× on each thumbnail) */
  onRemove?: (imageId: string) => void;
  /** Extra styles on the grid container */
  style?: React.CSSProperties;
}

/**
 * LazyImage: renders a placeholder until the element enters the viewport.
 */
function LazyImage({
  img,
  className,
  draggable,
  onDragStart,
  onPick,
  picked,
  onRemove,
}: {
  img: ProjectImage;
  className: string;
  draggable?: boolean;
  onDragStart?: (id: string) => void;
  onPick?: (id: string) => void;
  picked?: boolean;
  onRemove?: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '100px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const src = img.metadata.thumbnailPath || img.metadata.path;

  const thumb = (
    <div
      ref={ref}
      className={`${className}${picked ? ' picked' : ''}`}
      role={onPick ? 'button' : undefined}
      tabIndex={onPick ? 0 : undefined}
      aria-pressed={onPick ? !!picked : undefined}
      aria-label={onPick ? img.metadata.filename : undefined}
      data-image-id={img.id}
      onClick={onPick ? () => onPick(img.id) : undefined}
      onKeyDown={
        onPick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onPick(img.id);
              }
            }
          : undefined
      }
      style={
        visible && src
          ? { background: `url(${src}) center/cover` }
          : { background: 'var(--color-surface)' }
      }
      title={img.metadata.filename}
      draggable={draggable}
      onDragStart={
        draggable
          ? (e) => {
              e.dataTransfer.setData('imageId', img.id);
              e.dataTransfer.effectAllowed = 'copy';
              onDragStart?.(img.id);
            }
          : undefined
      }
    />
  );
  if (!onRemove) return thumb;
  return (
    <div className="image-thumbnail-wrap">
      {thumb}
      <button
        type="button"
        className="image-remove"
        data-testid="image-remove"
        aria-label={`„${img.metadata.filename}“ entfernen`}
        title="Foto aus dem Projekt entfernen"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(img.id);
        }}
      >
        ×
      </button>
    </div>
  );
}

/**
 * VirtualImageGrid: renders up to maxVisible images lazily.
 * Shows a "+N more" button to load additional batches.
 */
export function VirtualImageGrid({
  images,
  thumbnailClassName = 'image-thumbnail',
  maxVisible = 30,
  draggable = false,
  onDragStart,
  onPick,
  pickedId,
  onRemove,
  style,
}: VirtualImageGridProps) {
  const [visibleCount, setVisibleCount] = useState(maxVisible || images.length);

  // Reset when images array changes
  useEffect(() => {
    setVisibleCount(maxVisible || images.length);
  }, [images.length, maxVisible]);

  const loadMore = useCallback(() => {
    setVisibleCount((n) => Math.min(n + (maxVisible || 30), images.length));
  }, [images.length, maxVisible]);

  const visible = images.slice(0, visibleCount);
  const remaining = images.length - visibleCount;

  return (
    <>
      <div className="image-grid" style={style}>
        {visible.map((img) => (
          <LazyImage
            key={img.id}
            img={img}
            className={thumbnailClassName}
            draggable={draggable}
            onDragStart={onDragStart}
            onPick={onPick}
            picked={pickedId === img.id}
            onRemove={onRemove}
          />
        ))}
      </div>

      {remaining > 0 && (
        <button
          className="btn btn-secondary"
          onClick={loadMore}
          style={{
            width: '100%',
            marginTop: 'var(--spacing-xs)',
            fontSize: '0.75rem',
            padding: '0.25rem',
          }}
        >
          +{remaining} weitere laden
        </button>
      )}
    </>
  );
}
