import type { ImageFilter, ImageRotation, ImageSlotContent } from '@memoryink/core';
import { useAppStore } from '../store';

interface ImageToolbarProps {
  pageIndex: number;
  slotId: string;
  content: ImageSlotContent;
}

const FILTERS: { value: ImageFilter | ''; label: string }[] = [
  { value: '', label: 'Farbe' },
  { value: 'grayscale', label: 'Schwarzweiß' },
  { value: 'sepia', label: 'Sepia' },
];

/** Rotate, mirror and tone the image of the active slot (applied the same way in the PDF) */
export function ImageToolbar({ pageIndex, slotId, content }: ImageToolbarProps) {
  const setSlotImageEdits = useAppStore((s) => s.setSlotImageEdits);
  const rotation = content.rotation ?? 0;
  const edited = rotation !== 0 || content.flipX || content.filter;

  return (
    <div className="text-toolbar image-toolbar" data-testid="image-toolbar" onClick={(e) => e.stopPropagation()}>
      <button
        className="text-toolbar-btn"
        data-testid="image-rotate-left"
        title="Um 90° nach links drehen"
        onClick={() => setSlotImageEdits(pageIndex, slotId, { rotation: (((rotation + 270) % 360) as ImageRotation) })}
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
        onClick={() => setSlotImageEdits(pageIndex, slotId, { rotation: (((rotation + 90) % 360) as ImageRotation) })}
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
        onClick={() => setSlotImageEdits(pageIndex, slotId, { flipX: !content.flipX })}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M7 1v12" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.5 1.5" />
          <path d="M5 3 1.5 11H5V3ZM9 3l3.5 8H9V3Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      </button>
      <span className="text-toolbar-separator" />
      <select
        className="text-toolbar-select"
        data-testid="image-filter"
        title="Farbe des Bildes"
        value={content.filter ?? ''}
        onChange={(e) => setSlotImageEdits(pageIndex, slotId, { filter: (e.target.value || undefined) as ImageFilter | undefined })}
      >
        {FILTERS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>
      {edited && (
        <>
          <span className="text-toolbar-separator" />
          <button
            className="text-toolbar-btn"
            data-testid="image-edits-reset"
            title="Drehung, Spiegelung und Farbe zurücksetzen"
            onClick={() => setSlotImageEdits(pageIndex, slotId, { rotation: 0, flipX: false, filter: undefined })}
            style={{ width: 'auto', padding: '0 0.5rem', fontSize: '0.75rem' }}
          >
            Original
          </button>
        </>
      )}
    </div>
  );
}
