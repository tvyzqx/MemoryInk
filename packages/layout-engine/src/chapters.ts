import { generateId, type AnySlotContent, type Page, type PageTemplate, type ProjectImage } from '@memoryink/core';
import { imageOrientation, layoutAutoPages, orientationScore, slotOrientation, sortChronologically } from './book-layout.js';

// ============================================
// Chapters: photos grouped by day or by place, each chapter starts with an opening page
// (photo + title) and its photos never share a page with another chapter.
// ============================================

export type ChapterMode = 'day' | 'place';

export interface ChapterGroup {
  id: string;
  title: string;
  /** Chronological */
  images: ProjectImage[];
}

/** A new place chapter starts when a photo is farther than this from the chapter's centre */
export const PLACE_DISTANCE_KM = 25;

/** Template of the chapter opening pages (large photo, title below) */
export const CHAPTER_TEMPLATE_ID = 'image-with-caption';

export const UNDATED_CHAPTER_TITLE = 'Weitere Fotos';

function dateOf(img: ProjectImage): Date | undefined {
  const d = img.metadata.exif?.dateTaken;
  const date = d ? new Date(d) : undefined;
  return date && Number.isFinite(date.getTime()) ? date : undefined;
}

/** Local calendar day (the photo's EXIF time is local time of the camera) */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Distance in km between two coordinates (haversine) */
export function distanceKm(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const monthYear = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });
const dayMonth = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
const fullDate = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
const weekdayDate = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** „Samstag, 12. Juli 2025“ */
export function dayTitle(d: Date): string {
  return weekdayDate.format(d);
}

/** „12. Juli 2025“, „12.–14. Juli 2025“, „30. Juni – 2. Juli 2025“, „30. Dezember 2024 – 2. Januar 2025“ */
export function dateRangeTitle(from: Date, to: Date): string {
  if (dayKey(from) === dayKey(to)) return fullDate.format(from);
  if (from.getFullYear() !== to.getFullYear()) return `${fullDate.format(from)} – ${fullDate.format(to)}`;
  if (from.getMonth() !== to.getMonth()) return `${dayMonth.format(from)} – ${fullDate.format(to)}`;
  return `${from.getDate()}.–${to.getDate()}. ${monthYear.format(to)}`;
}

/**
 * Group photos into chapters, chronologically.
 * - `day`: one chapter per calendar day, titled with the date („Samstag, 12. Juli 2025“)
 * - `place`: a new chapter whenever a photo with GPS is more than `distanceKm` from the centre
 *   of the current chapter's GPS photos (photos without GPS stay in the current chapter);
 *   titled with the chapter's date range
 * Undated photos form a last chapter „Weitere Fotos“.
 */
export function groupIntoChapters(
  images: readonly ProjectImage[],
  mode: ChapterMode,
  options: { distanceKm?: number } = {},
): ChapterGroup[] {
  const sorted = sortChronologically([...images]);
  const dated = sorted.filter((img) => dateOf(img));
  const undated = sorted.filter((img) => !dateOf(img));
  const runs: ProjectImage[][] = [];

  if (mode === 'day') {
    let key: string | undefined;
    for (const img of dated) {
      const k = dayKey(dateOf(img)!);
      if (k !== key || runs.length === 0) runs.push([]);
      key = k;
      runs[runs.length - 1]!.push(img);
    }
  } else {
    const limit = options.distanceKm ?? PLACE_DISTANCE_KM;
    let sumLat = 0;
    let sumLon = 0;
    let n = 0;
    for (const img of dated) {
      const gps = img.metadata.exif?.gps;
      const valid = gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude);
      if (runs.length === 0 || (valid && n > 0 && distanceKm({ latitude: sumLat / n, longitude: sumLon / n }, gps) > limit)) {
        runs.push([]);
        sumLat = sumLon = n = 0;
      }
      runs[runs.length - 1]!.push(img);
      if (valid) {
        sumLat += gps.latitude;
        sumLon += gps.longitude;
        n++;
      }
    }
  }

  const chapters: ChapterGroup[] = runs.map((run) => {
    const first = dateOf(run[0]!)!;
    const last = dateOf(run[run.length - 1]!)!;
    return { id: generateId(), title: mode === 'day' ? dayTitle(first) : dateRangeTitle(first, last), images: run };
  });
  if (undated.length > 0) chapters.push({ id: generateId(), title: UNDATED_CHAPTER_TITLE, images: undated });
  return chapters;
}

/**
 * Pages for chapters: each chapter starts with an opening page from `openingTemplate` (its
 * largest image slot gets the chapter's photo that fits it best — the earliest on a tie — and its
 * first text slot the chapter title), the remaining photos follow on pages from `autoTemplates`.
 * All pages carry the chapter's id. Without an opening template chapters only start on a new page.
 */
export function layoutChapterPages(
  chapters: readonly ChapterGroup[],
  openingTemplate: PageTemplate | undefined,
  autoTemplates: readonly PageTemplate[],
  pageWidth: number,
  pageHeight: number,
  previousTemplateId?: string,
): Page[] {
  const pages: Page[] = [];
  let previous = previousTemplateId;
  for (const chapter of chapters) {
    const queue = sortChronologically(chapter.images);
    const chapterPages: Page[] = [];
    if (openingTemplate) {
      const content: AnySlotContent[] = [];
      const slot = openingTemplate.slots
        .filter((s) => s.type === 'image')
        .sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (slot && queue.length > 0) {
        const so = slotOrientation(slot, pageWidth, pageHeight);
        let best = 0;
        queue.forEach((img, i) => {
          if (orientationScore(imageOrientation(img), so) > orientationScore(imageOrientation(queue[best]!), so)) best = i;
        });
        const [img] = queue.splice(best, 1);
        content.push({ slotId: slot.id, type: 'image', imageId: img!.id, panX: 0.5, panY: 0.5, zoom: 1 });
      }
      const textSlot = openingTemplate.slots.find((s) => s.type === 'text');
      if (textSlot) content.push({ slotId: textSlot.id, type: 'text', text: chapter.title });
      chapterPages.push({ id: generateId(), templateId: openingTemplate.id, content });
      previous = openingTemplate.id;
    }
    const rest = layoutAutoPages(queue, autoTemplates, pageWidth, pageHeight, previous);
    chapterPages.push(...rest);
    previous = chapterPages[chapterPages.length - 1]?.templateId ?? previous;
    pages.push(...chapterPages.map((p) => ({ ...p, chapterId: chapter.id })));
  }
  return pages;
}
