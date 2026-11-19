import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { BookProject, PageTemplate } from '@memoryink/core';
import { useAppStore } from './index';
import { getProjectImageBlobs, loadProject, saveImageBlob } from './local-db.js';

const tpl = (id: string, category: string, ...slots: [string, 'image' | 'text'][]): PageTemplate => ({
  id,
  name: id,
  category,
  slots: slots.map(([sid, type], i) => ({ id: sid, type, x: 10, y: 10 + i * 20, width: 80, height: 15 })),
});

const templates = [
  tpl('t', 'grid', ['a', 'image'], ['b', 'image']),
  tpl('title-page', 'special', ['main-image', 'image'], ['title', 'text']),
  tpl('cover-panorama-title', 'cover-spread', ['image', 'image'], ['title', 'text']),
];

function project(): BookProject {
  const img = (id: string) => ({
    id,
    used: true,
    metadata: { filename: `${id}.jpg`, path: `blob:${id}`, width: 300, height: 200, fileSize: 1, mimeType: 'image/jpeg', exif: {} },
  });
  return {
    id: 'proj-actions',
    name: 'Urlaub',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'b',
    size: { width: 200, height: 200, unit: 'mm' },
    bleed: 3,
    fonts: [],
    images: [img('i1'), img('i2'), img('i3'), { ...img('i4'), used: false }],
    cover: {
      id: 'cover',
      templateId: 'title-page',
      content: [
        { slotId: 'main-image', type: 'image', imageId: 'i3' },
        { slotId: 'title', type: 'text', text: 'Sommer' },
      ],
    },
    backCover: { id: 'back', templateId: 't', content: [{ slotId: 'a', type: 'image', imageId: 'i2' }] },
    pages: [
      {
        id: 'p1',
        templateId: 't',
        content: [
          { slotId: 'a', type: 'image', imageId: 'i1' },
          { slotId: 'b', type: 'image', imageId: 'i2' },
        ],
      },
    ],
  };
}

const state = () => useAppStore.getState();

beforeEach(() => {
  useAppStore.setState({ builtInPageTemplates: templates, customTemplates: [], project: project(), selectedPageIndex: 1, step: 'edit' });
  while (state().canUndo()) state().undo();
  useAppStore.setState({ project: project(), selectedPageIndex: 1 });
});

describe('removeImages', () => {
  it('nimmt Fotos aus dem Projekt und von allen Seiten; Rückgängig holt sie zurück', () => {
    state().removeImages(['i2']);
    const p = state().project!;
    expect(p.images.map((i) => i.id)).toEqual(['i1', 'i3', 'i4']);
    expect(p.pages[0]!.content.map((c) => c.slotId)).toEqual(['a']);
    expect(p.backCover!.content).toEqual([]);
    state().undo();
    expect(state().project!.images).toHaveLength(4);
    expect(state().project!.pages[0]!.content).toHaveLength(2);
  });

  it('ändert nichts bei unbekannten Ids und hebt ein wartendes Foto auf', () => {
    const before = state().project;
    state().removeImages(['nope']);
    expect(state().project).toBe(before);
    useAppStore.setState({ placing: { kind: 'image', imageId: 'i4' } });
    state().removeImages(['i4']);
    expect(state().placing).toBeNull();
  });
});

describe('ignoreIssues', () => {
  it('speichert ignorierte Hinweise im Projekt, ohne Rückgängig-Schritt', () => {
    state().removeImages(['i4']);
    state().ignoreIssues(['SLOT_EMPTY|p1|b|', 'SLOT_EMPTY|p1|b|']);
    expect(state().project!.ignoredIssues).toEqual(['SLOT_EMPTY|p1|b|']);
    // undoing the earlier edit keeps the ignored issues
    state().undo();
    expect(state().project!.images).toHaveLength(4);
    expect(state().project!.ignoredIssues).toEqual(['SLOT_EMPTY|p1|b|']);
    state().restoreIgnoredIssues();
    expect(state().project!.ignoredIssues).toBeUndefined();
  });
});

describe('setCoverSpread', () => {
  it('macht den Umschlag zur Fläche: Umschlag-Layout, Foto und Titel ziehen mit, Rückseite bleibt erhalten', () => {
    useAppStore.setState({ selectedPageIndex: -1 });
    state().setCoverSpread(true);
    const p = state().project!;
    expect(p.coverSpread).toBe(true);
    expect(p.cover.templateId).toBe('cover-panorama-title');
    expect(p.cover.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slotId: 'image', imageId: 'i3' }),
        expect.objectContaining({ slotId: 'title', text: 'Sommer' }),
      ]),
    );
    expect(p.backCover?.id).toBe('back');
    // the back cover is part of the surface: the selection moves to the cover
    expect(state().selectedPageIndex).toBe(0);

    state().setCoverSpread(false);
    expect(state().project!.coverSpread).toBeUndefined();
    expect(state().project!.cover.templateId).toBe('title-page');
    state().undo();
    expect(state().project!.coverSpread).toBe(true);
  });
});

describe('closeProject', () => {
  it('speichert sofort, löscht Dateien entfernter Fotos und zeigt die Startseite', async () => {
    const blob = (id: string) => ({ id, projectId: 'proj-actions', blob: new Blob(['x']), filename: `${id}.jpg`, mimeType: 'image/jpeg', width: 1, height: 1 });
    await saveImageBlob(blob('i1'));
    await saveImageBlob(blob('i4'));
    state().removeImages(['i4']);
    await state().closeProject();
    expect(state().project).toBeNull();
    expect(state().step).toBe('import');
    expect(state().canUndo()).toBe(false);
    const stored = await loadProject('proj-actions');
    expect(JSON.parse(stored!.data).images.map((i: { id: string }) => i.id)).toEqual(['i1', 'i2', 'i3']);
    expect((await getProjectImageBlobs('proj-actions')).map((b) => b.id)).toEqual(['i1']);
    expect(state().savedProjects.map((p) => p.id)).toContain('proj-actions');
  });
});
