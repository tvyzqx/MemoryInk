/**
 * German labels for units overwritten by a sync merge (notice „N Änderungen überschrieben“).
 */
import type { AnySlotContent, BookProject, MergeConflict } from '@memoryink/core';

const FIELD_LABELS: Record<string, string> = {
  name: 'Projektname',
  bookTemplateId: 'Buchvorlage',
  size: 'Buchformat',
  bleed: 'Beschnitt',
  fonts: 'Schriften',
  cover: 'Titelseite',
  backCover: 'Rückseite',
  coverSpread: 'Umschlag als eine Fläche',
  masters: 'Masterseiten',
  pageSides: 'Lage der Seiten (links/rechts)',
  bindingBleed: 'Beschnitt am Bund',
  ignoredIssues: 'Ignorierte Prüfhinweise',
};

function pageLabel(project: BookProject | null, pageId: string): string {
  if (!project) return 'Seite';
  if (project.cover?.id === pageId) return 'Titelseite';
  if (project.backCover?.id === pageId) return 'Rückseite';
  const index = project.pages.findIndex((p) => p.id === pageId);
  return index >= 0 ? `Seite ${index + 1}` : 'Gelöschte Seite';
}

function shorten(text: string, max = 40): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function imageName(project: BookProject | null, conflict: MergeConflict, imageId: string): string {
  const img = project?.images.find((i) => i.id === imageId) ?? conflict.images?.find((i) => i.id === imageId);
  return img?.metadata.filename ?? 'Bild';
}

function slotValue(project: BookProject | null, conflict: MergeConflict, value: unknown): string {
  if (value === undefined) return 'leer';
  const content = value as AnySlotContent;
  if (content.type === 'text') return `„${shorten(content.text)}“`;
  return imageName(project, conflict, content.imageId);
}

function plainValue(value: unknown): string {
  if (value === undefined || value === null) return 'nicht gesetzt';
  if (typeof value === 'string') return `„${shorten(value)}“`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value.join(', ') || 'keine';
  if (typeof value === 'object' && 'width' in value && 'height' in value) {
    const s = value as { width: number; height: number; unit?: string };
    return `${s.width} × ${s.height}${s.unit ? ` ${s.unit}` : ''}`;
  }
  return 'andere Fassung';
}

export interface ConflictDescription {
  /** What was overwritten, e.g. „Seite 3: Text“ */
  label: string;
  /** The value of the other device that can be restored */
  value: string;
}

/** Label of an overwritten unit in the current project */
export function describeConflict(conflict: MergeConflict, project: BookProject | null): ConflictDescription {
  const unit = conflict.unit;
  switch (unit.kind) {
    case 'field': {
      const [first, second] = unit.path;
      const label =
        first === 'exportSettings' ? `Exporteinstellung „${second}“` : (FIELD_LABELS[first!] ?? `Projekt: ${first}`);
      const value = first === 'cover' || first === 'backCover' ? 'andere Fassung' : plainValue(conflict.overwritten);
      return { label, value };
    }
    case 'pageOrder':
      return { label: 'Reihenfolge der Seiten', value: 'andere Reihenfolge' };
    case 'pageTemplate':
      return { label: `${pageLabel(project, unit.pageId)}: Layout`, value: plainValue(conflict.overwritten) };
    case 'pageBackground':
      return {
        label: `${pageLabel(project, unit.pageId)}: Seitenfarbe`,
        value: typeof conflict.overwritten === 'string' ? conflict.overwritten : 'Farbe der Vorlage',
      };
    case 'pageMaster': {
      const id = conflict.overwritten;
      return {
        label: `${pageLabel(project, unit.pageId)}: Masterseite`,
        value: id === null ? 'keine' : id === undefined ? 'automatisch' : `„${project?.masters?.find((m) => m.id === id)?.name ?? 'gelöscht'}“`,
      };
    }
    case 'slot': {
      const sample = (conflict.overwritten ?? conflict.kept) as AnySlotContent | undefined;
      const what = sample?.type === 'text' ? 'Text' : 'Bild';
      return { label: `${pageLabel(project, unit.pageId)}: ${what}`, value: slotValue(project, conflict, conflict.overwritten) };
    }
    case 'image': {
      const name = imageName(project, conflict, unit.imageId);
      return unit.field === 'group'
        ? { label: `Bild „${name}“: Gruppe`, value: plainValue(conflict.overwritten) }
        : { label: `Bild „${name}“: Angaben`, value: 'andere Fassung' };
    }
    case 'template': {
      const sample = (conflict.kept ?? conflict.overwritten) as { name?: string } | undefined;
      return {
        label: `Eigene Vorlage „${shorten(sample?.name ?? unit.templateId)}“`,
        value: conflict.overwritten === undefined ? 'nicht vorhanden' : 'andere Fassung',
      };
    }
  }
}
