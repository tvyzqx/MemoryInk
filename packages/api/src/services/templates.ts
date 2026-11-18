import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSlotRotation, sanitizeTextStyle, type PageTemplate, type SlotDefinition } from '@memoryink/core';

/**
 * Directory holding `pages/*.json` and `books/*.json`.
 * Works from src/ (tsx) and dist/ (node) — both are 4 levels below the repo root.
 */
export const TEMPLATES_DIR =
  process.env.TEMPLATES_DIR ||
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../templates');

const MAX_SLOTS = 50;

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Validate a page template (built-in or sent by the client). Returns null if invalid. */
export function validatePageTemplate(input: unknown): PageTemplate | null {
  if (!input || typeof input !== 'object') return null;
  const t = input as Record<string, unknown>;
  if (typeof t.id !== 'string' || !/^[\w-]{1,80}$/.test(t.id)) return null;
  if (!Array.isArray(t.slots) || t.slots.length > MAX_SLOTS) return null;

  const slots: SlotDefinition[] = [];
  for (const raw of t.slots) {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Record<string, unknown>;
    if (typeof s.id !== 'string' || (s.type !== 'image' && s.type !== 'text')) return null;
    if (![s.x, s.y, s.width, s.height].every(isNum)) return null;
    const rotation = normalizeSlotRotation(s.rotation);
    const textStyle = sanitizeTextStyle(s.textStyle);
    slots.push({
      id: s.id.slice(0, 80),
      type: s.type,
      x: s.x as number,
      y: s.y as number,
      width: s.width as number,
      height: s.height as number,
      ...(rotation !== 0 && { rotation }),
      imageFit: s.imageFit === 'contain' || s.imageFit === 'fill' || s.imageFit === 'cover' ? s.imageFit : undefined,
      ...(textStyle && { textStyle }),
    });
  }

  return {
    id: t.id,
    name: typeof t.name === 'string' ? t.name.slice(0, 120) : t.id,
    category: typeof t.category === 'string' ? t.category.slice(0, 40) : 'custom',
    background: typeof t.background === 'string' ? t.background.slice(0, 40) : undefined,
    margin: isNum(t.margin) ? t.margin : undefined,
    slots,
  };
}

/** Parse the optional `templates` field of an export request */
export function parseClientTemplates(input: unknown): PageTemplate[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 500).map(validatePageTemplate).filter((t): t is PageTemplate => t !== null);
}

/**
 * Templates for an export: built-in ones, then the project's own copies (`project.templates`),
 * then those the client sent. Built-in ids are never replaced; a project copy wins over a
 * client template with the same id.
 */
export function exportTemplates(
  builtIn: ReadonlyMap<string, PageTemplate>,
  projectTemplates: unknown,
  clientTemplates: unknown,
): Map<string, PageTemplate> {
  const templates = new Map(builtIn);
  for (const t of [...parseClientTemplates(projectTemplates), ...parseClientTemplates(clientTemplates)]) {
    if (!templates.has(t.id)) templates.set(t.id, t);
  }
  return templates;
}

/** Load all built-in page templates from TEMPLATES_DIR/pages */
export async function loadPageTemplates(dir = path.join(TEMPLATES_DIR, 'pages')): Promise<Map<string, PageTemplate>> {
  const map = new Map<string, PageTemplate>();
  let files: string[] = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json'));
  } catch {
    console.warn(`[templates] Verzeichnis nicht gefunden: ${dir}`);
    return map;
  }
  for (const file of files) {
    try {
      const t = validatePageTemplate(JSON.parse(await fs.readFile(path.join(dir, file), 'utf-8')));
      if (t) map.set(t.id, t);
      else console.warn(`[templates] Ungültige Vorlage: ${file}`);
    } catch (err) {
      console.warn(`[templates] Konnte ${file} nicht lesen:`, err);
    }
  }
  return map;
}
