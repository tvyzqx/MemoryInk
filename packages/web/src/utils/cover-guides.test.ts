import { describe, it, expect } from 'vitest';
import { coverSpecFor, NEW_PROJECT_EXPORT_SETTINGS, PRINT_SERVICE_PRESETS, DEFAULT_PRINT_SERVICE_ID } from '@memoryink/core';
import { coverGuideInfo } from './cover-guides';

const preset = PRINT_SERVICE_PRESETS.find((p) => p.id === DEFAULT_PRINT_SERVICE_ID)!;

describe('coverGuideInfo', () => {
  it('Hardcover mit Vorgabe: Einschlag der Druckerei, Rückenabstand mit Toleranz', () => {
    const spec = coverSpecFor(NEW_PROJECT_EXPORT_SETTINGS, preset);
    const info = coverGuideInfo({ wrap: 15, spineWidth: 10 }, spec, undefined, 5);
    expect(info.outerLabel).toBe('Einschlag 15 mm (Druckerei-Vorgabe)');
    // 10 % of 10 mm = 1 mm
    expect(info.spineSafeMm).toBe(6);
  });

  it('eigener Einschlag und Rundung der Toleranz auf 0,5 mm', () => {
    const spec = coverSpecFor({ ...NEW_PROJECT_EXPORT_SETTINGS, coverWrapMm: 18 }, preset);
    const info = coverGuideInfo({ wrap: 18, spineWidth: 13 }, spec, 18, 5);
    expect(info.outerLabel).toBe('Einschlag 18 mm (eigener Wert)');
    expect(info.spineSafeMm).toBe(6.5); // 1.3 mm → 1.5 mm
  });

  it('ohne Vorgabe: Einschlag wie Beschnitt; Softcover: Beschnitt, keine Toleranz', () => {
    const hard = coverSpecFor({ coverType: 'hardcover' });
    expect(coverGuideInfo({ wrap: 3, spineWidth: 8 }, hard, undefined, 5)).toEqual({
      outerLabel: 'Einschlag 3 mm (wie Beschnitt)',
      spineSafeMm: 5,
    });
    const soft = coverSpecFor({ coverType: 'softcover' });
    expect(coverGuideInfo({ wrap: 3, spineWidth: 8 }, soft, undefined, 5).outerLabel).toBe('Beschnitt 3 mm');
  });
});
