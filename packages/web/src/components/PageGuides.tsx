import { BACK_COVER_PAGE_INDEX, COVER_PAGE_INDEX, SAFE_MARGIN_MM } from '@memoryink/core';

interface PageGuidesProps {
  /** Page index (-1 = cover, -2 = back cover, 0..n-1 = content) */
  pageIndex: number;
  widthMm: number;
  heightMm: number;
  bleed: number;
  /** Spread view: edge at the fold — the bleed is not drawn over the facing page */
  innerSide?: 'left' | 'right';
}

const pct = (mm: number, total: number) => `${(mm / total) * 100}%`;

/**
 * Print guides drawn over the page preview (which shows the trim area):
 * the bleed outside the trim edge and the safety margin inside it.
 * On the cover the spine side has no bleed — it continues into the spine.
 */
export function PageGuides({ pageIndex, widthMm, heightMm, bleed, innerSide }: PageGuidesProps) {
  const spineSide =
    pageIndex === COVER_PAGE_INDEX ? 'left' : pageIndex === BACK_COVER_PAGE_INDEX ? 'right' : null;
  const b = (side: 'left' | 'right' | 'top' | 'bottom') => (side === spineSide || side === innerSide ? 0 : bleed);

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
          <span className="page-guide-label page-guide-label-bleed">Beschnitt {formatMm(bleed)} mm</span>
        </div>
      )}
      <div
        className="page-guide-safe"
        data-testid="guide-safe"
        style={{
          left: pct(SAFE_MARGIN_MM, widthMm),
          right: pct(SAFE_MARGIN_MM, widthMm),
          top: pct(SAFE_MARGIN_MM, heightMm),
          bottom: pct(SAFE_MARGIN_MM, heightMm),
        }}
      >
        <span className="page-guide-label page-guide-label-safe">Sicherheitsabstand {SAFE_MARGIN_MM} mm</span>
      </div>
      {spineSide && <div className={`page-guide-spine page-guide-spine-${spineSide}`} title="Buchrücken" />}
    </div>
  );
}

function formatMm(v: number): string {
  return v.toLocaleString('de-DE', { maximumFractionDigits: 1 });
}
