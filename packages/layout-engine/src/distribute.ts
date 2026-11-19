import {
  getImageOrientation,
  remapPageContent,
  type AnySlotContent,
  type ImageOrientation,
  type ImageSlotContent,
  type Page,
  type PageTemplate,
  type ProjectImage,
  type SlotDefinition,
} from '@memoryink/core';
import { LOOKAHEAD, layoutAutoPages, orientationScore, slotOrientation } from './book-layout.js';

// ============================================
// Distributing photos in an existing book: layout changes, filling empty slots, reflowing
// pages and appending pages for photos not in the book yet.
// ============================================

export interface PageSize {
  /** Page size (any unit — only the aspect ratio matters) */
  pageWidth: number;
  pageHeight: number;
}

/** A photo to place; `content` is its current slot content (edits, framing) if it is on a page */
interface Item {
  img: ProjectImage;
  content?: ImageSlotContent;
  /** Page the photo is on now */
  pageId?: string;
}

function takenAt(img: ProjectImage): number | undefined {
  const d = img.metadata.exif?.dateTaken;
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isFinite(t) ? t : undefined;
}

/** Chronological order (EXIF date, undated last, then file name) — as in the book layout */
function chronoCompare(a: ProjectImage, b: ProjectImage): number {
  const ta = takenAt(a) ?? Number.MAX_SAFE_INTEGER;
  const tb = takenAt(b) ?? Number.MAX_SAFE_INTEGER;
  return ta - tb || a.metadata.filename.localeCompare(b.metadata.filename, 'de', { numeric: true });
}

/** Orientation as shown: a quarter turn swaps landscape and portrait */
function itemOrientation(item: Item): ImageOrientation {
  const { width, height } = item.img.metadata;
  const turned = item.content?.rotation === 90 || item.content?.rotation === 270;
  return getImageOrientation((turned ? height : width) || 1, (turned ? width : height) || 1);
}

function imageSlots(template: PageTemplate): SlotDefinition[] {
  return template.slots.filter((s) => s.type === 'image');
}

/** Reading order of slots: rows from top to bottom (offsets up to 5 % count as one row), then left to right */
function readingOrder(slots: SlotDefinition[]): SlotDefinition[] {
  return [...slots].sort((a, b) => (Math.abs(a.y - b.y) > 5 ? a.y - b.y : a.x - b.x));
}

/**
 * Of more items than slots keep `slots.length`: the slots (largest first) take the best fitting
 * item among the next ones of the queue, so the order is kept apart from small swaps.
 */
function selectItems(slots: SlotDefinition[], items: Item[], size: PageSize): Item[] {
  if (items.length <= slots.length) return items;
  const window = items.slice(0, slots.length + LOOKAHEAD);
  const kept: Item[] = [];
  for (const slot of [...slots].sort((a, b) => b.width * b.height - a.width * a.height)) {
    const so = slotOrientation(slot, size.pageWidth, size.pageHeight);
    let bestIdx = 0;
    window.forEach((item, i) => {
      if (orientationScore(itemOrientation(item), so) > orientationScore(itemOrientation(window[bestIdx]!), so)) bestIdx = i;
    });
    kept.push(...window.splice(bestIdx, 1));
  }
  return kept;
}

/**
 * Match items (at most as many as slots) to slots: best orientation first, then larger slots
 * and earlier items; afterwards earlier photos move to earlier slots (reading order) where
 * that costs no orientation fit.
 */
function matchItems(slots: SlotDefinition[], items: Item[], size: PageSize): Map<string, Item> {
  const orient = new Map(slots.map((s) => [s.id, slotOrientation(s, size.pageWidth, size.pageHeight)]));
  const score = (item: Item, slot: SlotDefinition) => orientationScore(itemOrientation(item), orient.get(slot.id)!);
  const pairs: { slot: SlotDefinition; item: Item; i: number; score: number }[] = [];
  items.forEach((item, i) => slots.forEach((slot) => pairs.push({ slot, item, i, score: score(item, slot) })));
  pairs.sort((a, b) => b.score - a.score || b.slot.width * b.slot.height - a.slot.width * a.slot.height || a.i - b.i);

  const bySlot = new Map<string, Item>();
  const placed = new Set<Item>();
  for (const p of pairs) {
    if (bySlot.has(p.slot.id) || placed.has(p.item)) continue;
    bySlot.set(p.slot.id, p.item);
    placed.add(p.item);
  }

  const ordered = readingOrder(slots.filter((s) => bySlot.has(s.id)));
  for (let changed = true, rounds = 0; changed && rounds < ordered.length * ordered.length; rounds++) {
    changed = false;
    for (let a = 0; a < ordered.length; a++) {
      for (let b = a + 1; b < ordered.length; b++) {
        const sa = ordered[a]!;
        const sb = ordered[b]!;
        const ia = bySlot.get(sa.id)!;
        const ib = bySlot.get(sb.id)!;
        if (chronoCompare(ia.img, ib.img) <= 0) continue;
        if (score(ia, sb) + score(ib, sa) < score(ia, sa) + score(ib, sb)) continue;
        bySlot.set(sa.id, ib);
        bySlot.set(sb.id, ia);
        changed = true;
      }
    }
  }
  return bySlot;
}

