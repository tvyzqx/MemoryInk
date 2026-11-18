import type { AnySlotContent, BookProject, ImageSlotContent, Page, PageTemplate } from './index.js';
import { allPages } from './pages.js';

type PagesOf = Pick<BookProject, 'cover' | 'backCover' | 'pages'>;

/**
 * Ids of the images shown in the book: content of slots the page's template has. Content of
 * slots the template lacks is invisible (it stays on the page, but is neither shown nor
 * exported). With an unknown template all content counts, so nothing is reported as lost.
 */
export function placedImageIds(project: PagesOf, templates: readonly PageTemplate[]): Set<string> {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const ids = new Set<string>();
  for (const page of allPages(project)) {
    const template = byId.get(page.templateId);
    const slots = template && new Set(template.slots.filter((s) => s.type === 'image').map((s) => s.id));
    for (const c of page.content) {
      if (c.type === 'image' && c.imageId && (!slots || slots.has(c.slotId))) ids.add(c.imageId);
    }
  }
  return ids;
}

/**
 * Bring `used` and the tray (`pending`) in line with the pages after an edit: an image that was
 * in the book before and is not any more goes to the tray „Zum Einsetzen“; an image shown in
 * the book leaves it. Without `before` (new layout) the tray is emptied.
 */
export function updateImageState<P extends PagesOf & Pick<BookProject, 'images'>>(
  before: PagesOf | null,
  after: P,
  templates: readonly PageTemplate[],
): P {
  const placedBefore = before ? placedImageIds(before, templates) : new Set<string>();
  const placedAfter = placedImageIds(after, templates);
  let changed = false;
  const images = after.images.map((img) => {
    const used = placedAfter.has(img.id);
    const pending = !used && (before ? placedBefore.has(img.id) || img.pending === true : false);
    if (img.used === used && (img.pending === true) === pending) return img;
    changed = true;
    const next = { ...img, used };
    if (pending) next.pending = true;
    else delete next.pending;
    return next;
  });
  return changed ? { ...after, images } : after;
}

/** Take images out of the tray (they stay in the project under „Verfügbare Bilder“) */
export function clearPending<P extends Pick<BookProject, 'images'>>(project: P, imageIds?: readonly string[]): P {
  const only = imageIds && new Set(imageIds);
  if (!project.images.some((img) => img.pending && (!only || only.has(img.id)))) return project;
  return {
    ...project,
    images: project.images.map((img) => {
      if (!img.pending || (only && !only.has(img.id))) return img;
      const { pending: _pending, ...rest } = img;
      return rest;
    }),
  };
}

/**
 * Content for a page that switches to another template. Content whose slot exists in the new
 * template with the same type stays; the rest is filled into the free slots of that type in
 * the order of the old template (images with a fresh framing). Images left over leave the page
 * (→ tray); text left over stays hidden under its old slot, so switching back restores it.
 * With an unknown old template the content is kept as it is.
 */
export function remapPageContent(page: Page, from: PageTemplate | undefined, to: PageTemplate): AnySlotContent[] {
  if (!from) return page.content;
  const fromOrder = new Map(from.slots.map((s, i) => [s.id, i]));
  const target = new Map(to.slots.map((s) => [s.id, s.type]));
  const visible = page.content
    .filter((c) => fromOrder.has(c.slotId) && !(c.type === 'image' && !c.imageId))
    .sort((a, b) => fromOrder.get(a.slotId)! - fromOrder.get(b.slotId)!);
  const hidden = page.content.filter((c) => !fromOrder.has(c.slotId));

  const result: AnySlotContent[] = [];
  const taken = new Set<string>();
  const rest: AnySlotContent[] = [];
  for (const c of visible) {
    if (target.get(c.slotId) === c.type && !taken.has(c.slotId)) {
      result.push(c);
      taken.add(c.slotId);
    } else rest.push(c);
  }
  // hidden text from an earlier switch comes back into its own slot
  const hiddenKept: AnySlotContent[] = [];
  for (const c of hidden) {
    if (target.get(c.slotId) === c.type && !taken.has(c.slotId)) {
      result.push(c);
      taken.add(c.slotId);
    } else if (!target.has(c.slotId)) hiddenKept.push(c);
  }
  const leftoverText: AnySlotContent[] = [];
  for (const c of rest) {
    const slot = to.slots.find((s) => s.type === c.type && !taken.has(s.id));
    if (slot) {
      taken.add(slot.id);
      result.push(
        c.type === 'image'
          ? ({ ...(c as ImageSlotContent), slotId: slot.id, zoom: 1, panX: 0.5, panY: 0.5 } as ImageSlotContent)
          : { ...c, slotId: slot.id },
      );
    } else if (c.type === 'text') leftoverText.push(c);
  }
  const keep = leftoverText.filter((c) => !target.has(c.slotId));
  return [...result, ...hiddenKept, ...keep];
}
