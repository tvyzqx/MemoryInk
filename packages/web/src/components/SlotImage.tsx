import type { CSSProperties } from 'react';
import { coverImageTransform, imageObjectPosition, type ImageFilter, type ImageFit, type ImageRotation } from '@memoryink/core';

interface SlotImageProps {
  src: string;
  fit: ImageFit;
  /** Width / height of the slot (in mm, i.e. the true proportions) */
  slotAspect: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  cropX?: number;
  cropY?: number;
  rotation?: ImageRotation;
  flipX?: boolean;
  filter?: ImageFilter;
}

/**
 * An image in a slot exactly as the export prints it: fit, zoom/pan (cover only),
 * rotation, mirroring and colour filter. Fills its (positioned, clipping) parent.
 *
 * `cropX`/`cropY` choose the part that `cover` shows (`object-position`). The outer box carries zoom/pan in the coordinates of the displayed image
 * (`coverImageTransform`, the formula the export uses); inside it the image is
 * rotated/mirrored. For 90°/270° the image box has the swapped proportions of the
 * slot, so that object-fit works on the unrotated image and the rotated result
 * covers the slot.
 */
export function SlotImage({ src, fit, slotAspect, zoom = 1, panX = 0.5, panY = 0.5, cropX, cropY, rotation = 0, flipX = false, filter }: SlotImageProps) {
  const t = coverImageTransform(fit === 'cover' ? zoom : 1, panX, panY);
  const position = imageObjectPosition(cropX, cropY, rotation, flipX);
  const quarter = rotation === 90 || rotation === 270;
  const aspect = slotAspect > 0 && Number.isFinite(slotAspect) ? slotAspect : 1;
  const turn = `${flipX ? 'scaleX(-1) ' : ''}${rotation ? `rotate(${rotation}deg)` : ''}`.trim();

  const img: CSSProperties = quarter
    ? {
        position: 'absolute',
        left: '50%',
        top: '50%',
        // box of height × width of the slot, centred, then turned by 90°
        width: `${100 / aspect}%`,
        height: `${100 * aspect}%`,
        transform: `translate(-50%, -50%) ${turn}`,
      }
    : { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', transform: turn || undefined };

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        transform: t.scale > 1 ? `scale(${t.scale}) translate(${t.translateX}%, ${t.translateY}%)` : undefined,
        transformOrigin: 'center center',
        filter: filter ? `${filter}(1)` : undefined,
        pointerEvents: 'none',
      }}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        data-testid="slot-image"
        style={{ ...img, objectFit: fit, objectPosition: fit === 'cover' ? `${position.x}% ${position.y}%` : undefined, display: 'block', maxWidth: 'none', userSelect: 'none' }}
      />
    </div>
  );
}