/** Slot content for an item: unchanged in its own slot, else the edits stay and the framing starts fresh */
function contentFor(item: Item, slotId: string, pageId: string | undefined): ImageSlotContent {
  if (item.content && item.content.slotId === slotId && item.pageId === pageId) return item.content;
  if (item.content) return { ...item.content, slotId, zoom: 1, panX: 0.5, panY: 0.5 };
  return { slotId, type: 'image', imageId: item.img.id, panX: 0.5, panY: 0.5, zoom: 1 };
}

/** Image contents of a page that its template shows, in the template's slot order */
function visibleImages(page: Page, template: PageTemplate, imagesById: ReadonlyMap<string, ProjectImage>): Item[] {
  const order = new Map(imageSlots(template).map((s, i) => [s.id, i]));
  return page.content
    .filter((c): c is ImageSlotContent => c.type === 'image' && !!c.imageId && order.has(c.slotId) && imagesById.has(c.imageId))
    .sort((a, b) => order.get(a.slotId)! - order.get(b.slotId)!)
    .map((content) => ({ img: imagesById.get(content.imageId)!, content, pageId: page.id }));
}

// --------------------------------------------
// Candidates
// --------------------------------------------

/**
 * Time the photos of a page were taken (median); a page without dated photos takes the time of
 * the nearest page before it, else after it. Undefined if no page has a dated photo.
 */
export function pageReferenceTime(
  pages: readonly Page[],
  index: number,
  imagesById: ReadonlyMap<string, ProjectImage>,
): number | undefined {
  const timeOf = (page: Page | undefined): number | undefined => {
    const times = (page?.content ?? [])
      .flatMap((c) => {
        const img = c.type === 'image' && c.imageId ? imagesById.get(c.imageId) : undefined;
        const t = img && takenAt(img);
        return t === undefined ? [] : [t];
      })
      .sort((a, b) => a - b);
    return times.length > 0 ? times[Math.floor((times.length - 1) / 2)] : undefined;
  };
  for (let d = 0; d < pages.length; d++) {
    const t = timeOf(pages[index - d]) ?? timeOf(pages[index + d]);
    if (t !== undefined) return t;
  }
  return undefined;
}

/**
 * Order photos for a page: closest in time to `reference` first (undated ones last, by name);
 * without a reference chronologically.
 */
export function orderByTime(images: readonly ProjectImage[], reference: number | undefined): ProjectImage[] {
  if (reference === undefined) return [...images].sort(chronoCompare);
  const distance = (img: ProjectImage) => {
    const t = takenAt(img);
    return t === undefined ? Number.POSITIVE_INFINITY : Math.abs(t - reference);
  };
  return [...images].sort((a, b) => distance(a) - distance(b) || chronoCompare(a, b));
}

// --------------------------------------------
// Operations on one page
// --------------------------------------------

export interface PageFillResult {
  content: AnySlotContent[];
  /** Ids of the candidates now on the page */
  usedCandidateIds: string[];
}

/**
 * Content for a page that switches from template `from` to `to`. Text is mapped as by
 * `remapPageContent`. The page's photos are matched to the new image slots by orientation
 * (earlier photos into earlier slots); if there are fewer slots, the photos beyond them leave
 * the page. Free slots are filled from `candidates` (in their order, small swaps for a better
 * orientation fit). With an unknown old template the content is kept.
 */
export function relayoutPage(
  page: Page,
  from: PageTemplate | undefined,
  to: PageTemplate,
  candidates: readonly ProjectImage[],
  imagesById: ReadonlyMap<string, ProjectImage>,
  size: PageSize,
): PageFillResult {
  if (!from) return { content: remapPageContent(page, from, to), usedCandidateIds: [] };
  const text = remapPageContent({ ...page, content: page.content.filter((c) => c.type !== 'image') }, from, to);
  const slots = imageSlots(to);
  const own = [...visibleImages(page, from, imagesById)].sort((a, b) => chronoCompare(a.img, b.img));
  const kept = selectItems(slots, own, size);
  const byOwnSlot = matchItems(slots, kept, size);

  const free = slots.filter((s) => !byOwnSlot.has(s.id));
  const onPage = new Set(own.map((i) => i.img.id));
  const extra = candidates.filter((img) => !onPage.has(img.id)).map((img): Item => ({ img }));
  const added = selectItems(free, extra, size);
  const all = added.length > 0 ? matchItems(slots, [...kept, ...added], size) : byOwnSlot;

  const images = [...all].map(([slotId, item]) => contentFor(item, slotId, page.id));
  return { content: [...images, ...text], usedCandidateIds: added.map((i) => i.img.id) };
}

