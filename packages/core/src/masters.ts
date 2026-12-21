// ============================================
// Master pages — background, page number and book title shared by many content pages
// ============================================
//
// A master applies to a range of content pages (`from` … `to`) or only to pages that choose it
// (`Page.masterId`). New pages inside a range get it by themselves. Page numbers and titles are
// placed for the side of the page in the bound book: „außen“ is left on left-hand pages and right
// on right-hand pages. The cover never has a master.

import type { BookProject, Page, PageTemplate, TextStyle } from './index.js';
import { MM_PER_PT, SAFE_MARGIN_MM, type MmRect } from './print.js';
import { firstPageSide, isPageColor, pageSide } from './pages.js';

export type MasterTextPosition = 'top' | 'bottom';
export type MasterTextAlign = 'outer' | 'center' | 'inner';

export interface MasterText {
  position: MasterTextPosition;
  align: MasterTextAlign;
  /** pt */
  fontSize?: number;
  fontFamily?: string;
  color?: string;
}

export interface MasterPage {
  id: string;
  name: string;
  /** First content page (1-based) the master applies to; absent: only pages that choose it */
  from?: number;
  /** Last content page; absent: up to the end of the book */
  to?: number;
  /** Page colour (a page's own colour wins) */
  background?: string;
  /** Project image over the whole page, into the bleed */
  backgroundImageId?: string;
  /** Lighten the background image: share of the page colour in percent (0–95) */
  backgroundFade?: number;
  pageNumber?: MasterText;
  /** `text` absent: name of the project */
  bookTitle?: MasterText & { text?: string };
}

export const MAX_MASTERS = 50;
export const MASTER_FONT_SIZE_PT = 9;
export const MAX_MASTER_FADE = 95;
const MASTER_LINE_HEIGHT = 1.2;
const ID = /^[\w-]{1,64}$/;

type Masters = Pick<BookProject, 'masters' | 'pages'>;

/** Master of a content page (1-based): the one the page chose, else the last one whose range contains it */
export function masterFor(project: Masters, pageNumber: number): MasterPage | undefined {
  const masters = project.masters;
  const page = project.pages[pageNumber - 1];
  if (!masters?.length || !page || page.masterId === null) return undefined;
  const chosen = page.masterId && masters.find((m) => m.id === page.masterId);
  return chosen || masterByRange(masters, pageNumber);
}

/** Master a page gets without its own choice */
export function masterByRange(masters: readonly MasterPage[] | undefined, pageNumber: number): MasterPage | undefined {
  return [...(masters ?? [])]
    .reverse()
    .find((m) => m.from !== undefined && pageNumber >= m.from && (m.to === undefined || pageNumber <= m.to));
}

/** Image ids of the master backgrounds */
export function masterImageIds(project: Pick<BookProject, 'masters'>): string[] {
  return (project.masters ?? []).flatMap((m) => (m.backgroundImageId ? [m.backgroundImageId] : []));
}

/** Share of the background image that stays visible (0.05–1) */
export function masterImageOpacity(master: MasterPage): number {
  const fade = Number(master.backgroundFade);
  return 1 - (Number.isFinite(fade) ? Math.min(MAX_MASTER_FADE, Math.max(0, fade)) : 0) / 100;
}

export interface MasterTextBox {
  kind: 'pageNumber' | 'bookTitle' | 'both';
  text: string;
  /** Box in percent of the page, like a slot */
  x: number;
  y: number;
  width: number;
  height: number;
  style: TextStyle;
}

export interface MasterTextInput {
  project: Pick<BookProject, 'name' | 'pageSides'>;
  master: MasterPage;
  /** Content page (1-based) */
  pageNumber: number;
  /** The page and its layout: where a photo covers a text, the text is left out */
  page?: Page;
  template?: PageTemplate;
  widthMm: number;
  heightMm: number;
  margins?: { edge: number; gutter: number };
}

