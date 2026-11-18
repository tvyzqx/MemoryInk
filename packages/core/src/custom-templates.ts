// ============================================
// The user's own page templates (template editor)
// ============================================
//
// Own templates live in a library on the device (all projects). A project keeps copies of the
// ones its pages use in `project.templates`, so sync and the PDF export know them even on a
// device whose library lacks them.

import type { BookProject, PageTemplate } from './index.js';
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