/** Fill the free image slots of a page from `candidates`; photos on the page stay where they are */
export function fillPageSlots(
  page: Page,
  template: PageTemplate,
  candidates: readonly ProjectImage[],
  imagesById: ReadonlyMap<string, ProjectImage>,
  size: PageSize,
): PageFillResult {
  const filled = new Set(visibleImages(page, template, imagesById).map((i) => i.content!.slotId));
  const free = imageSlots(template).filter((s) => !filled.has(s.id));
  const onPage = new Set(page.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : [])));
  const items = selectItems(free, candidates.filter((img) => !onPage.has(img.id)).map((img): Item => ({ img })), size);
  if (items.length === 0) return { content: page.content, usedCandidateIds: [] };
  const bySlot = matchItems(free, items, size);
  // replaces empty or hidden-and-unshown content of these slots
  const content = page.content.filter((c) => !bySlot.has(c.slotId));
  for (const [slotId, item] of bySlot) content.push(contentFor(item, slotId, page.id));
  return { content, usedCandidateIds: items.map((i) => i.img.id) };
}

/** Number of image slots of a template the page's photos do not fill */
export function freeImageSlotCount(page: Page, template: PageTemplate, imagesById: ReadonlyMap<string, ProjectImage>): number {
  return imageSlots(template).length - visibleImages(page, template, imagesById).length;
}

// --------------------------------------------
// Operations on the book
// --------------------------------------------

export interface ReflowInput extends PageSize {
  pages: readonly Page[];
  /** First page (index into `pages`) to reflow */
  start: number;
  templates: ReadonlyMap<string, PageTemplate>;
  imagesById: ReadonlyMap<string, ProjectImage>;
  /** Photos to take in as well (e.g. the tray „Zum Einsetzen“) */
  extraImages?: readonly ProjectImage[];
  /** Templates for pages appended when the photos do not fit into the existing pages */
  autoTemplates: readonly PageTemplate[];
}

/** Consecutive pages with the same `chapterId` (pages without chapter form runs as well) */
export function chapterRuns(pages: readonly Page[]): Page[][] {
  const runs: Page[][] = [];
  for (const page of pages) {
    const last = runs[runs.length - 1];
    if (last && last[0]!.chapterId === page.chapterId) last.push(page);
    else runs.push([page]);
  }
  return runs;
}

/**
 * For each run the index of the run a photo belongs to by time: the run whose photos' time
 * range contains it or is nearest; undated photos go to the last run.
 */
function assignToRuns(
  runs: readonly (readonly Page[])[],
  images: readonly ProjectImage[],
  templates: ReadonlyMap<string, PageTemplate>,
  imagesById: ReadonlyMap<string, ProjectImage>,
): ProjectImage[][] {
  const ranges = runs.map((run) => {
    const times = run.flatMap((page) => {
      const t = templates.get(page.templateId);
      return t ? visibleImages(page, t, imagesById).flatMap((i) => takenAt(i.img) ?? []) : [];
    });
    return times.length > 0 ? { min: Math.min(...times), max: Math.max(...times) } : undefined;
  });
  const out = runs.map((): ProjectImage[] => []);
  for (const img of images) {
    const t = takenAt(img);
    let best = runs.length - 1;
    if (t !== undefined) {
      let bestDistance = Number.POSITIVE_INFINITY;
      ranges.forEach((r, i) => {
        if (!r) return;
        const d = t < r.min ? r.min - t : t > r.max ? t - r.max : 0;
        if (d < bestDistance) {
          bestDistance = d;
          best = i;
        }
      });
    }
    out[best]?.push(img);
  }
  return out;
}

/**
 * Redistribute the photos of the pages from `start` on (plus `extraImages`, each photo once) chronologically over
 * these pages, keeping each page's template and its text. Photos left over get new pages at the
 * end; pages that had photos and get none any more (at the end) are removed unless they hold text.
 * Chapters (`Page.chapterId`) are kept apart: each chapter is redistributed on its own, new
 * pages go to the end of their chapter and the extra photos to the chapter nearest in time.
 */
