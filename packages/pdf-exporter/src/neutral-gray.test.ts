import { describe, it, expect } from 'vitest';
import { grayNeutralOperators } from './neutral-gray.js';

describe('grayNeutralOperators', () => {
  it('rewrites neutral fill and stroke colours to gray', () => {
    const { content, count } = grayNeutralOperators('1 1 1 RG 1 1 1 rg\n0 0 0 rg\nBT /F4 12 Tf <36> Tj ET\n0.5 0.5 0.5 RG');
    expect(content).toBe('1 G 1 g\n0 g\nBT /F4 12 Tf <36> Tj ET\n0.5 G');
    expect(count).toBe(4);
  });

  it('keeps colours, partial matches and other operators', () => {
    const src = '0.101961 0.372549 0.705882 rg\n0 0 0.5 rg\n10 10 10 re\n0 0 0 k\n1 0 0 1 0 0 cm\n0.2 0.2 0.20 rg';
    expect(grayNeutralOperators(src)).toEqual({ content: src, count: 0 });
  });
});
