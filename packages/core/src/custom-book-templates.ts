// ============================================
// The user's own book templates (book template editor)
// ============================================
//
// A book template only matters when a layout is generated (cover template, page sequence,
// format, bleed, fonts). Own book templates live in a library on the device; projects only keep
// the id. A JSON bundle carries a book template together with the own page templates it uses.

import type { BookProject, BookTemplate, ColorScheme, PageSequenceItem, PageTemplate, Size, Unit } from './index.js';
import { generateId } from './index.js';
import { CUSTOM_TEMPLATE_CATEGORY, newCustomTemplateId, normalizeSlotRotation, sanitizeTextStyle } from './custom-templates.js';

/** Format marker of an exported book template (JSON) */
export const BOOK_TEMPLATE_BUNDLE_FORMAT = 'memoryink-book-template';
export const BOOK_TEMPLATE_BUNDLE_VERSION = 1;

/** Upper bounds (sanitising) */
const MAX_SEQUENCE = 100;
const MAX_REPEAT = 500;
const MAX_FONTS = 10;

const ID = /^[\w-]{1,80}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const FONT_NAME = /^[\w .'-]{1,80}$/;
const UNITS: readonly Unit[] = ['mm', 'cm', 'in', 'px'];

/** New id for an own book template (`custom-book-…`) */
export function newCustomBookTemplateId(): string {
  return `custom-book-${generateId()}`;
}

/** Page template ids a book template refers to (cover first, then the sequence; no duplicates) */
export function bookTemplatePageIds(book: Pick<BookTemplate, 'coverTemplateId' | 'pageSequence'>): string[] {
  return [...new Set([book.coverTemplateId, ...book.pageSequence.map((s) => s.templateId)])];
}

function sanitizeRepeat(value: unknown): PageSequenceItem['repeat'] | null {
  if (value === 'once' || value === 'auto') return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return Math.min(value, MAX_REPEAT);
  return null;
}

function sanitizeSize(value: unknown): Size | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  const unit = UNITS.includes(s.unit as Unit) ? (s.unit as Unit) : 'mm';
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 2000;
  return ok(s.width) && ok(s.height) ? { width: s.width, height: s.height, unit } : null;
}

function sanitizeColors(value: unknown): ColorScheme | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const c = value as Record<string, unknown>;
  const keys = ['primary', 'secondary', 'background', 'text'] as const;
  if (!keys.every((k) => typeof c[k] === 'string' && HEX_COLOR.test(c[k] as string))) return undefined;
  return { primary: c.primary as string, secondary: c.secondary as string, background: c.background as string, text: c.text as string };
}

/**
 * A book template as read from storage or a JSON file: invalid fields fall back or are
 * dropped, sequence entries with a bad id or repeat are skipped. Null without a usable id,
 * format or cover template.
 */
export function sanitizeBookTemplate(input: unknown): BookTemplate | null {
  if (!input || typeof input !== 'object') return null;
  const t = input as Record<string, unknown>;
  if (typeof t.id !== 'string' || !ID.test(t.id)) return null;
  if (typeof t.coverTemplateId !== 'string' || !ID.test(t.coverTemplateId)) return null;
  const defaultSize = sanitizeSize(t.defaultSize);
  if (!defaultSize) return null;
  const pageSequence: PageSequenceItem[] = [];
  for (const raw of Array.isArray(t.pageSequence) ? t.pageSequence.slice(0, MAX_SEQUENCE) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const repeat = sanitizeRepeat(item.repeat);
    if (typeof item.templateId === 'string' && ID.test(item.templateId) && repeat !== null) {
      pageSequence.push({ templateId: item.templateId, repeat });
    }
  }
  const fonts = Array.isArray(t.fonts)
    ? t.fonts.filter((f): f is string => typeof f === 'string' && FONT_NAME.test(f)).slice(0, MAX_FONTS)
    : [];
  const bleed = typeof t.bleed === 'number' && t.bleed >= 0 && t.bleed <= 10 ? t.bleed : 3;
  const colorScheme = sanitizeColors(t.colorScheme);
  const book: BookTemplate = {
    id: t.id,
    name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 120) : 'Eigenes Buch-Template',
    category: typeof t.category === 'string' && t.category.trim() ? t.category.trim().slice(0, 40) : CUSTOM_TEMPLATE_CATEGORY,
    defaultSize,
    bleed,
    coverTemplateId: t.coverTemplateId,
    pageSequence,
  };
  if (typeof t.description === 'string' && t.description.trim()) book.description = t.description.trim().slice(0, 500);
  if (fonts.length > 0) book.fonts = fonts;
  if (colorScheme) book.colorScheme = colorScheme;
  return book;
}

