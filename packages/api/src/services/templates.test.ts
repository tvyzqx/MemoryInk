import { describe, it, expect } from 'vitest';
import { exportTemplates, validatePageTemplate } from './templates.js';

const slot = (extra: Record<string, unknown> = {}) => ({ id: 's1', type: 'text', x: 10, y: 10, width: 50, height: 20, ...extra });

describe('validatePageTemplate', () => {
  it('keeps rotation (normalised) and a valid text style preset', () => {
    const t = validatePageTemplate({
      id: 'custom-a',
      name: 'A',
      slots: [slot({ rotation: 370, textStyle: { fontFamily: 'Lora', fontSize: 18, color: '#112233', align: 'left', bogus: 1 } })],
    });
    expect(t?.slots[0]).toEqual({
      id: 's1',
      type: 'text',
      x: 10,
      y: 10,
      width: 50,
      height: 20,
      rotation: 10,
      imageFit: undefined,
      textStyle: { fontFamily: 'Lora', fontSize: 18, color: '#112233', align: 'left' },
    });
  });

  it('drops invalid text styles and zero rotations', () => {
    const t = validatePageTemplate({
      id: 'custom-b',
      slots: [slot({ rotation: 360, textStyle: { fontFamily: "x'}<script>", color: 'javascript:1' } })],
    });
    expect(t?.slots[0]).not.toHaveProperty('rotation');
    expect(t?.slots[0]).not.toHaveProperty('textStyle');
  });

  it('rejects bad ids and slots', () => {
    expect(validatePageTemplate({ id: '../x', slots: [] })).toBeNull();
    expect(validatePageTemplate({ id: 'ok', slots: [{ id: 's', type: 'video', x: 0, y: 0, width: 1, height: 1 }] })).toBeNull();
  });
});

describe('exportTemplates', () => {
  it('never replaces built-in templates; project copies win over client templates', () => {
    const builtIn = new Map([['full', { id: 'full', name: 'Full', category: 'x', slots: [] }]]);
    const own = (name: string) => ({ id: 'custom-1', name, slots: [slot()] });
    const result = exportTemplates(builtIn, [own('Projekt'), { id: 'full', name: 'Fake', slots: [] }], [own('Client')]);
    expect(result.get('full')?.name).toBe('Full');
    expect(result.get('custom-1')?.name).toBe('Projekt');
  });
});
