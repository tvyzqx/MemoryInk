// ============================================
// The user's own page templates (template editor)
// ============================================
//
// Own templates live in a library on the device (all projects). A project keeps copies of the
// ones its pages use in `project.templates`, so sync and the PDF export know them even on a
// device whose library lacks them.

import type { BookProject, PageTemplate, TextStyle } from './index.js';
import { generateId } from './index.js';
import { allPages } from './pages.js';

/** Category of templates made in the template editor (if the user leaves it empty) */
export const CUSTOM_TEMPLATE_CATEGORY = 'custom';

/** New id for an own template (`custom-…`, valid for the export API: `[\w-]{1,80}`) */
export function newCustomTemplateId(): string {
  return `custom-${generateId()}`;
}

/** Ids of the templates the pages of a project use (cover and back cover included) */
export function usedTemplateIds(project: Pick<BookProject, 'cover' | 'backCover' | 'pages'>): Set<string> {
  return new Set(allPages(project as BookProject).map((p) => p.templateId));
}

/**
 * Bring `project.templates` in line with the pages: copies of own templates (not built in) that
 * a page uses are added from the library, copies no page uses any more are dropped. A copy the
 * project already has wins over the library (it is updated with `putProjectTemplate`).
 * Returns the project itself if nothing changed.
 */
export function syncProjectTemplates<P extends BookProject>(
  project: P,
  library: readonly PageTemplate[],
  builtInIds: ReadonlySet<string>,
): P {
  const used = usedTemplateIds(project);
  const current = project.templates ?? [];
  const next: PageTemplate[] = current.filter((t) => used.has(t.id) && !builtInIds.has(t.id));
  const have = new Set(next.map((t) => t.id));
  for (const id of used) {
    if (have.has(id) || builtInIds.has(id)) continue;
    const fromLibrary = library.find((t) => t.id === id);
    if (fromLibrary) {
      next.push(fromLibrary);
      have.add(id);
    }
  }
  const unchanged = next.length === current.length && next.every((t, i) => t === current[i]);
  if (unchanged) return project;
  const result: P = { ...project, templates: next };
  if (next.length === 0) delete (result as BookProject).templates;
  return result;
}

/** Replace (or add) the project's copy of a template; pages using it change with it */
export function putProjectTemplate<P extends BookProject>(project: P, template: PageTemplate): P {
  const list = project.templates ?? [];
  const at = list.findIndex((t) => t.id === template.id);
  const templates = at >= 0 ? list.map((t, i) => (i === at ? template : t)) : [...list, template];
  return { ...project, templates };
}

/**
 * Templates to offer and render: built-in ones, then the project's copies, then the rest of the
 * library. For one id the first wins (a project copy over the library version).
 */
export function availablePageTemplates(
  builtIn: readonly PageTemplate[],
  project: Pick<BookProject, 'templates'> | null | undefined,
  library: readonly PageTemplate[],
): PageTemplate[] {
  const seen = new Set<string>();
  const out: PageTemplate[] = [];
  for (const t of [...builtIn, ...(project?.templates ?? []), ...library]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** Slot rotation in degrees, normalised to (-180, 180] and rounded to 0.1°; 0 for invalid values */
export function normalizeSlotRotation(degrees: unknown): number {
  if (typeof degrees !== 'number' || !Number.isFinite(degrees)) return 0;
  let r = ((degrees % 360) + 360) % 360;
  if (r > 180) r -= 360;
  r = Math.round(r * 10) / 10;
  return r === -180 ? 180 : r === 0 ? 0 : r; // no -0
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const FONT_NAME = /^[\w .'-]{1,80}$/;

/**
 * Text style preset of a template slot as sent by a client: unknown keys and invalid values are
 * dropped. Returns undefined if nothing valid is left.
 */
export function sanitizeTextStyle(input: unknown): TextStyle | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const s = input as Record<string, unknown>;
  const out: TextStyle = {};
  if (typeof s.fontFamily === 'string' && FONT_NAME.test(s.fontFamily)) out.fontFamily = s.fontFamily;
  if (typeof s.fontSize === 'number' && s.fontSize >= 1 && s.fontSize <= 500) out.fontSize = s.fontSize;
  if (s.fontWeight === 'normal' || s.fontWeight === 'bold') out.fontWeight = s.fontWeight;
  if (s.fontStyle === 'normal' || s.fontStyle === 'italic') out.fontStyle = s.fontStyle;
  if (typeof s.color === 'string' && HEX_COLOR.test(s.color)) out.color = s.color;
  if (s.align === 'left' || s.align === 'center' || s.align === 'right') out.align = s.align;
  if (s.verticalAlign === 'top' || s.verticalAlign === 'middle' || s.verticalAlign === 'bottom') out.verticalAlign = s.verticalAlign;
  if (typeof s.lineHeight === 'number' && s.lineHeight >= 0.5 && s.lineHeight <= 5) out.lineHeight = s.lineHeight;
  return Object.keys(out).length > 0 ? out : undefined;
}

const TEMPLATE_ID = /^[\w-]{1,80}$/;
/** Largest margin of a template (percent of the page side) */
export const MAX_TEMPLATE_MARGIN = 25;

/** Page colour of a template (`#rrggbb`), undefined for anything else */
export function sanitizeTemplateBackground(value: unknown): string | undefined {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value : undefined;
}

/** Margin of a template in percent of the page side (0–25, 0.1 steps), undefined for 0 or invalid values */
export function sanitizeTemplateMargin(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(Math.min(value, MAX_TEMPLATE_MARGIN) * 10) / 10;
}

/**
 * An own page template as read from storage, the server or a JSON file. Slots with a bad id,
 * type or position make the template invalid (null); optional fields with bad values are dropped.
 */
export function sanitizePageTemplate(input: unknown): PageTemplate | null {
  if (!input || typeof input !== 'object') return null;
  const t = input as Record<string, unknown>;
  if (typeof t.id !== 'string' || !TEMPLATE_ID.test(t.id) || !Array.isArray(t.slots) || t.slots.length > 50) return null;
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
  const template: PageTemplate = {
    id: t.id,
    name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 120) : 'Eigene Vorlage',
    category: typeof t.category === 'string' && t.category.trim() ? t.category.trim().slice(0, 40) : CUSTOM_TEMPLATE_CATEGORY,
    slots,
  };
  if (typeof t.description === 'string' && t.description.trim()) template.description = t.description.trim().slice(0, 500);
  const background = sanitizeTemplateBackground(t.background);
  if (background) template.background = background;
  const margin = sanitizeTemplateMargin(t.margin);
  if (margin !== undefined) template.margin = margin;
  if (typeof t.conflictOf === 'string' && TEMPLATE_ID.test(t.conflictOf) && t.conflictOf !== t.id) template.conflictOf = t.conflictOf;
  return template;
}
