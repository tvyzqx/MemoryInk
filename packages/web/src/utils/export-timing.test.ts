import { describe, it, expect, beforeEach } from 'vitest';
import { estimateExportMs, formatDuration, recordExportDuration } from './export-timing';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    },
  });
});

describe('export-timing', () => {
  it('schätzt erst nach einem Export, skaliert mit der Seitenzahl', () => {
    expect(estimateExportMs('print', 20)).toBeNull();
    recordExportDuration('print', 20_000, 20);
    expect(estimateExportMs('print', 20)).toBe(20_000);
    // fixed part (5 s) + 0.75 s per page
    expect(estimateExportMs('print', 40)).toBe(35_000);
    expect(estimateExportMs('proof', 20)).toBeNull();
  });

  it('ignoriert ungültige Dauern', () => {
    recordExportDuration('proof', 0, 5);
    recordExportDuration('proof', Number.NaN, 5);
    expect(estimateExportMs('proof', 5)).toBeNull();
  });

  it('formatiert Minuten und Sekunden', () => {
    expect(formatDuration(42_000)).toBe('0:42');
    expect(formatDuration(725_400)).toBe('12:05');
    expect(formatDuration(-5)).toBe('0:00');
  });
});
