import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import {
  BACK_COVER_EDGES,
  BACK_COVER_PAGE_INDEX,
  COVER_PAGE_INDEX,
  DEFAULT_FONT_FAMILY,
  FRONT_COVER_EDGES,
  MM_PER_PT,
  rotatedSize,
  dpiLevel,
  minEffectiveDpiForPreset,
  sizeToMm,
  slotEffectiveDpi,
  type SlotDefinition,
  type ProjectImage,
  type ImageSlotContent,
  type TextSlotContent,
} from '@memoryink/core';
import { useAppStore } from '../store';
import { SlotImage } from './SlotImage';

const fmtMm = (mm: number) => mm.toLocaleString('de-DE', { maximumFractionDigits: 1 });

/** Drag data of an image dragged out of a slot: `{ pageIndex, slotId }` */
export const SLOT_DRAG_TYPE = 'application/x-memoryink-slot';

export function parseSlotDrag(data: string): { pageIndex: number; slotId: string } | null {
  if (!data) return null;
  try {
    const v = JSON.parse(data) as { pageIndex?: unknown; slotId?: unknown };
    return typeof v.pageIndex === 'number' && typeof v.slotId === 'string' ? { pageIndex: v.pageIndex, slotId: v.slotId } : null;
  } catch {
    return null;
  }
}

interface SlotViewProps {
  slot: SlotDefinition;
  image: ProjectImage | null;
  content: ImageSlotContent | TextSlotContent | undefined;
  pageIndex: number;
  onDrop: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  /** Text crosses the safety margin ('edge') or the binding margin ('gutter') — highlighted while guides are shown */
  unsafe?: 'edge' | 'gutter';
  /** Margins in effect (for the hint) */
  margins?: { edge: number; gutter: number };
  /** False for the facing page in the spread view: slots there are never active */
  pageSelected?: boolean;
  /** Make this slot's page the selected page (spread view) */
  onSelectPage?: () => void;
}

