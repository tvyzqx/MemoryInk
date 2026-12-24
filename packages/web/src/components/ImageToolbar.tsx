import type { ImageFilter, ImageFit, ImageRotation, ImageSlotContent, SlotDefinition } from '@memoryink/core';
import { MAX_ZOOM, MIN_ZOOM, canFrame, isCentred, withZoom, zoomPanOf, type ZoomPan } from '../utils/zoom-pan';
import { slotOverhang } from '../utils/slot-framing';
import { useAppStore, type ImageEdits } from '../store';

interface ImageToolbarProps {
  pageIndex: number;
  slot: SlotDefinition;
  content: ImageSlotContent;
  /** Fit of the template slot (default when the content has no own fit) */
  slotFit?: ImageFit;
  /** Further selected image slots (Shift/Ctrl-click): edits apply to all of them */
  others?: { slotId: string; content: ImageSlotContent; slotFit?: ImageFit }[];
}

const FITS: { value: ImageFit; label: string; title: string }[] = [
  { value: 'cover', label: 'Füllen', title: 'Bildplatz ganz füllen, überstehende Ränder werden abgeschnitten (Zoom und Ausschnitt möglich)' },
  { value: 'contain', label: 'Ganz zeigen', title: 'Ganzes Bild zeigen, freie Flächen bleiben in der Seitenfarbe' },
];
const FILL: { value: ImageFit; label: string; title: string } = { value: 'fill', label: 'Verzerren', title: 'Bild auf den Bildplatz strecken (Seitenverhältnis geht verloren)' };


const FILTERS: { value: ImageFilter | ''; label: string }[] = [
  { value: '', label: 'Farbe' },
  { value: 'grayscale', label: 'Schwarzweiß' },
  { value: 'sepia', label: 'Sepia' },
];