/** Book templates to offer: built-in ones first, then the library (built-in ids win) */
export function availableBookTemplates(builtIn: readonly BookTemplate[], library: readonly BookTemplate[]): BookTemplate[] {
  const ids = new Set(builtIn.map((b) => b.id));
  return [...builtIn, ...library.filter((b) => !ids.has(b.id))];
}

/**
 * Start values for a book template from a project: format, bleed, fonts and cover template.
 * The sequence starts with the first content page once; every other layout the pages use
 * follows as 'auto' (in order of first use), so a new layout shares the images among them.
 */
export function bookTemplateFromProject(
  project: Pick<BookProject, 'name' | 'size' | 'bleed' | 'fonts' | 'cover' | 'pages'>,
): Omit<BookTemplate, 'id'> {
  const [first, ...rest] = project.pages;
  const pageSequence: PageSequenceItem[] = [];
  if (first) pageSequence.push({ templateId: first.templateId, repeat: 'once' });
  const seen = new Set<string>();
  for (const page of rest) {
    if (seen.has(page.templateId)) continue;
    seen.add(page.templateId);
    pageSequence.push({ templateId: page.templateId, repeat: 'auto' });
  }
  if (first && !seen.has(first.templateId) && rest.length === 0) {
    // a one-page project: its layout also fills the rest of the book
    pageSequence.push({ templateId: first.templateId, repeat: 'auto' });
  }
  const book: Omit<BookTemplate, 'id'> = {
    name: project.name.trim() ? `${project.name.trim()} (Vorlage)` : 'Eigenes Buch-Template',
    category: CUSTOM_TEMPLATE_CATEGORY,
    defaultSize: { ...project.size },
    bleed: project.bleed,
    coverTemplateId: project.cover.templateId,
    pageSequence,
  };
  if (project.fonts.length > 0) book.fonts = [...project.fonts];
  return book;
}

export interface BookTemplateBundle {
  format: typeof BOOK_TEMPLATE_BUNDLE_FORMAT;
  version: number;
  bookTemplate: BookTemplate;
  /** Own page templates the book template uses (built-in ones are not included) */
  pageTemplates: PageTemplate[];
}

/** JSON bundle of a book template with the own page templates it uses */
export function exportBookTemplateBundle(
  book: BookTemplate,
  pageTemplates: readonly PageTemplate[],
  builtInPageIds: ReadonlySet<string>,
): BookTemplateBundle {
  const used = new Set(bookTemplatePageIds(book));
  return {
    format: BOOK_TEMPLATE_BUNDLE_FORMAT,
    version: BOOK_TEMPLATE_BUNDLE_VERSION,
    bookTemplate: book,
    pageTemplates: pageTemplates.filter((t) => used.has(t.id) && !builtInPageIds.has(t.id)),
  };
}

