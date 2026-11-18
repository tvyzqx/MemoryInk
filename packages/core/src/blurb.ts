import type { BookProject } from './index.js';
import { allPages } from './pages.js';

/** Name of a new project — not a real title, so text suggestions leave it out */
export const DEFAULT_PROJECT_NAME = 'Mein Fotobuch';

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/** Up to this many days a range is given with days, beyond that with months */
const DAY_RANGE_LIMIT = 62;
/** Up to this many days a range over a year boundary is given with months, beyond that with years */
const MONTH_RANGE_LIMIT = 400;

export interface DateRange {
  start: Date;
  end: Date;
}

/** Earliest and latest valid date (years 1900 to next year); null without any */
export function dateRangeOf(dates: Iterable<Date | string | number | null | undefined>): DateRange | null {
  const maxYear = new Date().getFullYear() + 1;
  let start: Date | null = null;
  let end: Date | null = null;
  for (const value of dates) {
    if (value === null || value === undefined) continue;
    const date = value instanceof Date ? value : new Date(value);
    const time = date.getTime();
    if (isNaN(time) || date.getFullYear() < 1900 || date.getFullYear() > maxYear) continue;
    if (!start || time < start.getTime()) start = date;
    if (!end || time > end.getTime()) end = date;
  }
  return start && end ? { start, end } : null;
}

const dayKey = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysBetween = (a: Date, b: Date) => Math.round((dayKey(b) - dayKey(a)) / 86_400_000);
const day = (d: Date) => `${d.getDate()}.`;
const month = (d: Date) => MONTHS[d.getMonth()];

type RangeKind = 'day' | 'month-days' | 'days' | 'month' | 'months' | 'years';

function rangeKind({ start, end }: DateRange): RangeKind {
  const sameYear = start.getFullYear() === end.getFullYear();
  const sameMonth = sameYear && start.getMonth() === end.getMonth();
  const days = daysBetween(start, end);
  if (days === 0) return 'day';
  if (sameMonth) return days <= DAY_RANGE_LIMIT ? 'month-days' : 'month';
  if (days <= DAY_RANGE_LIMIT) return 'days';
  return sameYear || days <= MONTH_RANGE_LIMIT ? 'months' : 'years';
}

/**
 * Compact German date range for a title line:
 * „3. Juli 2026“, „3.–17. Juli 2026“, „28. Juni – 17. Juli 2026“,
 * „März – Oktober 2026“, „Dezember 2025 – Mai 2026“, „2019–2026“.
 */
export function formatDateRange(range: DateRange): string {
  const { start, end } = range;
  const sy = start.getFullYear();
  const ey = end.getFullYear();
  switch (rangeKind(range)) {
    case 'day':
      return `${day(start)} ${month(start)} ${sy}`;
    case 'month-days':
      return `${day(start)}–${day(end)} ${month(end)} ${ey}`;
    case 'days':
      return sy === ey
        ? `${day(start)} ${month(start)} – ${day(end)} ${month(end)} ${ey}`
        : `${day(start)} ${month(start)} ${sy} – ${day(end)} ${month(end)} ${ey}`;
    case 'month':
      return `${month(start)} ${sy}`;
    case 'months':
      return sy === ey ? `${month(start)} – ${month(end)} ${ey}` : `${month(start)} ${sy} – ${month(end)} ${ey}`;
    case 'years':
      return `${sy}–${ey}`;
  }
}

/**
 * The same range as part of a sentence: „am 3. Juli 2026“, „vom 3. bis 17. Juli 2026“,
 * „von März bis Oktober 2026“, „im Juli 2026“, „von 2019 bis 2026“.
 */
export function formatDateRangePhrase(range: DateRange): string {
  const { start, end } = range;
  const sy = start.getFullYear();
  const ey = end.getFullYear();
  switch (rangeKind(range)) {
    case 'day':
      return `am ${day(start)} ${month(start)} ${sy}`;
    case 'month-days':
      return `vom ${day(start)} bis ${day(end)} ${month(end)} ${ey}`;
    case 'days':
      return sy === ey
        ? `vom ${day(start)} ${month(start)} bis ${day(end)} ${month(end)} ${ey}`
        : `vom ${day(start)} ${month(start)} ${sy} bis ${day(end)} ${month(end)} ${ey}`;
    case 'month':
      return `im ${month(start)} ${sy}`;
    case 'months':
      return sy === ey ? `von ${month(start)} bis ${month(end)} ${ey}` : `von ${month(start)} ${sy} bis ${month(end)} ${ey}`;
    case 'years':
      return `von ${sy} bis ${ey}`;
  }
}

export interface TextSuggestion {
  /** Short name of the variant (menu label) */
  label: string;
  /** Suggested text; line breaks with `\n` */
  text: string;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;

/**
 * Back cover text suggestions from the project name, the period of the photos in the book
 * (EXIF date; without placed photos all project photos) and the size of the book.
 * Distinct, non-empty texts only; empty list when there is nothing to say.
 */
export function suggestBackCoverTexts(
  project: Pick<BookProject, 'name' | 'images' | 'cover' | 'backCover' | 'pages'>,
): TextSuggestion[] {
  const name = project.name.trim() === DEFAULT_PROJECT_NAME ? '' : project.name.trim();

  const placed = new Set<string>();
  for (const page of allPages(project)) {
    for (const c of page.content) if (c.type === 'image' && c.imageId) placed.add(c.imageId);
  }
  const inBook = project.images.filter((img) => placed.has(img.id));
  const source = inBook.length > 0 ? inBook : project.images;
  const range = dateRangeOf(source.map((img) => img.metadata.exif?.dateTaken));
  const period = range ? formatDateRange(range) : '';
  const phrase = range ? formatDateRangePhrase(range) : '';

  const pages = project.pages.length;
  const size =
    inBook.length > 0 && pages > 0
      ? `${count(inBook.length, 'Foto', 'Fotos')} auf ${count(pages, 'Seite', 'Seiten')}`
      : inBook.length > 0
        ? count(inBook.length, 'Foto', 'Fotos')
        : '';

  const lines = (...parts: string[]) => parts.filter(Boolean).join('\n');
  const candidates: TextSuggestion[] = [
    { label: 'Titel und Zeitraum', text: lines(name, period) },
    { label: 'Mit Umfang', text: lines(name, period, size && `\n${size}`).replace(/^\n+/, '') },
    {
      label: 'Erzählend',
      text: name
        ? `Erinnerungen an „${name}“${phrase ? ` – festgehalten ${phrase}` : ''}.`
        : phrase
          ? `Erinnerungen, festgehalten ${phrase}.`
          : '',
    },
    { label: 'Nur Zeitraum', text: period },
  ];

  const seen = new Set<string>();
  return candidates.filter((c) => {
    if (!c.text || seen.has(c.text)) return false;
    seen.add(c.text);
    return true;
  });
}
