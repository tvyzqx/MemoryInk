import type { AnySlotContent, BookProject, ImageSlotContent, Page, PageTemplate, Position, SlotDefinition } from './index.js';
import { masterImageIds } from './masters.js';
import { allPages } from './pages.js';
import { resetFraming } from './print.js';

type PagesOf = Pick<BookProject, 'cover' | 'backCover' | 'pages' | 'masters'>;

/**
 * How often each image is shown in the book: content of slots the page's template has. Content of
 * slots the template lacks is invisible (it stays on the page, but is neither shown nor
 * exported). With an unknown template all content counts, so nothing is reported as lost.
 */
function placementCounts(project: PagesOf, templates: readonly PageTemplate[]): Map<string, number> {
  const byId = new Map(templates.map((t) => [t.id, t]));
  const counts = new Map<string, number>();
  for (const id of masterImageIds(project)) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const page of allPages(project)) {
    const template = byId.get(page.templateId);
    const slots = template && new Set(template.slots.filter((s) => s.type === 'image').map((s) => s.id));
    for (const c of page.content) {
      if (c.type === 'image' && c.imageId && (!slots || slots.has(c.slotId))) counts.set(c.imageId, (counts.get(c.imageId) ?? 0) + 1);
    }
  }
  return counts;
}

/** Ids of the images shown in the book (see `placementCounts`) */
export function placedImageIds(project: PagesOf, templates: readonly PageTemplate[]): Set<string> {
  return new Set(placementCounts(project, templates).keys());
}

/**
 * Bring `used` and the tray (`pending`) in line with the pages after an edit: an image that was
 * in the book before and is not any more goes to the tray „Zum Einsetzen“; an image shown in
 * the book leaves it. Without `before` (new layout) the tray is emptied.
 *
 * `takenOut`: the edit took photos off one page (removed, replaced, layout without room). They go
 * to the tray even if another page still shows them — the cover photo usually is inside the book
 * as well — and stay there until they are placed once more.
 */
export function updateImageState<P extends PagesOf & Pick<BookProject, 'images'>>(
  before: PagesOf | null,
  after: P,
  templates: readonly PageTemplate[],
  { takenOut = false }: { takenOut?: boolean } = {},
): P {
  const placedBefore = before ? placementCounts(before, templates) : new Map<string, number>();
  const placedAfter = placementCounts(after, templates);
  let changed = false;
  const images = after.images.map((img) => {
    const was = placedBefore.get(img.id) ?? 0;
    const is = placedAfter.get(img.id) ?? 0;
    const used = is > 0;
    let pending = before !== null && img.pending === true;
    if (is > was) pending = false;
    else if (is < was && (!used || takenOut)) pending = true;
    if (img.used === used && (img.pending === true) === pending) return img;
    changed = true;
    const next = { ...img, used };
    if (pending) next.pending = true;
    else delete next.pending;
    return next;
  });
  return changed ? { ...after, images } : after;
}

/**
 * Image slot that takes a photo dropped on (or tapped onto) `slotId` — `null`: the page beside
 * the slots. An image slot takes it itself. Texts cannot hold photos, but often lie on top of one
 * (title on the cover photo) or next to it (chapter page): then the image slot below the point
 * takes it, else the nearest free one, else the nearest. `point` in percent of the page, default
 * the centre of the slot. Null if the layout has no image slots.
 */
export function imageSlotForDrop(template: PageTemplate, page: Page, slotId: string | null, point?: Position): SlotDefinition | null {
  const hit = template.slots.find((s) => s.id === slotId);
  if (hit?.type === 'image') return hit;
  const imageSlots = template.slots.filter((s) => s.type === 'image');
  const at = point ?? (hit ? { x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 } : { x: 50, y: 50 });
  const distance = (s: SlotDefinition) =>
    Math.hypot(Math.max(s.x - at.x, 0, at.x - (s.x + s.width)), Math.max(s.y - at.y, 0, at.y - (s.y + s.height)));
  // later slots are drawn on top
  const below = [...imageSlots].reverse().find((s) => distance(s) === 0);
  if (below) return below;
  const filled = new Set(page.content.flatMap((c) => (c.type === 'image' && c.imageId ? [c.slotId] : [])));
  const free = imageSlots.filter((s) => !filled.has(s.id));
  return [...(free.length > 0 ? free : imageSlots)].sort((a, b) => distance(a) - distance(b))[0] ?? null;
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
          ? resetFraming({ ...(c as ImageSlotContent), slotId: slot.id })
          : { ...c, slotId: slot.id },
      );
    } else if (c.type === 'text') leftoverText.push(c);
  }
  const keep = leftoverText.filter((c) => !target.has(c.slotId));
  return [...result, ...hiddenKept, ...keep];
}
