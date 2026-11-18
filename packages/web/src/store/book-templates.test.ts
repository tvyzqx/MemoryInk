import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { BookTemplate } from '@memoryink/core';
import { useAppStore } from './index';

const book = (id: string, name = id): BookTemplate => ({
  id,
  name,
  category: 'custom',
  defaultSize: { width: 210, height: 210, unit: 'mm' },
  bleed: 3,
  coverTemplateId: 'title-page',
  pageSequence: [{ templateId: 'full-bleed', repeat: 'auto' }],
});

describe('own book templates in the store', () => {
  const stored = new Map<string, string>();
  const state = () => useAppStore.getState();

  beforeEach(() => {
    stored.clear();
    globalThis.localStorage = {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
    } as Storage;
    useAppStore.setState({ customBookTemplates: [], builtInBookTemplates: [book('travel', 'Reise')], step: 'template' });
  });

  it('lists built-in templates first, saves, replaces and deletes own ones (persisted)', () => {
    state().saveCustomBookTemplate(book('custom-book-1', 'Eins'));
    state().saveCustomBookTemplate(book('custom-book-2', 'Zwei'));
    state().saveCustomBookTemplate(book('custom-book-1', 'Eins neu'));
    expect(state().bookTemplates.map((b) => b.name)).toEqual(['Reise', 'Eins neu', 'Zwei']);
    expect(JSON.parse(stored.get('memoryink:book-templates')!)).toHaveLength(2);

    state().deleteCustomBookTemplate('custom-book-2');
    expect(state().bookTemplates.map((b) => b.id)).toEqual(['travel', 'custom-book-1']);
    expect(JSON.parse(stored.get('memoryink:book-templates')!)).toHaveLength(1);
  });

  it('opens the editor and returns to the previous step, selecting the saved template', () => {
    state().openBookTemplateEditor({ templateId: 'travel' });
    expect(state().step).toBe('book-template-editor');
    expect(state().bookTemplateEditor).toEqual({ templateId: 'travel', fromProject: false, returnStep: 'template' });
    state().closeBookTemplateEditor('custom-book-1');
    expect(state().step).toBe('template');
    expect(state().bookTemplateEditor).toBeNull();
    expect(state().selectedBookTemplateId).toBe('custom-book-1');
  });
});
