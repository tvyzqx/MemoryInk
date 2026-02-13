import { useRef, useState, useCallback } from 'react';
import type { SlotDefinition, ProjectImage, ImageSlotContent, TextSlotContent } from '@memoryink/core';
import { useAppStore } from '../store';

interface SlotViewProps {
  slot: SlotDefinition;
  image: ProjectImage | null;
  content: ImageSlotContent | TextSlotContent | undefined;
  pageIndex: number;
  onDrop: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
}

export function SlotView({ slot, image, content, pageIndex, onDrop, onDragOver }: SlotViewProps) {
  const { activeSlotId, setActiveSlotId, setSlotZoomPan } = useAppStore();
  const isActive = activeSlotId === slot.id && slot.type === 'image' && !!image;
  const containerRef = useRef<HTMLDivElement>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const imageContent = content?.type === 'image' ? content as ImageSlotContent : null;
  const zoom = imageContent?.zoom ?? 1;
  const panX = imageContent?.panX ?? 0.5;
  const panY = imageContent?.panY ?? 0.5;

  const handleClick = useCallback((e: React.MouseEvent) => {
    if (slot.type === 'image' && image) {
      e.stopPropagation();
      setActiveSlotId(slot.id);
    }
  }, [slot.id, slot.type, image, setActiveSlotId]);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (!image || slot.type !== 'image') return;
    e.preventDefault();
    e.stopPropagation();

    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    const newZoom = Math.min(5, Math.max(1, zoom + delta));

    // If zooming back to 1, reset pan
    if (newZoom <= 1) {
      setSlotZoomPan(pageIndex, slot.id, 1, 0.5, 0.5);
    } else {
      setSlotZoomPan(pageIndex, slot.id, newZoom, panX, panY);
    }
  }, [image, slot.type, slot.id, zoom, panX, panY, pageIndex, setSlotZoomPan]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (!isActive || zoom <= 1) return;
    e.preventDefault();
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, panX, panY };
  }, [isActive, zoom, panX, panY]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isPanning || !panStart.current || !containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;

    // Convert pixel movement to 0-1 range relative to slot size
    // Negative because dragging right should move image right (decrease panX from center)
    const sensitivity = 1 / zoom;
    const newPanX = Math.min(1, Math.max(0, panStart.current.panX - dx / rect.width * sensitivity));
    const newPanY = Math.min(1, Math.max(0, panStart.current.panY - dy / rect.height * sensitivity));

    setSlotZoomPan(pageIndex, slot.id, zoom, newPanX, newPanY);
  }, [isPanning, zoom, pageIndex, slot.id, setSlotZoomPan]);

  const handleMouseUp = useCallback(() => {
    setIsPanning(false);
    panStart.current = null;
  }, []);

  const handleReset = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setSlotZoomPan(pageIndex, slot.id, 1, 0.5, 0.5);
  }, [pageIndex, slot.id, setSlotZoomPan]);

  // Calculate CSS transform for zoomed/panned image
  // panX/panY: 0-1 (0.5 = centered). We translate based on deviation from center.
  const translateX = (0.5 - panX) * 100 * (zoom - 1) / zoom;
  const translateY = (0.5 - panY) * 100 * (zoom - 1) / zoom;

  return (
    <div
      ref={containerRef}
      className={`slot-container${isActive ? ' slot-active' : ''}`}
      style={{
        position: 'absolute',
        left: `${slot.x}%`,
        top: `${slot.y}%`,
        width: `${slot.width}%`,
        height: `${slot.height}%`,
        border: isActive ? '2px solid var(--color-primary, #3b82f6)' : '1px dashed var(--color-border)',
        overflow: 'hidden',
        cursor: isActive && zoom > 1 ? (isPanning ? 'grabbing' : 'grab') : 'pointer',
      }}
      onClick={handleClick}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDrop={onDrop}
      onDragOver={onDragOver}
    >
      {image ? (
        <img
          src={image.metadata.path}
          alt=""
          draggable={false}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            transform: `scale(${zoom}) translate(${translateX}%, ${translateY}%)`,
            transformOrigin: 'center center',
            pointerEvents: 'none',
            userSelect: 'none',
          }}
        />
      ) : slot.type === 'image' ? (
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            background: 'var(--color-background)',
            color: 'var(--color-text-muted)',
            fontSize: '0.75rem',
          }}
        >
          Bild hierher ziehen
        </span>
      ) : null}

      {slot.type === 'text' && (
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            background: !image ? 'var(--color-background)' : undefined,
            color: content?.type === 'text' ? 'inherit' : 'var(--color-text-muted)',
            fontSize: slot.textStyle?.fontSize ?? 12,
            fontWeight: slot.textStyle?.fontWeight,
            textAlign: slot.textStyle?.align ?? 'center',
            padding: '0.5rem',
          }}
        >
          {content?.type === 'text' ? content.text : 'Text eingeben...'}
        </span>
      )}

      {/* Zoom controls overlay */}
      {isActive && zoom > 1 && (
        <div className="slot-zoom-controls">
          <span className="slot-zoom-level">{Math.round(zoom * 100)}%</span>
          <button className="slot-zoom-reset" onClick={handleReset} title="Zurücksetzen">
            ✕
          </button>
        </div>
      )}

      {isActive && zoom <= 1 && (
        <div className="slot-zoom-hint">
          Scrollen zum Zoomen
        </div>
      )}
    </div>
  );
}
