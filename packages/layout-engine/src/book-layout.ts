import {
  generateId,
  getImageOrientation,
  type BookTemplate,
  type ImageOrientation,
  type Page,
  type PageTemplate,
  type ProjectImage,
  type SlotDefinition,
  type AnySlotContent,
} from '@memoryink/core';
import { CHAPTER_TEMPLATE_ID, groupIntoChapters, layoutChapterPages, type ChapterMode } from './chapters.js';

// ============================================
// Book layout v2 — works with ProjectImage IDs
// ============================================

export interface BookLayoutInput {
  images: ProjectImage[];
  bookTemplate: BookTemplate;
  pageTemplates: Map<string, PageTemplate>;
  /** Page size (any unit — only the aspect ratio matters) */
  pageWidth: number;
  pageHeight: number;
  /** Title printed in the first text slot of the cover / title page */
  title?: string;
  /**
   * Further templates for the 'auto' part (e.g. the user's own templates): they share the
   * remaining images with the book template's 'auto' entries. Templates without image slots and
   * ids already in the pool are skipped.
   */
  extraAutoTemplates?: readonly PageTemplate[];
  /**
   * Group the photos of the 'auto' part into chapters (by day or by place); each chapter starts
   * with an opening page from `chapterTemplateId` (default: CHAPTER_TEMPLATE_ID) if available.
   */
  chapters?: ChapterMode;
  chapterTemplateId?: string;
}

export interface BookLayoutOutput {
  cover: Page;
  /** Only if the book template sets a back cover template that is available */
  backCover?: Page;
  pages: Page[];
  usedImageIds: string[];
}

/** Orientation of a slot on the real page (percentages are relative to width/height) */
export function slotOrientation(slot: SlotDefinition, pageWidth: number, pageHeight: number): ImageOrientation {
  return getImageOrientation(slot.width * pageWidth, slot.height * pageHeight);
}

export function imageOrientation(img: ProjectImage): ImageOrientation {
  return getImageOrientation(img.metadata.width || 1, img.metadata.height || 1);
}

function takenAt(img: ProjectImage): number {
  const d = img.metadata.exif?.dateTaken;
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
}

/** Chronological order (EXIF date, then file name) */
export function sortChronologically(images: ProjectImage[]): ProjectImage[] {
  return [...images].sort(
    (a, b) => takenAt(a) - takenAt(b) || a.metadata.filename.localeCompare(b.metadata.filename, 'de', { numeric: true }),
  );
}

export function orientationScore(img: ImageOrientation, slot: ImageOrientation): number {
  if (img === slot) return 2;
  if (img === 'square' || slot === 'square') return 1;
  return 0;
}

/** How many images beyond the slot count may be considered (small reordering) */
export const LOOKAHEAD = 2;

/**
 * Assign images to the image slots of a template.
 * Greedy: each slot (largest first) gets the best-matching image among the
 * next `slots.length + LOOKAHEAD` images of the queue — the chronological
 * order is kept apart from small swaps.
 */
function fillTemplate(
  template: PageTemplate,
  queue: ProjectImage[],
  pageWidth: number,
  pageHeight: number,
): { content: AnySlotContent[]; score: number; taken: ProjectImage[] } {
  const slots = template.slots
    .filter((s) => s.type === 'image')
    .sort((a, b) => b.width * b.height - a.width * a.height);
  const window = queue.slice(0, slots.length + LOOKAHEAD);
  const content: AnySlotContent[] = [];
  const taken: ProjectImage[] = [];
  let score = 0;

  for (const slot of slots) {
    if (window.length === 0) break;
    // stable preference for earlier images on equal score
    const so = slotOrientation(slot, pageWidth, pageHeight);
    let bestIdx = 0;
    let best = -1;
    window.forEach((img, i) => {
      const s = orientationScore(imageOrientation(img), so);
      if (s > best) {
        best = s;
        bestIdx = i;
      }
    });
    const [img] = window.splice(bestIdx, 1);
    if (!img) break;
    score += best;
    taken.push(img);
    content.push({ slotId: slot.id, type: 'image', imageId: img.id, panX: 0.5, panY: 0.5, zoom: 1 });
  }
  return { content, score, taken };
}

