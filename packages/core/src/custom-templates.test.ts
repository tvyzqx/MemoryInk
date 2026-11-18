import { describe, it, expect } from 'vitest';
import type { BookProject, PageTemplate } from './index.js';
import { availablePageTemplates, newCustomTemplateId, putProjectTemplate, syncProjectTemplates } from './index.js';

const tpl = (id: string, name = id): PageTemplate => ({ id, name, category: 'custom', slots: [] });

function project(templateIds: string[], templates?: PageTemplate[]): BookProject {
  return {
    id: 'p',
    name: 'P',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'b',
    size: { width: 210, height: 210, unit: 'mm' },
    bleed: 3,
    cover: { id: 'c', templateId: 'cover-full', content: [] },
    pages: templateIds.map((templateId, i) => ({ id: `p${i}`, templateId, content: [] })),
    images: [],
    fonts: [],
    ...(templates ? { templates } : {}),
  };
}

const builtIn = new Set(['cover-full', 'single', 'grid']);

describe('own templates in a project', () => {
  it('creates ids the export API accepts', () => {
    expect(newCustomTemplateId()).toMatch(/^custom-[\w-]{1,72}$/);
  });

  it('copies used library templates into the project and drops unused copies', () => {
    const library = [tpl('custom-a'), tpl('custom-b')];
    const p = syncProjectTemplates(project(['single', 'custom-a']), library, builtIn);
    expect(p.templates).toEqual([library[0]]);

    const switched = { ...p, pages: p.pages.map((pg) => ({ ...pg, templateId: 'grid' })) };
    expect(syncProjectTemplates(switched, library, builtIn).templates).toBeUndefined();
  });

  it('keeps the project copy over the library version and copies missing in the library', () => {
    const copy = tpl('custom-a', 'Im Projekt');
    const p = project(['custom-a', 'custom-x'], [copy, tpl('custom-x')]);
    const synced = syncProjectTemplates(p, [tpl('custom-a', 'In der Bibliothek')], builtIn);
    expect(synced).toBe(p);
  });

  it('never stores built-in templates', () => {
    const p = project(['single'], [tpl('single')]);
    expect(syncProjectTemplates(p, [], builtIn).templates).toBeUndefined();
  });

  it('replaces a project copy', () => {
    const p = putProjectTemplate(project(['custom-a'], [tpl('custom-a', 'alt')]), tpl('custom-a', 'neu'));
    expect(p.templates!.map((t) => t.name)).toEqual(['neu']);
    expect(putProjectTemplate(project([]), tpl('custom-b')).templates).toHaveLength(1);
  });

  it('lists built-in, project and library templates once each', () => {
    const list = availablePageTemplates(
      [tpl('single')],
      { templates: [tpl('custom-a', 'Projekt')] },
      [tpl('custom-a', 'Bibliothek'), tpl('custom-b')],
    );
    expect(list.map((t) => `${t.id}:${t.name}`)).toEqual(['single:single', 'custom-a:Projekt', 'custom-b:custom-b']);
  });
});
