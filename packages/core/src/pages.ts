// ============================================
// Page addressing — cover, back cover and content pages
// ============================================

import type { BookProject, BookSide, Page, PageTemplate } from './index.js';

/** Page colour as stored (`#rgb` or `#rrggbb`) */
export const PAGE_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isPageColor(value: unknown): value is string {
  return typeof value === 'string' && PAGE_COLOR.test(value);
}

/** Effective page colour: the page's own colour, else the master's, else the template's, else white */
export function pageBackground(
  page: Pick<Page, 'background'> | undefined,
  template: Pick<PageTemplate, 'background'> | undefined,
  master?: { background?: string },
): string {
  if (isPageColor(page?.background)) return page.background;
  if (isPageColor(master?.background)) return master.background;
  return template?.background ?? '#ffffff';
}

/** Page index used by mutations for the front cover */
export const COVER_PAGE_INDEX = -1;
/** Page index used by mutations for the back cover */
export const BACK_COVER_PAGE_INDEX = -2;

/** Category of the layouts for a cover designed as one surface (back | spine | front) */
export const COVER_SPREAD_CATEGORY = 'cover-spread';

/** Layout the cover gets when it becomes one surface */
export const DEFAULT_COVER_SPREAD_TEMPLATE = 'cover-panorama-title';

/** Layouts for the cover as one surface — only offered there, never for pages */
export function isCoverSpreadTemplate(template: Pick<PageTemplate, 'category'> | undefined): boolean {
  return template?.category === COVER_SPREAD_CATEGORY;
}

/** Layouts to offer for a page: cover surface layouts only for the cover in that mode */
export function layoutsFor<T extends Pick<PageTemplate, 'category'>>(templates: T[], project: Pick<BookProject, 'coverSpread'>, pageIndex: number): T[] {
  const surface = pageIndex === COVER_PAGE_INDEX && project.coverSpread === true;
  return templates.filter((t) => isCoverSpreadTemplate(t) === surface);
}

/** Template used when the back cover is created */
export const DEFAULT_BACK_COVER_TEMPLATE = 'back-cover';

/**
 * Editor selection values: 0 = front cover, -1 = back cover, 1..n = content pages.
 * Page indices (for store mutations): -1 = front cover, -2 = back cover, 0..n-1 = content.
 */
export function selectionToPageIndex(selection: number): number {
  if (selection === 0) return COVER_PAGE_INDEX;
  if (selection < 0) return BACK_COVER_PAGE_INDEX;
  return selection - 1;
}

export function getPageAt(project: BookProject, pageIndex: number): Page | undefined {
  if (pageIndex === COVER_PAGE_INDEX) return project.cover;
  if (pageIndex === BACK_COVER_PAGE_INDEX) return project.backCover;
  return project.pages[pageIndex];
}

/** Return a copy of the project with the page at `pageIndex` replaced */
export function setPageAt(project: BookProject, pageIndex: number, page: Page): BookProject {
  if (pageIndex === COVER_PAGE_INDEX) return { ...project, cover: page };
  if (pageIndex === BACK_COVER_PAGE_INDEX) return { ...project, backCover: page };
  if (pageIndex < 0 || pageIndex >= project.pages.length) return project;
  const pages = [...project.pages];
  pages[pageIndex] = page;
  return { ...project, pages };
}

/** Order in which the editor lists / navigates pages: cover, back cover, content */
export function selectionOrder(project: BookProject): number[] {
  // a cover designed as one surface has no separate back cover
  return [0, ...(project.coverSpread ? [] : [-1]), ...project.pages.map((_, i) => i + 1)];
}

/** `coverSpread`: the cover is designed as one surface (back, spine, front) → „Umschlag" */
export function selectionLabel(selection: number, contentPageCount: number, short = false, coverSpread = false): string {
  if (selection === 0) return coverSpread ? 'Umschlag' : 'Cover';
  if (selection < 0) return 'Rückseite';
  return short ? `Seite ${selection}/${contentPageCount}` : `Seite ${selection} von ${contentPageCount}`;
}

/** All pages that can hold images (for "used" bookkeeping) */
export function allPages(project: Pick<BookProject, 'cover' | 'backCover' | 'pages' | 'coverSpread'>): Page[] {
  // the back cover is not part of a cover designed as one surface
  return [project.cover, ...(project.backCover && !project.coverSpread ? [project.backCover] : []), ...project.pages];
}

// ============================================
// Spreads (two facing pages)
// ============================================

export interface Spread {
  /** 'cover' = back cover | spine | front cover; 'pages' = facing content pages */
  kind: 'cover' | 'pages';
  /** Selection value of the left / right page, null if that side is empty */
  left: number | null;
  right: number | null;
}

/** Side of content page 1 (from `pageSides`; default: right) */
export function firstPageSide(project: Pick<BookProject, 'pageSides'>): BookSide {
  const { page, side } = project.pageSides ?? {};
  if (!Number.isInteger(page) || (side !== 'left' && side !== 'right')) return 'right';
  return contentPageSide(1 + Math.abs(page! - 1), side);
}

/** Side of a content page (1-based) when page 1 lies on `first` */
function contentPageSide(pageNumber: number, first: BookSide): BookSide {
  return (pageNumber % 2 === 1) === (first !== 'left') ? 'right' : 'left';
}

/**
 * The spread a selection belongs to, as the bound book shows it.
 *
 * Page 1 usually is a right-hand page (`first`) facing the inside of the cover, then
 * 2|3, 4|5, … — an even last page stands alone on the left. With page 1 on the left: 1|2, 3|4, …
 * Cover and back cover form the outside of the cover: back (left) | front (right).
 */
export function spreadFor(selection: number, contentPageCount: number, first: BookSide = 'right'): Spread {
  if (selection <= 0) return { kind: 'cover', left: -1, right: 0 };
  const n = contentPageCount;
  const s = Math.min(Math.max(1, selection), Math.max(1, n));
  if (contentPageSide(s, first) === 'right') {
    return { kind: 'pages', left: s > 1 ? s - 1 : null, right: s <= n ? s : null };
  }
  return { kind: 'pages', left: s <= n ? s : null, right: s + 1 <= n ? s + 1 : null };
}

/** All spreads of the book in reading order (cover first) */
export function allSpreads(contentPageCount: number, first: BookSide = 'right'): Spread[] {
  const spreads: Spread[] = [spreadFor(0, contentPageCount)];
  for (let s = 1; s <= contentPageCount; ) {
    const spread = spreadFor(s, contentPageCount, first);
    spreads.push(spread);
    s = (spread.right ?? spread.left ?? s) + 1;
  }
  return spreads;
}

/** Side of a content page in the bound book */
export function pageSide(selection: number, first: BookSide = 'right'): BookSide {
  if (selection === 0) return 'right';
  if (selection < 0) return 'left';
  return contentPageSide(selection, first);
}

/** Bound side of a content page: a right-hand page is bound on the left */
export function gutterSide(pageNumber: number, first: BookSide = 'right'): BookSide {
  return contentPageSide(pageNumber, first) === 'right' ? 'left' : 'right';
}

/** Edges of a single content page that have bleed: all, or all but the binding (`bindingBleed`) */
export function contentBleedEdges(
  project: Pick<BookProject, 'pageSides' | 'bindingBleed'>,
  pageNumber: number,
): { left: boolean; top: boolean; right: boolean; bottom: boolean } {
  const inner = project.bindingBleed === false ? gutterSide(pageNumber, firstPageSide(project)) : null;
  return { left: inner !== 'left', top: true, right: inner !== 'right', bottom: true };
}