function imageSlotCount(t: PageTemplate): number {
  return t.slots.filter((s) => s.type === 'image').length;
}

function withTitle(template: PageTemplate, content: AnySlotContent[], title?: string): AnySlotContent[] {
  const textSlot = template.slots.find((s) => s.type === 'text');
  if (!title || !textSlot) return content;
  return [...content, { slotId: textSlot.id, type: 'text', text: title }];
}

/**
 * Pages for the images of `queue` (taken from the front, the queue is emptied as far as the
 * templates allow): for each page the template that fits the next images best is chosen,
 * avoiding a repeat of the previous template (`previousTemplateId` for the first page).
 */
export function layoutAutoPages(
  queue: ProjectImage[],
  autoTemplates: readonly PageTemplate[],
  pageWidth: number,
  pageHeight: number,
  previousTemplateId?: string,
): Page[] {
  const templates = autoTemplates.filter((t) => imageSlotCount(t) > 0);
  const pages: Page[] = [];
  let previous = previousTemplateId;
  let rotation = 0;
  while (queue.length > 0 && templates.length > 0) {
    const candidates = templates
      .map((t, i) => {
        const slots = imageSlotCount(t);
        const { score } = fillTemplate(t, queue, pageWidth, pageHeight);
        // normalised fit (0..1), prefer filling all slots, avoid repeating the previous layout
        const fit = score / (2 * slots);
        const fills = Math.min(slots, queue.length) / slots;
        const repeatPenalty = t.id === previous ? 0.5 : 0;
        const rotationBonus = (i - rotation + templates.length) % templates.length === 0 ? 0.15 : 0;
        return { t, value: fit + fills - repeatPenalty + rotationBonus };
      })
      .sort((a, b) => b.value - a.value);
    const chosen = candidates[0]!.t;
    const { content, taken } = fillTemplate(chosen, queue, pageWidth, pageHeight);
    for (const img of taken) queue.splice(queue.indexOf(img), 1);
    pages.push({ id: generateId(), templateId: chosen.id, content });
    previous = chosen.id;
    rotation = (rotation + 1) % templates.length;
  }
  return pages;
}

/**
 * Generate cover and content pages for a book.
 *
 * - images are placed chronologically
 * - the cover gets the image whose orientation fits the cover slot best
 * - 'once' / numeric sequence entries are used in order
 * - 'auto' entries (plus `extraAutoTemplates`) share the remaining images: for
 *   each page the auto template that fits the next images best is chosen,
 *   avoiding repeating the previous template, so books get varied layouts
 */
