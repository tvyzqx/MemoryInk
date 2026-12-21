import { BACK_COVER_PAGE_INDEX, COVER_PAGE_INDEX, SAFE_MARGIN_MM } from '@memoryink/core';

interface PageGuidesProps {
  /** Page index (-1 = cover, -2 = back cover, 0..n-1 = content) */
  pageIndex: number;
  widthMm: number;
  heightMm: number;
  bleed: number;
  /** Edge without bleed: the fold in the spread view, the binding of books without bleed there */
  innerSide?: 'left' | 'right';
  /** Margin to the trim edges (default 5 mm) */
  edgeMm?: number;
  /** Content pages: bound side and the margin to the binding there */
  gutter?: { side: 'left' | 'right'; mm: number };
  /** Cover: label of the outer area (hardcover: wrap around the board instead of bleed) */
  outerLabel?: string;
  /** Cover: safety margin to the spine (edge margin + spine tolerance) */
  spineSafeMm?: number;
  /** Cover as one surface: position of the spine (mm from the left trim edge) */
  surfaceSpine?: { x: number; width: number };
}

const pct = (mm: number, total: number) => `${(mm / total) * 100}%`;

/**
 * Print guides drawn over the page preview (which shows the trim area):
 * the bleed outside the trim edge and the safety margin inside it.
 * On the cover the spine side has no bleed — it continues into the spine.
 */
export function PageGuides({ pageIndex, widthMm, heightMm, bleed, innerSide, edgeMm = SAFE_MARGIN_MM, gutter, outerLabel, spineSafeMm, surfaceSpine }: PageGuidesProps) {
  // the surface has bleed on all sides; its spine lies inside
  const spineSide =
    surfaceSpine ? null : pageIndex === COVER_PAGE_INDEX ? 'left' : pageIndex === BACK_COVER_PAGE_INDEX ? 'right' : null;
  const b = (side: 'left' | 'right' | 'top' | 'bottom') => (side === spineSide || side === innerSide ? 0 : bleed);
  /** Safety margin of a side: binding (content pages), spine (cover) or the trim edge */
  const safe = (side: 'left' | 'right') =>
    gutter?.side === side ? gutter.mm : spineSide === side && spineSafeMm !== undefined ? spineSafeMm : edgeMm;

  return (
    <div className="page-guides" data-testid="page-guides" aria-hidden="true">
      {bleed > 0 && (
        <div
          className="page-guide-bleed"
          data-testid="guide-bleed"
          style={{
            left: `-${pct(b('left'), widthMm)}`,
            right: `-${pct(b('right'), widthMm)}`,
            top: `-${pct(b('top'), heightMm)}`,
            bottom: `-${pct(b('bottom'), heightMm)}`,
          }}
        >
          <span className="page-guide-label page-guide-label-bleed">{outerLabel ?? `Beschnitt ${formatMm(bleed)} mm`}</span>
        </div>
      )}
      <div
        className="page-guide-safe"
        data-testid="guide-safe"
        data-gutter-side={gutter?.side}
        style={{
          left: pct(safe('left'), widthMm),
          right: pct(safe('right'), widthMm),
          top: pct(edgeMm, heightMm),
          bottom: pct(edgeMm, heightMm),
        }}
      >
        <span className="page-guide-label page-guide-label-safe">
          Sicherheitsabstand {formatMm(edgeMm)} mm{gutter ? ` · Bund ${formatMm(gutter.mm)} mm` : ''}
          {spineSide && spineSafeMm !== undefined && spineSafeMm !== edgeMm ? ` · Rücken ${formatMm(spineSafeMm)} mm` : ''}
        </span>
      </div>
      {gutter && (
        <div
          className={`page-guide-gutter page-guide-gutter-${gutter.side}`}
          data-testid="guide-gutter"
          title={`Bund: ${formatMm(gutter.mm)} mm Abstand zur Bindung`}
          style={{ width: pct(gutter.mm, widthMm) }}
        />
      )}
      {spineSide && <div className={`page-guide-spine page-guide-spine-${spineSide}`} title="Buchrücken" />}
      {surfaceSpine && (
        <div
          className="page-guide-surface-spine"
          data-testid="guide-surface-spine"
          title={`Buchrücken ${formatMm(surfaceSpine.width)} mm`}
          style={{ left: pct(surfaceSpine.x, widthMm), width: pct(surfaceSpine.width, widthMm) }}
        >
          <span className="page-guide-label">Rücken {formatMm(surfaceSpine.width)} mm</span>
        </div>
      )}
    </div>
  );
}

function formatMm(v: number): string {
  return v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
}