export function SlotView({ slot, image, content, pageIndex, onDrop, onDragOver, unsafe, margins, pageSelected = true, onSelectPage }: SlotViewProps) {
  const { activeSlotId, setActiveSlotId, setSlotZoomPan, setSlotText } = useAppStore();
  const pageSize = useAppStore((s) => s.project?.size);
  const bleed = useAppStore((s) => s.project?.bleed ?? 0);
  const pageMm = pageSize ? sizeToMm(pageSize) : { width: 210, height: 297 };
  const pageWidthMm = pageMm.width;
  const isActive = pageSelected && activeSlotId === slot.id;
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const panStart = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const imageContent = content?.type === 'image' ? content as ImageSlotContent : null;
  const textContent = content?.type === 'text' ? content as TextSlotContent : null;
  const zoom = imageContent?.zoom ?? 1;
  const panX = imageContent?.panX ?? 0.5;
  const panY = imageContent?.panY ?? 0.5;
  // Same fit as the export: content override, then template, then cover.
  // Zoom/pan only apply to cover (the export ignores them for contain/fill).
  const fit = imageContent?.fit ?? slot.imageFit ?? 'cover';

  // Effective print resolution — same computation as the export preflight
  // (a slot rotation of 90°/270° swaps the proportions the slot sees)
  const shown = rotatedSize(image?.metadata.width ?? 0, image?.metadata.height ?? 0, imageContent?.rotation);
  const imgW = shown.width;
  const imgH = shown.height;
  const dpi = useMemo(() => {
    if (slot.type !== 'image' || imgW <= 0 || imgH <= 0) return null;
    const outerEdges =
      pageIndex === COVER_PAGE_INDEX ? FRONT_COVER_EDGES : pageIndex === BACK_COVER_PAGE_INDEX ? BACK_COVER_EDGES : undefined;
    return Math.round(
      slotEffectiveDpi({
        slot,
        pageWidthMm: pageMm.width,
        pageHeightMm: pageMm.height,
        bleed,
        outerEdges,
        imageWidth: imgW,
        imageHeight: imgH,
        fit: imageContent?.fit,
        zoom,
        panX,
        panY,
      }),
    );
  }, [slot, imgW, imgH, pageIndex, pageMm.width, pageMm.height, bleed, imageContent?.fit, zoom, panX, panY]);
  // Warning threshold: the chosen print service preset, otherwise 200 dpi
  const minDpi = useAppStore((s) => minEffectiveDpiForPreset(s.exportSettings.printServiceId));
  const quality = dpi === null ? null : dpiLevel(dpi, minDpi);

  // Resolve text style: template defaults merged with content overrides
  const textStyle = {
    fontFamily: textContent?.style?.fontFamily ?? slot.textStyle?.fontFamily,
    fontSize: textContent?.style?.fontSize ?? slot.textStyle?.fontSize ?? 12,
    fontWeight: textContent?.style?.fontWeight ?? slot.textStyle?.fontWeight,
    fontStyle: textContent?.style?.fontStyle,
    color: textContent?.style?.color ?? slot.textStyle?.color,
    align: textContent?.style?.align ?? slot.textStyle?.align ?? 'center',
    verticalAlign: textContent?.style?.verticalAlign ?? slot.textStyle?.verticalAlign ?? 'middle',
    lineHeight: textContent?.style?.lineHeight ?? slot.textStyle?.lineHeight ?? 1.4,
  };

  // Font size is stored in pt (print size). The page preview is a size container,
  // so 100cqw equals the page width — this keeps text exactly to scale with the PDF.
  const fontSizeCss = `calc(${textStyle.fontSize} * ${MM_PER_PT} / ${pageWidthMm} * 100cqw)`;
  const quote = (f: string) => (/^(serif|sans-serif|monospace|cursive)$/.test(f) ? f : `'${f}'`);
  const fontFamilyCss = `${quote(textStyle.fontFamily || DEFAULT_FONT_FAMILY)}, sans-serif`;

  // Text that does not fit the slot is cut off in the PDF (same layout engine: Chromium).
  // Measured after every render: the text's line boxes against the slot box.
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const box = textRef.current;
    if (slot.type !== 'text' || !box || !textContent?.text.trim() || isEditing) {
      if (overflow) setOverflow(false);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(box);
    const text = range.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    const next = text.height > frame.height + 1 || text.width > frame.width + 1;
    if (next !== overflow) setOverflow(next);
  });

  // Stop editing when slot is deactivated
  useEffect(() => {
    if (!isActive && isEditing) {
      // Save text before deactivating
      if (textRef.current) {
        const text = textRef.current.innerText;
        if (text !== (textContent?.text ?? '')) {
          setSlotText(pageIndex, slot.id, text);
        }
      }
      setIsEditing(false);
    }
  }, [isActive, isEditing, pageIndex, slot.id, textContent?.text, setSlotText]);

  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onSelectPage?.();
    if (slot.type === 'image' && image) {
      setActiveSlotId(slot.id);
    } else if (slot.type === 'text') {
      setActiveSlotId(slot.id);
    }
  }, [slot.id, slot.type, image, setActiveSlotId, onSelectPage]);

  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    if (slot.type !== 'text') return;
    e.stopPropagation();
    onSelectPage?.();
    setActiveSlotId(slot.id);
    setIsEditing(true);
    // Focus the contentEditable after it renders
    requestAnimationFrame(() => {
      if (textRef.current) {
        textRef.current.focus();
        // Select all text
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(textRef.current);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    });
  }, [slot.type, slot.id, setActiveSlotId, onSelectPage]);

  const handleTextBlur = useCallback(() => {
    if (!isEditing || !textRef.current) return;
    const text = textRef.current.innerText;
    setSlotText(pageIndex, slot.id, text);
    setIsEditing(false);
  }, [isEditing, pageIndex, slot.id, setSlotText]);

  const handleTextKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setIsEditing(false);
      // Restore original text
      if (textRef.current) {
        textRef.current.innerText = textContent?.text ?? '';
      }
    }
  }, [textContent?.text]);

  // Image zoom/pan handlers
  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (!image || slot.type !== 'image' || fit !== 'cover') return;
    e.preventDefault();
    e.stopPropagation();

    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    const newZoom = Math.min(5, Math.max(1, zoom + delta));

    if (newZoom <= 1) {
      setSlotZoomPan(pageIndex, slot.id, 1, 0.5, 0.5);
    } else {
      setSlotZoomPan(pageIndex, slot.id, newZoom, panX, panY);
    }
  }, [image, slot.type, slot.id, fit, zoom, panX, panY, pageIndex, setSlotZoomPan]);

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (slot.type !== 'image' || !isActive || zoom <= 1) return;
    e.preventDefault();
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, panX, panY };
  }, [slot.type, isActive, zoom, panX, panY]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isPanning || !panStart.current || !containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const dx = e.clientX - panStart.current.x;
    const dy = e.clientY - panStart.current.y;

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


  // An image can be dragged to another slot — except while it is being panned
  const canDrag = slot.type === 'image' && !!image && !(isActive && fit === 'cover' && zoom > 1);
  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      e.dataTransfer.setData(SLOT_DRAG_TYPE, JSON.stringify({ pageIndex, slotId: slot.id }));
      e.dataTransfer.effectAllowed = 'move';
    },
    [pageIndex, slot.id],
  );

  const getCursor = () => {
    if (slot.type === 'text') return isEditing ? 'text' : 'pointer';
    if (isActive && zoom > 1) return isPanning ? 'grabbing' : 'grab';
    return 'pointer';
  };

  return (
    <div
      ref={containerRef}
      className={`slot-container${isActive ? ' slot-active' : ''}${isEditing ? ' slot-editing' : ''}${unsafe ? ' slot-unsafe' : ''}${overflow ? ' slot-overflow' : ''}${dropHover ? ' slot-drop-hover' : ''}`}
      data-slot-id={slot.id}
      draggable={canDrag}
      onDragStart={canDrag ? handleDragStart : undefined}
      onDragEnter={slot.type === 'image' ? () => setDropHover(true) : undefined}
      onDragLeave={slot.type === 'image' ? () => setDropHover(false) : undefined}
      data-unsafe={unsafe}
      data-overflow={overflow || undefined}
      title={
        overflow
          ? 'Der Text passt nicht in den Textplatz und wird im PDF abgeschnitten.'
          : unsafe === 'gutter'
            ? `Text liegt näher als ${fmtMm(margins?.gutter ?? 10)} mm am Bund und kann in der Bindung verschwinden.`
            : unsafe
              ? `Text liegt näher als ${fmtMm(margins?.edge ?? 5)} mm am Seitenrand und könnte angeschnitten werden.`
              : undefined
      }
      style={{
        position: 'absolute',
        left: `${slot.x}%`,
        top: `${slot.y}%`,
        width: `${slot.width}%`,
        height: `${slot.height}%`,
        // outline instead of border: does not shrink the content area (matches the PDF)
        outline: isActive ? '2px solid var(--color-primary, #3b82f6)' : '1px dashed var(--color-border)',
        outlineOffset: isActive ? '-2px' : '-1px',
        overflow: 'hidden',
        transform: slot.rotation ? `rotate(${slot.rotation}deg)` : undefined,
        cursor: getCursor(),
      }}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDrop={(e) => {
        setDropHover(false);
        onDrop(e);
      }}
      onDragOver={onDragOver}
    >
      {/* Image slot */}
      {slot.type === 'image' && image ? (
        <SlotImage
          src={image.metadata.path}
          fit={fit}
          slotAspect={(slot.width * pageMm.width) / (slot.height * pageMm.height)}
          zoom={zoom}
          panX={panX}
          panY={panY}
          rotation={imageContent?.rotation}
          flipX={imageContent?.flipX}
          filter={imageContent?.filter}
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

      {/* Text slot */}
      {slot.type === 'text' && (
        <div
          ref={textRef}
          contentEditable={isEditing}
          suppressContentEditableWarning
          onBlur={handleTextBlur}
          onKeyDown={isEditing ? handleTextKeyDown : undefined}
          style={{
            display: 'flex',
            alignItems:
              textStyle.verticalAlign === 'top' ? 'flex-start' : textStyle.verticalAlign === 'bottom' ? 'flex-end' : 'center',
            justifyContent: textStyle.align === 'left' ? 'flex-start' : textStyle.align === 'right' ? 'flex-end' : 'center',
            width: '100%',
            height: '100%',
            background: textContent?.text ? 'transparent' : 'var(--color-background)',
            color: textContent ? (textStyle.color ?? '#000000') : 'var(--color-text-muted)',
            fontFamily: fontFamilyCss,
            fontSize: textContent?.text || isEditing ? fontSizeCss : undefined,
            fontWeight: textStyle.fontWeight,
            fontStyle: textStyle.fontStyle,
            lineHeight: textStyle.lineHeight,
            textAlign: textStyle.align as React.CSSProperties['textAlign'],
            padding: 0,
            outline: 'none',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            overflowWrap: 'break-word',
          }}
        >
          {textContent?.text ?? (isEditing ? '' : 'Doppelklick zum Bearbeiten')}
        </div>
      )}

      {/* Effective resolution (live, follows zoom) */}
      {dpi !== null && quality && (
        <div
          className={`slot-dpi-badge slot-dpi-${quality}`}
          data-testid="slot-dpi"
          data-dpi={dpi}
          data-level={quality}
          title={
            quality === 'ok'
              ? `Effektive Auflösung: ${dpi} dpi`
              : `Nur ${dpi} dpi (empfohlen: mindestens ${minDpi} dpi) – das Bild kann unscharf gedruckt werden. Weniger zoomen oder ein größeres Bild verwenden.`
          }
        >
          {quality !== 'ok' && <span aria-hidden="true">⚠ </span>}
          {dpi} dpi
        </div>
      )}

      {/* Image zoom controls */}
      {isActive && slot.type === 'image' && zoom > 1 && (
        <div className="slot-zoom-controls">
          <span className="slot-zoom-level">{Math.round(zoom * 100)}%</span>
          <button className="slot-zoom-reset" onClick={handleReset} title="Zurücksetzen">
            ✕
          </button>
        </div>
      )}

      {isActive && slot.type === 'image' && fit === 'cover' && zoom <= 1 && image && (
        <div className="slot-zoom-hint">
          Scrollen zum Zoomen
        </div>
      )}
    </div>
  );
}