export function generateBookLayout(input: BookLayoutInput): BookLayoutOutput {
  const { bookTemplate, pageTemplates, pageWidth, pageHeight, title } = input;
  const queue = sortChronologically(input.images);
  const used = new Set<string>();

  // ---- Cover ----
  const coverTemplate = pageTemplates.get(bookTemplate.coverTemplateId);
  let coverContent: AnySlotContent[] = [];
  if (coverTemplate) {
    const slot = coverTemplate.slots
      .filter((s) => s.type === 'image')
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (slot && queue.length > 0) {
      const so = slotOrientation(slot, pageWidth, pageHeight);
      // prefer a matching orientation, then the highest resolution
      const pick = [...input.images].sort(
        (a, b) =>
          orientationScore(imageOrientation(b), so) - orientationScore(imageOrientation(a), so) ||
          b.metadata.width * b.metadata.height - a.metadata.width * a.metadata.height,
      )[0]!;
      coverContent.push({ slotId: slot.id, type: 'image', imageId: pick.id, panX: 0.5, panY: 0.5, zoom: 1 });
      used.add(pick.id); // the cover photo may appear inside the book again
    }
    coverContent = withTitle(coverTemplate, coverContent, title);
  }
  const cover: Page = { id: generateId(), templateId: bookTemplate.coverTemplateId, content: coverContent };

  // ---- Content ----
  const pages: Page[] = [];
  const autoTemplates: PageTemplate[] = [];
  let titleUsed = false;

  const pushPage = (template: PageTemplate) => {
    const { content, taken } = fillTemplate(template, queue, pageWidth, pageHeight);
    for (const img of taken) {
      queue.splice(queue.indexOf(img), 1);
      used.add(img.id);
    }
    let full = content;
    if (!titleUsed && title && template.slots.some((s) => s.type === 'text') && pages.length === 0) {
      full = withTitle(template, content, title);
      titleUsed = true;
    }
    pages.push({ id: generateId(), templateId: template.id, content: full });
  };

  for (const item of bookTemplate.pageSequence) {
    const template = pageTemplates.get(item.templateId);
    if (!template || imageSlotCount(template) === 0 && item.repeat === 'auto') continue;
    if (item.repeat === 'auto') {
      autoTemplates.push(template);
      continue;
    }
    const count = item.repeat === 'once' ? 1 : Math.max(0, item.repeat);
    for (let i = 0; i < count && queue.length > 0; i++) pushPage(template);
  }

  for (const t of input.extraAutoTemplates ?? []) {
    if (imageSlotCount(t) > 0 && !autoTemplates.some((a) => a.id === t.id)) autoTemplates.push(t);
  }

  // Auto templates: choose the best fit for the next images, rotate for variety
  const firstAuto = pages.length;
  const previousTemplateId = pages[pages.length - 1]?.templateId;
  const chapterImages = input.chapters ? queue.splice(0) : [];
  const autoPages = input.chapters
    ? layoutChapterPages(
        groupIntoChapters(chapterImages, input.chapters),
        pageTemplates.get(input.chapterTemplateId ?? CHAPTER_TEMPLATE_ID),
        autoTemplates,
        pageWidth,
        pageHeight,
        previousTemplateId,
      )
    : layoutAutoPages(queue, autoTemplates, pageWidth, pageHeight, previousTemplateId);
  for (const page of autoPages) {
    for (const c of page.content) if (c.type === 'image') used.add(c.imageId);
    pages.push(page);
  }
  // photos the chapters could not place (no auto templates) stay available for the back cover
  if (input.chapters) {
    const onPages = new Set(autoPages.flatMap((p) => p.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : []))));
    queue.push(...chapterImages.filter((img) => !onPages.has(img.id)));
  }
  // the title goes onto the first page if the sequence had no page before the auto part
  const firstAutoPage = pages[firstAuto];
  const firstAutoTemplate = firstAutoPage && pageTemplates.get(firstAutoPage.templateId);
  if (!titleUsed && title && firstAuto === 0 && !input.chapters && firstAutoPage && firstAutoTemplate?.slots.some((s) => s.type === 'text')) {
    firstAutoPage.content = withTitle(firstAutoTemplate, firstAutoPage.content, title);
  }

  // ---- Back cover: the largest image slot gets a photo no page uses (best orientation),
  // otherwise the last photo of the book other than the cover photo; texts stay for the user ----
  const backTemplateId = bookTemplate.backCoverTemplateId;
  const backTemplate = backTemplateId ? pageTemplates.get(backTemplateId) : undefined;
  let backCover: Page | undefined;
  if (backTemplateId && backTemplate) {
    const content: AnySlotContent[] = [];
    const slot = backTemplate.slots
      .filter((s) => s.type === 'image')
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (slot && input.images.length > 0) {
      const so = slotOrientation(slot, pageWidth, pageHeight);
      const coverImageId = coverContent.find((c) => c.type === 'image')?.imageId;
      const unused = queue.length > 0
        ? [...queue].sort((a, b) => orientationScore(imageOrientation(b), so) - orientationScore(imageOrientation(a), so))[0]
        : undefined;
      const chronological = sortChronologically(input.images);
      const pick =
        unused ?? [...chronological].reverse().find((img) => img.id !== coverImageId) ?? chronological[chronological.length - 1]!;
      content.push({ slotId: slot.id, type: 'image', imageId: pick.id, panX: 0.5, panY: 0.5, zoom: 1 });
      used.add(pick.id);
    }
    backCover = { id: generateId(), templateId: backTemplateId, content };
  }

  return { cover, ...(backCover && { backCover }), pages, usedImageIds: [...used] };
}
