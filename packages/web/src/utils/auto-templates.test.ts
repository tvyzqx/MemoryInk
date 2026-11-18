import { describe, it, expect, beforeEach } from 'vitest';
import type { PageTemplate } from '@memoryink/core';
import { autoLayoutCandidates, readExcludedAutoTemplates, writeExcludedAutoTemplates } from './auto-templates';

const t = (id: string, types: Array<'image' | 'text'>): PageTemplate => ({
  id,
  name: id,
  category: 'custom',
  slots: types.map((type, i) => ({ id: `s${i}`, type, x: 0, y: 0, width: 10, height: 10 })),
});

describe('own templates in the automatic layout', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  });

  it('offers only templates with an image slot', () => {
    const list = autoLayoutCandidates([t('a', ['image', 'text']), t('b', ['text']), t('c', [])]);
    expect(list.map((x) => x.id)).toEqual(['a']);
  });

  it('remembers the switched-off ids and survives broken data', () => {
    expect(readExcludedAutoTemplates().size).toBe(0);
    writeExcludedAutoTemplates(new Set(['custom-1', 'custom-2']));
    expect([...readExcludedAutoTemplates()]).toEqual(['custom-1', 'custom-2']);
    localStorage.setItem('memoryink:auto-layout-excluded', '{kaputt');
    expect(readExcludedAutoTemplates().size).toBe(0);
    localStorage.setItem('memoryink:auto-layout-excluded', '[1, "x"]');
    expect([...readExcludedAutoTemplates()]).toEqual(['x']);
  });
});
