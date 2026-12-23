import { useRef, useState, useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { CENTRED, ZOOM_STEP, canFrame, overhangOf, panByDrag, withZoom, zoomPanOf, type ZoomPan } from '../utils/zoom-pan';
import { distance, midpoint, pinchZoomPan, type Point } from '../utils/gestures';
import {
  BACK_COVER_EDGES,
  BACK_COVER_PAGE_INDEX,
  COVER_PAGE_INDEX,
  FRONT_COVER_EDGES,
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
import { printTextCss, resolveTextStyle } from './slotText';

const fmtMm = (mm: number) => mm.toLocaleString('de-DE', { maximumFractionDigits: 1 });

/** Drag data of an image dragged out of a slot: `{ pageIndex, slotId }` */
export const SLOT_DRAG_TYPE = 'application/x-memoryink-slot';

/** Pointer position in percent of the page (`.page-preview`) the event happened on */
export function pagePoint(e: React.MouseEvent): { x: number; y: number } | undefined {
  const box = (e.currentTarget as HTMLElement).closest('.page-preview')?.getBoundingClientRect();
  if (!box?.width || !box.height) return undefined;
  return { x: ((e.clientX - box.left) / box.width) * 100, y: ((e.clientY - box.top) / box.height) * 100 };
}

export function parseSlotDrag(data: string): { pageIndex: number; slotId: string } | null {
  if (!data) return null;
  try {
    const v = JSON.parse(data) as { pageIndex?: unknown; slotId?: unknown };
    return typeof v.pageIndex === 'number' && typeof v.slotId === 'string' ? { pageIndex: v.pageIndex, slotId: v.slotId } : null;
  } catch {
    return null;
  }
}

/** Movement (px) from which a pressed pointer drags */
const DRAG_THRESHOLD = 3;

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
  /** Print size of the page when it differs from the book format (hardcover boards of the cover) */
  pageMmOverride?: { width: number; height: number };
  /** Bleed of the page when it differs from the project bleed (cover: wrap) */
  bleedOverride?: number;
}

export function SlotView({ slot, image, content, pageIndex, onDrop, onDragOver, unsafe, margins, pageSelected = true, onSelectPage, pageMmOverride, bleedOverride }: SlotViewProps) {
  const { activeSlotId, setActiveSlotId, setSlotZoomPan, setSlotText } = useAppStore();
  const toggleSlotSelection = useAppStore((s) => s.toggleSlotSelection);
  const placing = useAppStore((s) => s.placing);
  const placeInto = useAppStore((s) => s.placeInto);
  const inMultiSelection = useAppStore((s) => pageSelected && s.extraSlotIds.includes(slot.id));
  const pageSize = useAppStore((s) => s.project?.size);
  const projectBleed = useAppStore((s) => s.project?.bleed ?? 0);
  const coverSpread = useAppStore((s) => s.project?.coverSpread === true);
  const bleed = bleedOverride ?? projectBleed;
  const pageMm = pageMmOverride ?? (pageSize ? sizeToMm(pageSize) : { width: 210, height: 297 });
  const pageWidthMm = pageMm.width;
  const isActive = pageSelected && activeSlotId === slot.id;
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [dropHover, setDropHover] = useState(false);

  const imageContent = content?.type === 'image' ? content as ImageSlotContent : null;
  const textContent = content?.type === 'text' ? content as TextSlotContent : null;
  const slotAspect = (slot.width * pageMm.width) / (slot.height * pageMm.height);
  // Same fit as the export: content override, then template, then cover.
  // Zoom/pan only apply to cover (the export ignores them for contain/fill).
  const fit = imageContent?.fit ?? slot.imageFit ?? 'cover';

  // What "cover" cuts off and the framing across the whole image
  const over = useMemo(
    () => overhangOf(image?.metadata.width ?? 0, image?.metadata.height ?? 0, imageContent?.rotation, slotAspect),
    [image?.metadata.width, image?.metadata.height, imageContent?.rotation, slotAspect],
  );
  const { zoom, panX, panY } = zoomPanOf(imageContent ?? {}, over);

  // Effective print resolution — same computation as the export preflight
  // (a slot rotation of 90°/270° swaps the proportions the slot sees)
  const shown = rotatedSize(image?.metadata.width ?? 0, image?.metadata.height ?? 0, imageContent?.rotation);
  const imgW = shown.width;
  const imgH = shown.height;
  const dpi = useMemo(() => {
    if (slot.type !== 'image' || imgW <= 0 || imgH <= 0) return null;
    // a cover designed as one surface bleeds on all sides
    const outerEdges =
      pageIndex === COVER_PAGE_INDEX && !coverSpread
        ? FRONT_COVER_EDGES
        : pageIndex === BACK_COVER_PAGE_INDEX
          ? BACK_COVER_EDGES
          : undefined;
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
  }, [slot, imgW, imgH, pageIndex, coverSpread, pageMm.width, pageMm.height, bleed, imageContent?.fit, zoom, panX, panY]);
  // Warning threshold: the chosen print service preset, otherwise 200 dpi
  const minDpi = useAppStore((s) => minEffectiveDpiForPreset(s.exportSettings.printServiceId));
  const quality = dpi === null ? null : dpiLevel(dpi, minDpi);

  // Text style and print-scale CSS — shared with the book preview
  const textStyle = resolveTextStyle(slot, textContent);
  const textCss = printTextCss(textStyle, pageWidthMm);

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

  const startEditing = useCallback(() => {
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
  }, [slot.id, setActiveSlotId, onSelectPage]);

  const handleClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    // tap to place: the picked photo (or slot image) goes into this image slot
    // (texts pass it on to the image slot below or next to them)
    if (placing) {
      onSelectPage?.();
      placeInto(pageIndex, slot.id, pagePoint(e));
      return;
    }
    // Shift/Ctrl/Cmd-click: several image slots of the page, edited together
    if ((e.shiftKey || e.ctrlKey || e.metaKey) && pageSelected && slot.type === 'image' && image) {
      toggleSlotSelection(slot.id);
      return;
    }
    // a second tap on the selected text slot starts writing (touch has no double-click)
    if (slot.type === 'text' && isActive && !isEditing) {
      startEditing();
      return;
    }
    onSelectPage?.();
    // empty image slots can be selected too: the next photo tapped in the list goes there
    setActiveSlotId(slot.id);
  }, [slot.id, slot.type, image, setActiveSlotId, onSelectPage, pageSelected, toggleSlotSelection, placing, placeInto, pageIndex, isActive, isEditing, startEditing]);

  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    if (slot.type !== 'text') return;
    e.stopPropagation();
    if (!isEditing) startEditing();
  }, [slot.type, isEditing, startEditing]);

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

    const next = withZoom({ zoom, panX, panY }, zoom + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP), over);
    setSlotZoomPan(pageIndex, slot.id, next.zoom, next.panX, next.panY);
  }, [image, slot.type, slot.id, fit, zoom, panX, panY, over, pageIndex, setSlotZoomPan]);

  // Framing: the mouse or one finger moves the selected image of a "Füllen" slot, two fingers
  // pinch to zoom. On other images the touches swipe or select, the mouse drags to another slot.
  const zoomable = slot.type === 'image' && !!image && isActive && fit === 'cover';
  const movable = zoomable && canFrame(zoom, over);
  const touches = useRef(new Map<number, Point>());
  const gesture = useRef<{ start: ZoomPan; from: Point; startDistance: number; moving: boolean } | null>(null);

  /** (Re)start the gesture from the current fingers: one finger pans, two pinch */
  const beginGesture = useCallback((current: ZoomPan) => {
    const pts = [...touches.current.values()];
    if (pts.length === 0) {
      gesture.current = null;
      return;
    }
    const [a, b] = pts as [Point, Point | undefined];
    gesture.current = b
      ? { start: current, from: midpoint(a, b), startDistance: distance(a, b), moving: true }
      : { start: current, from: a, startDistance: 0, moving: false };
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (!zoomable) return;
    // Shift/Ctrl-click selects several images
    if (e.pointerType === 'mouse' && (!movable || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey)) return;
    e.stopPropagation(); // no swipe to the next page
    e.currentTarget.setPointerCapture?.(e.pointerId);
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    beginGesture({ zoom, panX, panY });
  }, [zoomable, movable, zoom, panX, panY, beginGesture]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!touches.current.has(e.pointerId) || !gesture.current || !containerRef.current) return;
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...touches.current.values()];
    const g = gesture.current;
    const box = { width: containerRef.current.offsetWidth, height: containerRef.current.offsetHeight };
    // movement along the edges of a tilted slot
    const angle = (-(slot.rotation ?? 0) * Math.PI) / 180;
    const along = (dx: number, dy: number) => ({
      dx: dx * Math.cos(angle) - dy * Math.sin(angle),
      dy: dx * Math.sin(angle) + dy * Math.cos(angle),
    });
    let next: ZoomPan;
    if (pts.length >= 2 && g.startDistance > 0) {
      const mid = midpoint(pts[0]!, pts[1]!);
      next = pinchZoomPan(g.start, g.startDistance, distance(pts[0]!, pts[1]!), along(mid.x - g.from.x, mid.y - g.from.y), box, over);
    } else {
      // a click with a slightly moving pointer is no drag
      if (!g.moving && distance(pts[0]!, g.from) < DRAG_THRESHOLD) return;
      if (!g.moving) setIsPanning(true);
      g.moving = true;
      const { dx, dy } = along(pts[0]!.x - g.from.x, pts[0]!.y - g.from.y);
      next = panByDrag(g.start, dx, dy, box.width, box.height, over);
    }
    setSlotZoomPan(pageIndex, slot.id, next.zoom, next.panX, next.panY);
  }, [pageIndex, slot.id, slot.rotation, over, setSlotZoomPan]);

  const handlePointerEnd = useCallback((e: React.PointerEvent) => {
    if (!touches.current.delete(e.pointerId)) return;
    setIsPanning(false);
    // a finger lifted: continue with the remaining one from the current framing
    beginGesture({ zoom, panX, panY });
  }, [zoom, panX, panY, beginGesture]);

  const handleReset = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setSlotZoomPan(pageIndex, slot.id, CENTRED.zoom, CENTRED.panX, CENTRED.panY);
  }, [pageIndex, slot.id, setSlotZoomPan]);


  // An image can be dragged to another slot — unless dragging moves its framing
  const canDrag = slot.type === 'image' && !!image && !movable;
  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      e.dataTransfer.setData(SLOT_DRAG_TYPE, JSON.stringify({ pageIndex, slotId: slot.id }));
      e.dataTransfer.effectAllowed = 'move';
    },
    [pageIndex, slot.id],
  );

  const getCursor = () => {
    if (slot.type === 'text') return isEditing ? 'text' : 'pointer';
    if (movable) return isPanning ? 'grabbing' : 'grab';
    return 'pointer';
  };

  return (
    <div
      ref={containerRef}
      className={`slot-container${isActive ? ' slot-active' : ''}${zoomable ? ' slot-zoomable' : ''}${placing && slot.type === 'image' ? ' slot-place-target' : ''}${isEditing ? ' slot-editing' : ''}${unsafe ? ' slot-unsafe' : ''}${overflow ? ' slot-overflow' : ''}${dropHover ? ' slot-drop-hover' : ''}${inMultiSelection ? ' slot-multi' : ''}`}
      data-slot-id={slot.id}
      data-selected={isActive || inMultiSelection || undefined}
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
      // no text selection while the image is dragged
      onMouseDown={movable ? (e) => e.preventDefault() : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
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
          slotAspect={slotAspect}
          zoom={imageContent?.zoom}
          panX={imageContent?.panX}
          panY={imageContent?.panY}
          cropX={imageContent?.cropX}
          cropY={imageContent?.cropY}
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
          <span className="hint-fine">Bild hierher ziehen</span>
          <span className="hint-coarse">Antippen: Foto einsetzen</span>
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
            ...textCss,
            background: textContent?.text ? 'transparent' : 'var(--color-background)',
            color: textContent ? textCss.color : 'var(--color-text-muted)',
            fontSize: textContent?.text || isEditing ? textCss.fontSize : undefined,
            outline: 'none',
          }}
        >
          {textContent?.text ??
            (isEditing ? '' : (
              <>
                <span className="hint-fine">Doppelklick zum Bearbeiten</span>
                <span className="hint-coarse">Zweimal tippen zum Schreiben</span>
              </>
            ))}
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
          <span className="hint-fine">{movable ? 'Ziehen: Ausschnitt · Scrollen: Zoom' : 'Scrollen zum Zoomen'}</span>
          <span className="hint-coarse">{movable ? 'Schieben: Ausschnitt · zwei Finger: Zoom' : 'Mit zwei Fingern zoomen'}</span>
        </div>
      )}
    </div>
  );
}
