import { describe, it, expect } from 'vitest';
import type { BookProject, MergeConflict } from '@memoryink/core';
import { describeConflict } from './describe.js';

const project = {
  id: 'p',
  name: 'X',
  cover: { id: 'cov', templateId: 'c', content: [] },
  pages: [
    { id: 'a', templateId: 's', content: [] },
    { id: 'b', templateId: 's', content: [] },
  ],
  images: [{ id: 'i1', metadata: { filename: 'strand.jpg' }, used: true }],
} as unknown as BookProject;

const c = (unit: MergeConflict['unit'], overwritten: unknown, kept?: unknown): MergeConflict => ({
  unit,
  winner: 'local',
  kept,
  overwritten,
});

describe('describeConflict', () => {
  it('labels the units in German with the restorable value', () => {
    expect(describeConflict(c({ kind: 'field', path: ['name'] }, 'Sommer'), project)).toEqual({
      label: 'Projektname',
      value: '„Sommer“',
    });
    expect(describeConflict(c({ kind: 'field', path: ['exportSettings', 'dpi'] }, 300), project).label).toBe(
      'Exporteinstellung „dpi“',
    );
    expect(describeConflict(c({ kind: 'pageOrder' }, ['b', 'a']), project).label).toBe('Reihenfolge der Seiten');
    expect(describeConflict(c({ kind: 'pageTemplate', pageId: 'b' }, 'grid'), project)).toEqual({
      label: 'Seite 2: Layout',
      value: '„grid“',
    });
    expect(
      describeConflict(c({ kind: 'slot', pageId: 'cov', slotId: 't' }, { slotId: 't', type: 'text', text: 'Hallo  Welt' }), project),
    ).toEqual({ label: 'Titelseite: Text', value: '„Hallo Welt“' });
    expect(
      describeConflict(c({ kind: 'slot', pageId: 'a', slotId: 's' }, { slotId: 's', type: 'image', imageId: 'i1' }), project),
    ).toEqual({ label: 'Seite 1: Bild', value: 'strand.jpg' });
    expect(
      describeConflict(c({ kind: 'slot', pageId: 'gone', slotId: 's' }, undefined, { slotId: 's', type: 'text', text: 'x' }), project),
    ).toEqual({ label: 'Gelöschte Seite: Text', value: 'leer' });
    expect(describeConflict(c({ kind: 'image', imageId: 'i1', field: 'group' }, undefined), project)).toEqual({
      label: 'Bild „strand.jpg“: Gruppe',
      value: 'nicht gesetzt',
    });
  });
});
