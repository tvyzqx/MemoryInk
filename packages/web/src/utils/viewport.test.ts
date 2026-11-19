import { describe, it, expect } from 'vitest';
import { appHeightValue } from './viewport';

describe('app height (on-screen keyboard)', () => {
  it('follows the visual viewport, falls back to the window height', () => {
    expect(appHeightValue(412.6, 800)).toBe('413px');
    expect(appHeightValue(undefined, 800)).toBe('800px');
    expect(appHeightValue(0, 640)).toBe('640px');
  });
});
