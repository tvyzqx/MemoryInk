import { describe, it, expect } from 'vitest';
import {
  getImageOrientation,
  convertUnit,
  generateId,
  DEFAULT_EXPORT_SETTINGS,
} from './index.js';

// ============================================
// getImageOrientation
// ============================================

describe('getImageOrientation', () => {
  it('returns landscape for wide images', () => {
    expect(getImageOrientation(1920, 1080)).toBe('landscape');
    expect(getImageOrientation(4000, 3000)).toBe('landscape');
  });

  it('returns portrait for tall images', () => {
    expect(getImageOrientation(1080, 1920)).toBe('portrait');
    expect(getImageOrientation(3000, 4000)).toBe('portrait');
  });

  it('returns square for ~square images', () => {
    expect(getImageOrientation(1000, 1000)).toBe('square');
    // within 5% ratio → square
    expect(getImageOrientation(1000, 1040)).toBe('square');
    expect(getImageOrientation(1040, 1000)).toBe('square');
  });

  it('returns landscape at exactly ratio > 1.05', () => {
    // 1051 / 1000 = 1.051 → landscape
    expect(getImageOrientation(1051, 1000)).toBe('landscape');
  });

  it('returns portrait at exactly ratio < 0.95', () => {
    // 949 / 1000 = 0.949 → portrait
    expect(getImageOrientation(949, 1000)).toBe('portrait');
  });
});

// ============================================
// convertUnit
// ============================================

describe('convertUnit', () => {
  it('converts mm to cm', () => {
    expect(convertUnit(10, 'mm', 'cm')).toBeCloseTo(1);
    expect(convertUnit(210, 'mm', 'cm')).toBeCloseTo(21);
  });

  it('converts cm to mm', () => {
    expect(convertUnit(1, 'cm', 'mm')).toBeCloseTo(10);
    expect(convertUnit(21, 'cm', 'mm')).toBeCloseTo(210);
  });

  it('converts mm to inches', () => {
    expect(convertUnit(25.4, 'mm', 'in')).toBeCloseTo(1);
    expect(convertUnit(254, 'mm', 'in')).toBeCloseTo(10);
  });

  it('converts inches to mm', () => {
    expect(convertUnit(1, 'in', 'mm')).toBeCloseTo(25.4);
    expect(convertUnit(10, 'in', 'mm')).toBeCloseTo(254);
  });

  it('converts px to mm using default 300 dpi', () => {
    // 300px / 300dpi = 1 inch = 25.4mm
    expect(convertUnit(300, 'px', 'mm')).toBeCloseTo(25.4);
  });

  it('converts mm to px using default 300 dpi', () => {
    expect(convertUnit(25.4, 'mm', 'px')).toBeCloseTo(300);
  });

  it('converts px to mm with custom dpi', () => {
    // 96px / 96dpi = 1 inch = 25.4mm
    expect(convertUnit(96, 'px', 'mm', 96)).toBeCloseTo(25.4);
  });

  it('handles identity conversion (same unit)', () => {
    expect(convertUnit(42, 'mm', 'mm')).toBeCloseTo(42);
    expect(convertUnit(5, 'in', 'in')).toBeCloseTo(5);
  });
});

// ============================================
// generateId
// ============================================

describe('generateId', () => {
  it('returns a non-empty string', () => {
    expect(typeof generateId()).toBe('string');
    expect(generateId().length).toBeGreaterThan(0);
  });

  it('generates unique IDs', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateId()));
    expect(ids.size).toBe(100);
  });

  it('contains a hyphen separator', () => {
    expect(generateId()).toContain('-');
  });
});

// ============================================
// DEFAULT_EXPORT_SETTINGS
// ============================================

describe('DEFAULT_EXPORT_SETTINGS', () => {
  it('has expected defaults', () => {
    expect(DEFAULT_EXPORT_SETTINGS.format).toBe('pdf');
    expect(DEFAULT_EXPORT_SETTINGS.target).toBe('all');
    expect(DEFAULT_EXPORT_SETTINGS.dpi).toBe(300);
    expect(DEFAULT_EXPORT_SETTINGS.colorProfile).toBe('sRGB');
    expect(DEFAULT_EXPORT_SETTINGS.includeBleedMarks).toBe(true);
    expect(DEFAULT_EXPORT_SETTINGS.includeCropMarks).toBe(true);
    expect(DEFAULT_EXPORT_SETTINGS.quality).toBe(95);
  });
});