/** Page number and book title of a page, without those a photo covers */
export function masterTexts(input: MasterTextInput): MasterTextBox[] {
  const { project, master, pageNumber, widthMm, heightMm } = input;
  const margins = input.margins ?? { edge: SAFE_MARGIN_MM, gutter: SAFE_MARGIN_MM };
  const side = pageSide(pageNumber, firstPageSide(project));
  const title = master.bookTitle && (master.bookTitle.text?.trim() || project.name).replace(/\s+/g, ' ').trim();

  const wanted: { kind: MasterTextBox['kind']; text: string; spec: MasterText }[] = [];
  if (master.pageNumber) wanted.push({ kind: 'pageNumber', text: String(pageNumber), spec: master.pageNumber });
  if (master.bookTitle && title) {
    const number = wanted[0];
    if (number && number.spec.position === master.bookTitle.position && number.spec.align === master.bookTitle.align) {
      // the same place: one line, the number at the edge
      const numberFirst = alignOn(number.spec.align, side) === 'left';
      wanted[0] = { ...number, kind: 'both', text: numberFirst ? `${number.text}  ·  ${title}` : `${title}  ·  ${number.text}` };
    } else wanted.push({ kind: 'bookTitle', text: title, spec: master.bookTitle });
  }

  return wanted.flatMap(({ kind, text, spec }) => {
    const size = Number(spec.fontSize);
    const fontSize = size >= 5 && size <= 72 ? size : MASTER_FONT_SIZE_PT;
    const align = alignOn(spec.align, side);
    const inner = Math.max(margins.gutter, margins.edge);
    let left = side === 'right' ? inner : margins.edge;
    let right = side === 'right' ? margins.edge : inner;
    // centred on the page, not between the unequal margins
    if (align === 'center') left = right = Math.max(left, right);
    const width = Math.max(1, widthMm - left - right);
    const height = fontSize * MM_PER_PT * MASTER_LINE_HEIGHT;
    const y = spec.position === 'top' ? margins.edge : heightMm - margins.edge - height;

    // roughly the printed line (average character ≈ half the font size)
    const ink = Math.min(width, text.length * fontSize * MM_PER_PT * 0.55);
    const inkX = align === 'left' ? left : align === 'right' ? left + width - ink : left + (width - ink) / 2;
    if (coveredByPhoto(input, { x: inkX, y, width: ink, height })) return [];

    return [
      {
        kind,
        text,
        x: (left / widthMm) * 100,
        y: (y / heightMm) * 100,
        width: (width / widthMm) * 100,
        height: (height / heightMm) * 100,
        style: {
          fontSize,
          ...(spec.fontFamily && { fontFamily: spec.fontFamily }),
          color: isPageColor(spec.color) ? spec.color : '#000000',
          align,
          verticalAlign: 'middle' as const,
          lineHeight: MASTER_LINE_HEIGHT,
        },
      },
    ];
  });
}

function alignOn(align: MasterTextAlign, side: 'left' | 'right'): 'left' | 'center' | 'right' {
  if (align === 'center') return 'center';
  return (align === 'inner') === (side === 'right') ? 'left' : 'right';
}

function coveredByPhoto({ page, template, widthMm, heightMm }: MasterTextInput, box: MmRect): boolean {
  if (!page || !template) return false;
  const filled = new Set(page.content.flatMap((c) => (c.type === 'image' && c.imageId ? [c.slotId] : [])));
  const eps = 0.1;
  return template.slots.some((s) => {
    if (s.type !== 'image' || !filled.has(s.id)) return false;
    const x = (s.x / 100) * widthMm;
    const y = (s.y / 100) * heightMm;
    return (
      x < box.x + box.width - eps &&
      x + (s.width / 100) * widthMm > box.x + eps &&
      y < box.y + box.height - eps &&
      y + (s.height / 100) * heightMm > box.y + eps
    );
  });
}

// ============================================
// Validation (documents from other devices)
// ============================================

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const optional = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const pageNo = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;

function isMasterText(v: unknown): boolean {
  return (
    isObject(v) &&
    ['top', 'bottom'].includes(v.position as string) &&
    ['outer', 'center', 'inner'].includes(v.align as string) &&
    optional(v.fontSize, (s) => typeof s === 'number' && s >= 5 && s <= 72) &&
    optional(v.fontFamily, (f) => typeof f === 'string' && f.length <= 100) &&
    optional(v.color, isPageColor) &&
    optional(v.text, (t) => typeof t === 'string' && t.length <= 300)
  );
}

export function isMasterPage(v: unknown): v is MasterPage {
  return (
    isObject(v) &&
    typeof v.id === 'string' &&
    ID.test(v.id) &&
    typeof v.name === 'string' &&
    v.name.length <= 100 &&
    optional(v.from, pageNo) &&
    optional(v.to, pageNo) &&
    optional(v.background, isPageColor) &&
    optional(v.backgroundImageId, (i) => typeof i === 'string' && ID.test(i)) &&
    optional(v.backgroundFade, (f) => typeof f === 'number' && f >= 0 && f <= MAX_MASTER_FADE) &&
    optional(v.pageNumber, isMasterText) &&
    optional(v.bookTitle, isMasterText)
  );
}