export function reflowPages(input: ReflowInput): Page[] {
  const { pages, start, templates, imagesById } = input;
  const result: Page[] = pages.slice(0, start);
  const runs = chapterRuns(pages.slice(start));
  const extraImages = input.extraImages ?? [];
  if (runs.length === 0) {
    const previous = result[result.length - 1]?.templateId;
    return [...result, ...appendPagesFor(extraImages, input.autoTemplates, input, previous)];
  }
  const extra = assignToRuns(runs, extraImages, templates, imagesById);
  runs.forEach((run, i) => result.push(...reflowRun(run, extra[i]!, input, result[result.length - 1]?.templateId)));
  return result;
}

function reflowRun(run: readonly Page[], extraImages: readonly ProjectImage[], input: ReflowInput, previousTemplateId: string | undefined): Page[] {
  const { templates, imagesById } = input;
  const size: PageSize = { pageWidth: input.pageWidth, pageHeight: input.pageHeight };
  // a photo shown twice in this part of the book is placed once
  const items: Item[] = [];
  const seen = new Set<string>();
  const add = (item: Item) => {
    if (seen.has(item.img.id)) return;
    seen.add(item.img.id);
    items.push(item);
  };
  for (const page of run) {
    const template = templates.get(page.templateId);
    if (template) visibleImages(page, template, imagesById).forEach(add);
  }
  for (const img of extraImages) add({ img });
  const queue = items.sort((a, b) => chronoCompare(a.img, b.img));

  const result: Page[] = [];
  for (const page of run) {
    const template = templates.get(page.templateId);
    if (!template) {
      result.push(page);
      continue;
    }
    const slots = imageSlots(template);
    const hadImages = visibleImages(page, template, imagesById).length > 0;
    const window = queue.slice(0, slots.length + LOOKAHEAD);
    const taken = selectItems(slots, window, size).slice(0, slots.length);
    for (const item of taken) queue.splice(queue.indexOf(item), 1);
    const bySlot = matchItems(slots, taken, size);
    const slotIds = new Set(slots.map((s) => s.id));
    const rest = page.content.filter((c) => !(c.type === 'image' && slotIds.has(c.slotId)));
    const content = [...[...bySlot].map(([slotId, item]) => contentFor(item, slotId, page.id)), ...rest];
    const hasText = content.some((c) => c.type === 'text' && c.text.trim() !== '');
    if (bySlot.size === 0 && hadImages && !hasText) continue;
    result.push({ ...page, content });
  }
  if (queue.length > 0) {
    const previous = result[result.length - 1]?.templateId ?? previousTemplateId;
    const chapterId = run[0]?.chapterId;
    const added = appendPagesFor(queue.map((i) => i.img), input.autoTemplates, size, previous);
    result.push(...added.map((p) => (chapterId ? { ...p, chapterId } : p)));
  }
  return result;
}

/**
 * Insert new pages for photos not in the book: in a book with chapters each photo goes to the
 * chapter nearest in time (new pages at the chapter's end), otherwise all pages are appended.
 * Returns the new list of pages and the index of the first new page (-1: none).
 */
export function insertPagesFor(
  pages: readonly Page[],
  images: readonly ProjectImage[],
  templates: ReadonlyMap<string, PageTemplate>,
  imagesById: ReadonlyMap<string, ProjectImage>,
  autoTemplates: readonly PageTemplate[],
  size: PageSize,
): { pages: Page[]; firstNew: number } {
  if (!pages.some((p) => p.chapterId)) {
    const added = appendPagesFor(images, autoTemplates, size, pages[pages.length - 1]?.templateId);
    return { pages: [...pages, ...added], firstNew: added.length > 0 ? pages.length : -1 };
  }
  const runs = chapterRuns(pages);
  // photos only go into chapters, not into pages without one (e.g. the title page)
  const chapterRunIndexes = runs.flatMap((run, i) => (run[0]!.chapterId ? [i] : []));
  const byChapter = assignToRuns(chapterRunIndexes.map((i) => runs[i]!), images, templates, imagesById);
  const result: Page[] = [];
  let firstNew = -1;
  runs.forEach((run, i) => {
    result.push(...run);
    const k = chapterRunIndexes.indexOf(i);
    const imgs = k >= 0 ? byChapter[k]! : [];
    if (imgs.length === 0) return;
    const added = appendPagesFor(imgs, autoTemplates, size, run[run.length - 1]!.templateId);
    if (added.length > 0 && firstNew < 0) firstNew = result.length;
    result.push(...added.map((p) => ({ ...p, chapterId: run[0]!.chapterId })));
  });
  return { pages: result, firstNew };
}

/** New pages for photos (in chronological order) with fitting templates from `autoTemplates` */
export function appendPagesFor(
  images: readonly ProjectImage[],
  autoTemplates: readonly PageTemplate[],
  size: PageSize,
  previousTemplateId?: string,
): Page[] {
  const queue = [...images].sort(chronoCompare);
  return layoutAutoPages(queue, autoTemplates, size.pageWidth, size.pageHeight, previousTemplateId);
}