function sanitizePageTemplate(input: unknown): PageTemplate | null {
  if (!input || typeof input !== 'object') return null;
  const t = input as Record<string, unknown>;
  if (typeof t.id !== 'string' || !ID.test(t.id) || !Array.isArray(t.slots) || t.slots.length > 50) return null;
  const slots: PageTemplate['slots'] = [];
  for (const raw of t.slots) {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Record<string, unknown>;
    const nums = [s.x, s.y, s.width, s.height];
    if (typeof s.id !== 'string' || (s.type !== 'image' && s.type !== 'text')) return null;
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    const slot: PageTemplate['slots'][number] = {
      id: s.id.slice(0, 80),
      type: s.type,
      x: s.x as number,
      y: s.y as number,
      width: s.width as number,
      height: s.height as number,
    };
    const rotation = normalizeSlotRotation(s.rotation);
    if (rotation) slot.rotation = rotation;
    if (s.imageFit === 'cover' || s.imageFit === 'contain' || s.imageFit === 'fill') slot.imageFit = s.imageFit;
    const textStyle = sanitizeTextStyle(s.textStyle);
    if (textStyle) slot.textStyle = textStyle;
    slots.push(slot);
  }
  return {
    id: t.id,
    name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 120) : 'Eigene Vorlage',
    category: typeof t.category === 'string' && t.category.trim() ? t.category.trim().slice(0, 40) : CUSTOM_TEMPLATE_CATEGORY,
    slots,
  };
}

export interface ImportedBookTemplate {
  bookTemplate: BookTemplate;
  /** Page templates to add to the library (ids already rewritten where needed) */
  pageTemplates: PageTemplate[];
  /** Page template ids the book refers to that are neither built in nor available */
  missingPageTemplateIds: string[];
}

const sameSlots = (a: PageTemplate, b: PageTemplate) => JSON.stringify(a.slots) === JSON.stringify(b.slots);

/**
 * Read a JSON bundle (or a bare book template). The book gets a new id if the id is taken.
 * Page templates already in the library with the same slots are reused; one with the same id
 * but other slots gets a new id (references in the book follow). Throws on unusable input.
 */
export function importBookTemplateBundle(
  input: unknown,
  context: {
    builtInPageIds: ReadonlySet<string>;
    pageLibrary: readonly PageTemplate[];
    /** Ids of built-in and library book templates */
    bookIdsTaken: ReadonlySet<string>;
  },
): ImportedBookTemplate {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
  if (!raw) throw new Error('Keine Buch-Vorlage (JSON-Objekt erwartet).');
  const isBundle = raw.format === BOOK_TEMPLATE_BUNDLE_FORMAT;
  if (isBundle && (typeof raw.version !== 'number' || raw.version > BOOK_TEMPLATE_BUNDLE_VERSION)) {
    throw new Error('Diese Buch-Vorlage stammt aus einer neueren Version von MemoryInk.');
  }
  const book = sanitizeBookTemplate(isBundle ? raw.bookTemplate : raw);
  if (!book) throw new Error('Keine gültige Buch-Vorlage (Format, Titelseite oder ID fehlt).');

  const rename = new Map<string, string>();
  const toAdd: PageTemplate[] = [];
  const bundled = (isBundle && Array.isArray(raw.pageTemplates) ? raw.pageTemplates : [])
    .map(sanitizePageTemplate)
    .filter((t): t is PageTemplate => t !== null && !context.builtInPageIds.has(t.id));
  for (const t of bundled) {
    const existing = context.pageLibrary.find((l) => l.id === t.id);
    if (existing && sameSlots(existing, t)) continue;
    if (existing) {
      const id = newCustomTemplateId();
      rename.set(t.id, id);
      toAdd.push({ ...t, id });
    } else {
      toAdd.push(t);
    }
  }
  const mapId = (id: string) => rename.get(id) ?? id;
  const result: BookTemplate = {
    ...book,
    id: context.bookIdsTaken.has(book.id) ? newCustomBookTemplateId() : book.id,
    coverTemplateId: mapId(book.coverTemplateId),
    pageSequence: book.pageSequence.map((s) => ({ ...s, templateId: mapId(s.templateId) })),
  };
  const known = new Set([...context.builtInPageIds, ...context.pageLibrary.map((t) => t.id), ...toAdd.map((t) => t.id)]);
  return {
    bookTemplate: result,
    pageTemplates: toAdd,
    missingPageTemplateIds: bookTemplatePageIds(result).filter((id) => !known.has(id)),
  };
}