/** Rotate, mirror and tone the image of the active slot (applied the same way in the PDF) */
export function ImageToolbar({ pageIndex, slot, content, slotFit, others = [] }: ImageToolbarProps) {
  const setSlotsImageEdits = useAppStore((s) => s.setSlotsImageEdits);
  const setSlotZoomPan = useAppStore((s) => s.setSlotZoomPan);
  const setPlacing = useAppStore((s) => s.setPlacing);
  const setSlotImage = useAppStore((s) => s.setSlotImage);
  const setActiveSlotId = useAppStore((s) => s.setActiveSlotId);
  const project = useAppStore((s) => s.project);
  const exportSettings = useAppStore((s) => s.exportSettings);
  const slotId = slot.id;
  const over = project ? slotOverhang(project, exportSettings, pageIndex, slot, content) : { x: 0, y: 0 };
  const rotation = content.rotation ?? 0;
  const all = [{ slotId, content, slotFit }, ...others];
  const multiple = others.length > 0;
  /** Same edit for all selected slots — or computed per slot */
  const edit = (edits: ImageEdits | ((c: ImageSlotContent, slotFit?: ImageFit) => ImageEdits)) =>
    setSlotsImageEdits(
      pageIndex,
      all.map((s) => ({ slotId: s.slotId, edits: typeof edits === 'function' ? edits(s.content, s.slotFit) : edits })),
    );
  const rotate = (by: number) => edit((c) => ({ rotation: ((((c.rotation ?? 0) + by) % 360) as ImageRotation) }));
  const defaultFit = slotFit ?? 'cover';
  const fit = content.fit ?? defaultFit;
  const zoom = content.zoom ?? 1;
  // 'fill' is only offered where a template (or an older project) uses it
  const fits = fit === 'fill' || defaultFit === 'fill' ? [...FITS, FILL] : FITS;

  const zoomPan = zoomPanOf(content, over);
  const apply = (next: ZoomPan) => setSlotZoomPan(pageIndex, slotId, next.zoom, next.panX, next.panY);
  const setZoom = (next: number) => apply(withZoom(zoomPan, next, over));
  const canCentre = fit === 'cover' && !multiple && canFrame(zoom, over) && !isCentred(zoomPan);
  const edited = all.some((s) => (s.content.rotation ?? 0) !== 0 || s.content.flipX || s.content.filter);

  return (
    <div
      className="text-toolbar image-toolbar"
      data-testid="image-toolbar"
      data-count={all.length}
      onClick={(e) => e.stopPropagation()}
    >
      {/* positioned outside the flow: the toolbar keeps its size */}
      {multiple && (
        <span className="image-toolbar-count" data-testid="image-toolbar-count" title="Änderungen gelten für alle ausgewählten Bilder (Shift/Strg-Klick)">
          {all.length} Bilder
        </span>
      )}
      <button
        className="text-toolbar-btn"
        data-testid="image-rotate-left"
        title="Um 90° nach links drehen"
        onClick={() => rotate(270)}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M3 5a5 5 0 1 1-.5 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M2.5 1.5V5H6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        className="text-toolbar-btn"
        data-testid="image-rotate-right"
        title="Um 90° nach rechts drehen"
        onClick={() => rotate(90)}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M11 5a5 5 0 1 0 .5 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M11.5 1.5V5H8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        className={`text-toolbar-btn${content.flipX ? ' active' : ''}`}
        data-testid="image-flip"
        title="Horizontal spiegeln"
        aria-pressed={!!content.flipX}
        onClick={() => edit({ flipX: !content.flipX })}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M7 1v12" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.5 1.5" />
          <path d="M5 3 1.5 11H5V3ZM9 3l3.5 8H9V3Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      </button>
      <span className="text-toolbar-separator" />
      <select
        className="text-toolbar-select"
        data-testid="image-fit"
        title={fits.find((f) => f.value === fit)?.title}
        value={fit}
        // the template's fit is stored as "no override"
        onChange={(e) => {
          const value = e.target.value as ImageFit;
          edit((_c, own) => ({ fit: value === (own ?? 'cover') ? undefined : value }));
        }}
      >
        {fits.map((f) => (
          <option key={f.value} value={f.value} title={f.title}>
            {f.label}
          </option>
        ))}
      </select>
      <label
        className="image-zoom-control"
        title={
          multiple
            ? 'Zoom gilt je Bild — nur bei einem ausgewählten Bild'
            : fit === 'cover'
              ? 'Zoom (auch per Mausrad oder Tasten + / − / 0); Ausschnitt durch Ziehen am Bild oder mit den Pfeiltasten verschieben'
              : 'Zoom nur bei „Füllen“'
        }
      >
        <input
          type="range"
          data-testid="image-zoom"
          aria-label="Zoom"
          min={MIN_ZOOM * 100}
          max={MAX_ZOOM * 100}
          step={5}
          value={Math.round(zoom * 100)}
          disabled={fit !== 'cover' || multiple}
          onChange={(e) => setZoom(Number(e.target.value) / 100)}
        />
        <span className="image-zoom-value" data-testid="image-zoom-value">
          {fit === 'cover' && !multiple ? `${Math.round(zoom * 100)} %` : '–'}
        </span>
      </label>
      <button
        className="text-toolbar-btn"
        data-testid="image-centre"
        title="Ausschnitt zentrieren"
        aria-label="Ausschnitt zentrieren"
        disabled={!canCentre}
        onClick={() => apply({ ...zoomPan, panX: 0.5, panY: 0.5 })}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.2" />
          <path d="M7 1v3M7 10v3M1 7h3M10 7h3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="7" cy="7" r="1" fill="currentColor" />
        </svg>
      </button>
      <span className="text-toolbar-separator" />
      <select
        className="text-toolbar-select"
        data-testid="image-filter"
        title="Farbe des Bildes"
        value={content.filter ?? ''}
        onChange={(e) => edit({ filter: (e.target.value || undefined) as ImageFilter | undefined })}
      >
        {FILTERS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>
      <span className="text-toolbar-separator" />
      {/* dragging the selected image moves its framing: swapping gets its own button */}
      <button
        className="text-toolbar-btn image-swap"
        data-testid="image-swap"
        title="Bild in einen anderen Bildplatz setzen oder mit ihm tauschen: danach den Platz anklicken"
        onClick={() => setPlacing({ kind: 'slot', pageIndex, slotId })}
        disabled={multiple}
        style={{ width: 'auto', padding: '0 0.5rem', fontSize: '0.75rem' }}
      >
        Tauschen
      </button>
      <button
        className="text-toolbar-btn image-take-out"
        data-testid="image-take-out"
        title="Bild von der Seite nehmen (Entf)"
        aria-label="Bild von der Seite nehmen"
        onClick={() => {
          for (const s of all) setSlotImage(pageIndex, s.slotId, '');
          setActiveSlotId(null);
        }}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 3.5h10M5 3.5V2h4v1.5M3.2 3.5 4 12h6l.8-8.5M5.8 6v3.5M8.2 6v3.5" />
        </svg>
      </button>
      {/* always takes its space (hidden while unedited): the toolbar must not change its width
          and wrapping from image to image */}
      <button
        className="text-toolbar-btn"
        data-testid="image-edits-reset"
        title="Drehung, Spiegelung und Farbe zurücksetzen"
        onClick={() => edit({ rotation: 0, flipX: false, filter: undefined })}
        disabled={!edited}
        aria-hidden={!edited}
        tabIndex={edited ? undefined : -1}
        style={{ width: 'auto', padding: '0 0.5rem', fontSize: '0.75rem', visibility: edited ? 'visible' : 'hidden' }}
      >
        Original
      </button>
    </div>
  );
}
