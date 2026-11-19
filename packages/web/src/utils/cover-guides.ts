import type { CoverSpec } from '@memoryink/core';
const fmt = (v: number) => v.toLocaleString('de-DE', { maximumFractionDigits: 1 });

/**
 * Labels of the cover guides: hardcover wrap (value and source — it differs between print
 * services) and the safety margin to the spine (edge margin + the spine's production tolerance).
 */
export function coverGuideInfo(
  geo: { wrap: number; spineWidth: number },
  spec: CoverSpec,
  ownWrapMm: number | undefined,
  edgeMm: number,
): { outerLabel: string; spineSafeMm: number } {
  const tolerance = spec.spineModel?.tolerancePercent ?? 0;
  // the spine can be up to `tolerance` % wider or narrower → the fold moves; round up to 0.5 mm
  const shift = Math.ceil(((geo.spineWidth * tolerance) / 100) * 2) / 2;
  const source = ownWrapMm !== undefined ? 'eigener Wert' : spec.coverWrapMm !== undefined ? 'Druckerei-Vorgabe' : 'wie Beschnitt';
  return {
    outerLabel:
      spec.coverType === 'hardcover'
        ? `Einschlag ${fmt(geo.wrap)} mm (${source})`
        : `Beschnitt ${fmt(geo.wrap)} mm`,
    spineSafeMm: edgeMm + shift,
  };
}
