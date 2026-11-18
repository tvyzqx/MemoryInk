// ============================================
// Page addressing — cover, back cover and content pages
// ============================================

import type { BookProject, Page } from './index.js';

/** Page index used by mutations for the front cover */
export const COVER_PAGE_INDEX = -1;
/** Page index used by mutations for the back cover */
export const BACK_COVER_PAGE_INDEX = -2;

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
  return [0, -1, ...project.pages.map((_, i) => i + 1)];
}

export function selectionLabel(selection: number, contentPageCount: number): string {
  if (selection === 0) return 'Cover';
  if (selection < 0) return 'Rückseite';
  return `Seite ${selection} von ${contentPageCount}`;
}

/** All pages that can hold images (for "used" bookkeeping) */
export function allPages(project: BookProject): Page[] {
  return [project.cover, ...(project.backCover ? [project.backCover] : []), ...project.pages];
}
