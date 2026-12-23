import { create } from 'zustand';
import { readExif } from '../utils/exif';
import { subscribeWithSelector } from 'zustand/middleware';
import type {
  BookProject,
  BookTemplate,
  PageTemplate,
  ProjectImage,
  Page,
  ExportSettings,
  SortConfig,
  GroupConfig,
  TextStyle,
  ImageSlotContent,
} from '@memoryink/core';

export type ImageEdits = Partial<Pick<ImageSlotContent, 'rotation' | 'flipX' | 'filter' | 'fit'>>;
import {
  generateId,
  NEW_PROJECT_EXPORT_SETTINGS,
  DEFAULT_BACK_COVER_TEMPLATE,
  getPageAt,
  IMAGE_FILTERS,
  IMAGE_FITS,
  IMAGE_ROTATIONS,
  isPageColor,
  setPageAt,
  availableBookTemplates,
  availablePageTemplates,
  sanitizeBookTemplate,
  sanitizePageTemplate,
  resolveLibraryConflict,
  type TemplateLibrary,
  putProjectTemplate,
  syncProjectTemplates,
  updateImageState,
  clearPending,
  imageSlotForDrop,
  placedImageIds,
  selectionOrder,
  selectionToPageIndex,
  resetFraming,
  BACK_COVER_PAGE_INDEX,
  COVER_PAGE_INDEX,
  DEFAULT_COVER_SPREAD_TEMPLATE,
  MAX_MASTERS,
  type MasterPage,
  type PageSides,
  type Position,
  isCoverSpreadTemplate,
} from '@memoryink/core';
import {
  saveProject as saveProjectLocal,
  loadProject as loadProjectLocal,
  listProjects as listLocalProjects,
  deleteProjectLocal,
  saveImageBlob,
  deleteImageBlob,
  getProjectImageBlobs,
  type StoredImage,
} from './local-db.js';
import { sha256Hex } from '../utils/hash.js';
import { framingContent } from '../utils/zoom-pan.js';
import {
  CHAPTER_TEMPLATE_ID,
  fillPageSlots,
  groupIntoChapters,
  insertPagesFor,
  layoutChapterPages,
  orderByTime,
  pageReferenceTime,
  reflowPages,
  relayoutPage,
  type ChapterMode,
} from '@memoryink/layout-engine';

// ============================================
// History (Undo/Redo)
// ============================================

const HISTORY_LIMIT = 50;

interface HistoryState {
  past: BookProject[];
  future: BookProject[];
}

const history: HistoryState = {
  past: [],
  future: [],
};

/** Push current project to history before a mutation */
function pushHistory(project: BookProject | null) {
  if (!project) return;
  history.past.push(structuredClone(project));
  if (history.past.length > HISTORY_LIMIT) {
    history.past.shift();
  }
  history.future = [];
  // another edit in between ends a continuous one
  lastCoalescedEdit = null;
}

/** Last continuous edit (colour picker, number field): events in a row form one undo step */
let lastCoalescedEdit: { key: string; at: number } | null = null;

/** Push history unless the same continuous edit happened less than a second ago */
function pushHistoryCoalesced(project: BookProject, key: string) {
  const now = Date.now();
  if (!lastCoalescedEdit || lastCoalescedEdit.key !== key || now - lastCoalescedEdit.at > 1000) pushHistory(project);
  lastCoalescedEdit = { key, at: now };
}

/** A history snapshot with the current export settings and ignored issues (no undo steps) */
function keepUnversioned(snapshot: BookProject, current: BookProject): BookProject {
  const { ignoredIssues: _old, ...rest } = snapshot;
  return {
    ...rest,
    exportSettings: current.exportSettings,
    ...(current.ignoredIssues && { ignoredIssues: current.ignoredIssues }),
  };
}

function hasImage(page: Page | undefined, slotId: string): boolean {
  return !!page?.content.some((c) => c.slotId === slotId && c.type === 'image' && c.imageId);
}

/** The next image slot without a photo after `slotId` (from the end back to the first one) */
function nextEmptySlot(state: Pick<AppState, 'project' | 'pageTemplates'>, pageIndex: number, slotId: string): string | null {
  const page = state.project ? getPageAt(state.project, pageIndex) : undefined;
  const slots = state.pageTemplates.find((t) => t.id === page?.templateId)?.slots.filter((s) => s.type === 'image') ?? [];
  const at = slots.findIndex((s) => s.id === slotId);
  return [...slots.slice(at + 1), ...slots.slice(0, at + 1)].find((s) => !hasImage(page, s.id))?.id ?? null;
}

/** Forget the undo history (another project is opened or the project is closed) */
function clearHistory() {
  history.past = [];
  history.future = [];
  lastCoalescedEdit = null;
}

/**
 * Selection after undo/redo: the page that changed, so the step is visible. The current page
 * stays selected if it changed itself, or if nothing about the pages changed.
 */
function selectionAfterHistory(from: BookProject, to: BookProject, selection: number): number {
  const at = (project: BookProject, sel: number) => getPageAt(project, selectionToPageIndex(sel));
  const differs = (sel: number) => JSON.stringify(at(from, sel)) !== JSON.stringify(at(to, sel));
  const last = Math.max(from.pages.length, to.pages.length);
  const candidates = [0, ...Array.from({ length: last }, (_, i) => i + 1), -1];
  const target =
    from.pages.length === to.pages.length && differs(selection) ? selection : (candidates.find(differs) ?? selection);
  // the page may be gone in the restored state
  if (target < 0) return to.backCover ? target : 0;
  return Math.min(target, to.pages.length);
}

/** State change of undo and redo */
function historyStep(state: AppState & { project: BookProject }, snapshot: BookProject): Partial<AppState> {
  // export settings and ignored issues are not part of the undo history
  const project = keepUnversioned(snapshot, state.project);
  const selectedPageIndex = selectionAfterHistory(state.project, project, state.selectedPageIndex);
  return {
    project,
    ...(selectedPageIndex !== state.selectedPageIndex && { selectedPageIndex, activeSlotId: null, extraSlotIds: [] }),
  };
}

/** Pages of the last generated layout: unchanged references mean nothing was designed since */
let generatedLayout: Pick<BookProject, 'cover' | 'backCover' | 'pages'> | null = null;

/** The book has pages that were changed since „Layout generieren“ (or in an earlier session) */
export function hasDesignedPages(project: BookProject): boolean {
  if (project.pages.length === 0) return false;
  return !(
    generatedLayout &&
    generatedLayout.pages === project.pages &&
    generatedLayout.cover === project.cover &&
    generatedLayout.backCover === project.backCover
  );
}

// ============================================
// Auto-Save (debounced)
// ============================================

let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Save a pending auto-save right away (before the project is closed) */
async function flushSave(project: BookProject): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  await saveProjectLocal(project).catch((err) => console.warn('Save failed:', err));
}

/** Delete stored image files of a project whose photo is no longer in it */
async function pruneImageBlobs(project: BookProject): Promise<void> {
  const keep = new Set(project.images.map((img) => img.id));
  const blobs = await getProjectImageBlobs(project.id);
  for (const blob of blobs) {
    if (keep.has(blob.id)) continue;
    revokeObjectUrl(blob.id);
    await deleteImageBlob(blob.id);
  }
}

function debouncedSave(project: BookProject) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveProjectLocal(project).catch((err) =>
      console.warn('Auto-save failed:', err),
    );
  }, 500);
}

// ============================================
// Object URL cache for IndexedDB blobs
// ============================================

const objectUrlCache = new Map<string, string>();

export function getObjectUrl(imageId: string): string | undefined {
  return objectUrlCache.get(imageId);
}

export function setObjectUrl(imageId: string, url: string): void {
  objectUrlCache.set(imageId, url);
}

export function revokeObjectUrl(imageId: string): void {
  const url = objectUrlCache.get(imageId);
  if (url) {
    URL.revokeObjectURL(url);
    objectUrlCache.delete(imageId);
  }
}

// ============================================
// Store Types
// ============================================

export type AppStep = 'import' | 'template' | 'edit' | 'export' | 'template-editor' | 'book-template-editor';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
}

/** Result of „Layout generieren“ */
export type GeneratedLayout = Pick<BookProject, 'bookTemplateId' | 'size' | 'bleed' | 'fonts' | 'cover' | 'backCover' | 'pages'> & {
  usedImageIds: string[];
};

export interface AppState {
  // Current step in the workflow
  step: AppStep;
  setStep: (step: AppStep) => void;

  // Templates
  /** Built-in book templates */
  builtInBookTemplates: BookTemplate[];
  /** Book templates to offer: built-in, then the own ones (derived) */
  bookTemplates: BookTemplate[];
  /** Own book templates on this device (book template editor; persisted in localStorage) */
  customBookTemplates: BookTemplate[];
  /** Save (add or replace) an own book template */
  saveCustomBookTemplate: (template: BookTemplate) => void;
  /** Remove an own book template (projects keep their pages; only the id stays in the project) */
  deleteCustomBookTemplate: (templateId: string) => void;
  /** Open book template editor: template to edit (null = new), start from the open project, step to return to */
  bookTemplateEditor: { templateId: string | null; fromProject: boolean; returnStep: AppStep } | null;
  openBookTemplateEditor: (options?: { templateId?: string | null; fromProject?: boolean }) => void;
  /** Return from the book template editor; `selectId` becomes the chosen book template */
  closeBookTemplateEditor: (selectId?: string) => void;
  /** Book template chosen in the book template step (null: the first one) */
  selectedBookTemplateId: string | null;
  setSelectedBookTemplateId: (id: string | null) => void;
  /** Built-in page templates */
  builtInPageTemplates: PageTemplate[];
  /** Templates to offer and render: built-in, the project's own copies, the library (derived) */
  pageTemplates: PageTemplate[];
  loadTemplates: (books: BookTemplate[], pages: PageTemplate[]) => void;
  /** Own page templates on this device (template editor; persisted in localStorage) */
  customTemplates: PageTemplate[];
  /**
   * Save an own template to the library. If the open project has a copy, the copy is updated
   * too (pages using it change; one undo step). With `applyToPageIndex` the page gets the template.
   */
  saveCustomTemplate: (template: PageTemplate, options?: { applyToPageIndex?: number }) => void;
  /** Remove an own template from the library (projects keep their copies) */
  deleteCustomTemplate: (templateId: string) => void;
  /** Resolve a library conflict copy by keeping one version (under the original id) */
  resolveTemplateConflict: (kind: 'page' | 'book', copyId: string, keep: 'original' | 'copy') => void;
  /** Replace both libraries (sync with the account); projects keep their copies */
  setTemplateLibrary: (library: TemplateLibrary) => void;
  /** Open template editor: template to edit (null = new) and the step to return to */
  templateEditor: { templateId: string | null; returnStep: AppStep } | null;
  openTemplateEditor: (templateId?: string | null) => void;
  closeTemplateEditor: () => void;

  // Current project
  project: BookProject | null;
  /**
   * New empty project; switches to the template step unless `stayOnStep` (the photo-service
   * import creates the project first and continues once the downloads are done)
   */
  createProject: (name: string, bookTemplate: BookTemplate, options?: { stayOnStep?: boolean }) => void;

  // Local project management
  savedProjects: ProjectSummary[];
  loadSavedProjects: () => Promise<void>;
  openProject: (id: string) => Promise<void>;
  /**
   * Leave the open project for the start screen (title click): saves it at once, drops image
   * files no longer in it and clears the undo history. It stays under „Zuletzt bearbeitet“.
   */
  closeProject: () => Promise<void>;
  /** Save the open project right now; rejects if that fails (before the app reloads itself) */
  saveOpenProject: () => Promise<void>;
  deleteProject: (id: string) => Promise<void>;

  // Images
  addImages: (images: ProjectImage[]) => void;
  addImagesWithFiles: (files: File[]) => Promise<void>;
  /** Progress of a running file import (null when idle) */
  importProgress: { done: number; total: number } | null;
  /** Why photos of the last file import are missing (null: none) — shown on every step */
  importError: string | null;
  setImportError: (message: string | null) => void;
  /** A new version of the app is stored and runs after a reload (utils/app-update.ts) */
  updateReady: boolean;
  /**
   * Take imported photos out of the project, also from the pages they are placed on (undoable;
   * the files are deleted when the project is closed or opened).
   */
  removeImages: (imageIds: string[]) => void;
  /** Take images out of the tray „Zum Einsetzen“ (all without ids); they stay in the project */
  clearPendingImages: (imageIds?: string[]) => void;

  // Sorting
  sortConfig: SortConfig;
  setSortConfig: (config: SortConfig) => void;
  groupConfig: GroupConfig | null;
  setGroupConfig: (config: GroupConfig | null) => void;

  // Page editing
  selectedPageIndex: number;
  setSelectedPageIndex: (index: number) => void;
  /** pageIndex: -1 = cover, -2 = back cover, 0..n-1 = content page */
  changePageTemplate: (pageIndex: number, templateId: string) => void;
  /** Replace all pages by a newly generated book layout; undoable */
  applyGeneratedLayout: (layout: GeneratedLayout) => void;
  /**
   * Fill free image slots of the page (`page`) or of all pages (`book`) with photos not in the
   * book: the tray „Zum Einsetzen“ first, then the other ones, each closest in time to the page.
   * Returns the number of photos placed.
   */
  fillEmptySlots: (scope: { pageIndex: number } | 'book') => number;
  /** Redistribute the photos from this content page on chronologically over the existing layouts (tray included) */
  reflowFromPage: (pageIndex: number) => void;
  /**
   * New pages for all photos not in the book (at the end, or in a book with chapters at the end
   * of the chapter nearest in time); returns the number of new pages
   */
  appendUnusedImages: () => number;
  /**
   * Arrange the book in chapters by day or by place: the leading pages of the book template's
   * fixed sequence (title page …) stay, all other pages are rebuilt from their photos and the
   * tray, each chapter with an opening page. `null` dissolves the chapters (pages stay).
   * Undoable; returns the number of chapters.
   */
  applyChapters: (mode: ChapterMode | null) => number;
  /** Create the back cover page if it does not exist yet */
  ensureBackCover: () => void;
  /**
   * Cover as one surface (back | spine | front) or as separate front and back cover. The cover
   * gets a surface layout (or the book template's cover layout back); undoable.
   */
  setCoverSpread: (on: boolean) => void;
  /** Remove the designed back cover (it then only gets the cover colour); undoable */
  removeBackCover: () => void;
  addPage: (position: number, templateId: string) => void;
  removePage: (index: number) => void;
  movePage: (fromIndex: number, toIndex: number) => void;
  /** Copy a content page (new id, same content) and insert it right after the original */
  duplicatePage: (index: number) => void;
  /** Bleed of the book in mm (0–10; the print service decides) */
  setProjectBleed: (bleedMm: number) => void;
  // Master pages
  /** Create a master (all pages if it is the first, page number at the bottom); returns its id */
  addMaster: () => string | null;
  /** Change a master; fields set to `undefined` are removed. Undoable (typing = one step) */
  updateMaster: (id: string, changes: Partial<Omit<MasterPage, 'id'>>) => void;
  /** Delete a master; pages that chose it go back to automatic */
  deleteMaster: (id: string) => void;
  /** Master of a content page: id, `null` = none, `undefined` = automatic (range) */
  setPageMaster: (pageIndex: number, masterId: string | null | undefined) => void;
  masterDialogOpen: boolean;
  setMasterDialogOpen: (open: boolean) => void;
  /** Side of the pages in the bound book (`undefined`: page 1 on the right); undoable */
  setPageSides: (sides: PageSides | undefined) => void;
  /** Bleed at the binding of single content pages; undoable */
  setBindingBleed: (on: boolean) => void;
  /** Page colour; `undefined` = colour of the template */
  setPageBackground: (pageIndex: number, color: string | undefined) => void;

  // Slot content
  setSlotImage: (pageIndex: number, slotId: string, imageId: string) => void;
  /**
   * Drag an image from one image slot to another (also across pages): an empty target
   * gets the image, an occupied one swaps. Zoom/pan are reset, other settings move with the image.
   */
  moveSlotImage: (from: { pageIndex: number; slotId: string }, to: { pageIndex: number; slotId: string }) => void;
  setSlotText: (pageIndex: number, slotId: string, text: string) => void;
  /** Framing (`ZoomPan`): `panX`/`panY` over the whole image, also the part "cover" cuts off */
  setSlotZoomPan: (pageIndex: number, slotId: string, zoom: number, panX: number, panY: number) => void;
  /** Rotation, mirroring and colour filter of an image slot (0 / false / undefined remove the field) */
  setSlotImageEdits: (pageIndex: number, slotId: string, edits: ImageEdits) => void;
  /** Image edits for several slots of one page at once (one undo step) */
  setSlotsImageEdits: (pageIndex: number, changes: { slotId: string; edits: ImageEdits }[]) => void;
  setSlotTextStyle: (pageIndex: number, slotId: string, style: Partial<TextStyle>) => void;

  /** Show the previous (-1) or next (+1) page: cover → back cover → content pages */
  navigatePage: (delta: -1 | 1) => boolean;

  // Tap to place (touch instead of drag & drop)
  /** A picked photo or the image of a slot, waiting for a tap on the target image slot */
  placing: Placing | null;
  setPlacing: (placing: Placing | null) => void;
  /**
   * Photo tapped in the photo list: goes straight into the selected image slot of the page,
   * otherwise it waits (`placing`) for a tap on an image slot. Returns true when placed.
   */
  pickImage: (imageId: string) => boolean;
  /** Tap on a slot while `placing`: insert the photo or move/swap the slot image (see `dropPhoto`) */
  placeInto: (pageIndex: number, slotId: string | null, point?: Position) => void;
  /**
   * Put a photo (or the image of a slot) onto a page. Dropped on a text or beside the slots
   * (`slotId` null) it goes into the fitting image slot (`imageSlotForDrop`, `point` in percent of
   * the page). A back cover not designed yet is created. False if the layout has no image slots.
   */
  dropPhoto: (source: Placing, pageIndex: number, slotId: string | null, point?: Position) => boolean;

  // Active slot (for zoom/pan and text editing)
  activeSlotId: string | null;
  /** Selects one slot (or none) and ends a multiple selection */
  setActiveSlotId: (slotId: string | null) => void;
  /** Further selected slots of the current page (Shift/Ctrl-click), besides activeSlotId */
  extraSlotIds: string[];
  /** Shift/Ctrl-click: add a slot to the selection or remove it */
  toggleSlotSelection: (slotId: string) => void;

  // Editor view options (persisted in localStorage, not part of the project)
  /** Show safety margin and bleed guides */
  showGuides: boolean;
  setShowGuides: (show: boolean) => void;
  /** Show left and right page side by side */
  showSpreads: boolean;
  setShowSpreads: (show: boolean) => void;
  /** Leaf through the whole book (not persisted) */
  /** Overview of all pages (grid): reorder, insert, delete */
  pageOverviewOpen: boolean;
  setPageOverviewOpen: (open: boolean) => void;
  bookPreviewOpen: boolean;
  setBookPreviewOpen: (open: boolean) => void;
  /** Tablet (769–1024 px): photos and layout as a drawer over the page (not persisted) */
  imageDrawerOpen: boolean;
  setImageDrawerOpen: (open: boolean) => void;

  // Undo/Redo
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;

  // Export
  exportSettings: ExportSettings;
  setExportSettings: (settings: Partial<ExportSettings>) => void;
  /** Hide preflight issues (`issueKey`) in the export step; stored with the project, no undo step */
  ignoreIssues: (keys: string[]) => void;
  /** Show all ignored issues again */
  restoreIgnoredIssues: () => void;
}

/** Tap to place: a photo of the list or the image of a slot (to move or swap it) */
export type Placing = { kind: 'image'; imageId: string } | { kind: 'slot'; pageIndex: number; slotId: string };

// ============================================
// Helper: Extract image dimensions from File
// ============================================

function getImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve({ width: 0, height: 0 });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

// ============================================
// Editor view options
// ============================================

const VIEW_OPTIONS_KEY = 'memoryink:view';

function readViewOption<T>(key: string, fallback: T): T {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(VIEW_OPTIONS_KEY) ?? '{}');
    return key in stored ? (stored[key] as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeViewOption(key: string, value: unknown): void {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(VIEW_OPTIONS_KEY) ?? '{}');
    globalThis.localStorage?.setItem(VIEW_OPTIONS_KEY, JSON.stringify({ ...stored, [key]: value }));
  } catch {
    /* private mode / quota — view options are not essential */
  }
}

// ============================================
// Own templates (library)
// ============================================

const CUSTOM_TEMPLATES_KEY = 'memoryink:templates';

function readCustomTemplates(): PageTemplate[] {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(CUSTOM_TEMPLATES_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.map(sanitizePageTemplate).filter((t): t is PageTemplate => t !== null) : [];
  } catch {
    return [];
  }
}

function writeCustomTemplates(templates: PageTemplate[]): void {
  try {
    globalThis.localStorage?.setItem(CUSTOM_TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    /* private mode / quota */
  }
}

const CUSTOM_BOOK_TEMPLATES_KEY = 'memoryink:book-templates';

function readCustomBookTemplates(): BookTemplate[] {
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage?.getItem(CUSTOM_BOOK_TEMPLATES_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.map(sanitizeBookTemplate).filter((t): t is BookTemplate => t !== null) : [];
  } catch {
    return [];
  }
}

function writeCustomBookTemplates(templates: BookTemplate[]): void {
  try {
    globalThis.localStorage?.setItem(CUSTOM_BOOK_TEMPLATES_KEY, JSON.stringify(templates));
  } catch {
    /* private mode / quota */
  }
}

/** Copy own templates the pages use into the project (and drop unused copies) */
function withTemplates(project: BookProject, state: Pick<AppState, 'customTemplates' | 'builtInPageTemplates'>): BookProject {
  return syncProjectTemplates(project, state.customTemplates, new Set(state.builtInPageTemplates.map((t) => t.id)));
}

/**
 * `used` and the tray „Zum Einsetzen“ after an edit of the pages: images that left the book
 * (taken out, replaced, layout without room, page deleted) go to the tray until placed again.
 */
function withImageState(
  before: BookProject,
  after: BookProject,
  state: Pick<AppState, 'customTemplates' | 'builtInPageTemplates'>,
  options?: { takenOut?: boolean },
): BookProject {
  return updateImageState(before, after, availablePageTemplates(state.builtInPageTemplates, after, state.customTemplates), options);
}

/** Everything the distribution functions need for the current project */
function distribution(project: BookProject, state: Pick<AppState, 'customTemplates' | 'builtInPageTemplates' | 'bookTemplates'>) {
  const templates = availablePageTemplates(state.builtInPageTemplates, project, state.customTemplates);
  const templatesById = new Map(templates.map((t) => [t.id, t]));
  const imagesById = new Map(project.images.map((img) => [img.id, img]));
  const placed = placedImageIds(project, templates);
  const size = { pageWidth: project.size.width, pageHeight: project.size.height };

  /**
   * Photos to place on a page: the tray first (unless the page shows the photo already), then
   * those not in the book, each part closest in time to the page
   */
  const candidatesFor = (pageIndex: number, exclude: ReadonlySet<string> = new Set()): ProjectImage[] => {
    const ref = pageIndex >= 0 ? pageReferenceTime(project.pages, pageIndex, imagesById) : undefined;
    const onPage = new Set(getPageAt(project, pageIndex)?.content.flatMap((c) => (c.type === 'image' ? [c.imageId] : [])));
    const pool = project.images.filter(
      (img) => (!placed.has(img.id) || (img.pending && !onPage.has(img.id))) && !exclude.has(img.id),
    );
    return [...orderByTime(pool.filter((img) => img.pending), ref), ...orderByTime(pool.filter((img) => !img.pending), ref)];
  };

  /** Templates for new pages: the book template's automatic ones, else those the book uses */
  const autoTemplates = (): PageTemplate[] => {
    const hasImages = (t: PageTemplate | undefined): t is PageTemplate => !!t && t.slots.some((sl) => sl.type === 'image');
    const book = state.bookTemplates.find((b) => b.id === project.bookTemplateId);
    const fromBook = (book?.pageSequence ?? []).filter((item) => item.repeat === 'auto').map((item) => templatesById.get(item.templateId));
    const own = (project.templates ?? []).map((t) => templatesById.get(t.id));
    const list = [...new Set([...fromBook, ...own].filter((t): t is PageTemplate => hasImages(t) && !isCoverSpreadTemplate(t)))];
    if (list.length > 0) return list;
    const used = [...new Set(project.pages.map((p) => templatesById.get(p.templateId)).filter((t): t is PageTemplate => hasImages(t) && !isCoverSpreadTemplate(t)))];
    return used.length > 0 ? used : templates.filter((t) => t.category !== 'special' && !isCoverSpreadTemplate(t) && hasImages(t));
  };

  return { templates, templatesById, imagesById, placed, size, candidatesFor, autoTemplates };
}

/** Selection after content page `removed` (1-based) was deleted; `left` pages remain */
function afterRemoval(state: Pick<AppState, 'selectedPageIndex'>, removed: number, left: number): Partial<AppState> {
  const selected = state.selectedPageIndex;
  if (selected < removed) return {};
  if (selected > removed) return { selectedPageIndex: selected - 1 };
  // the page that moved up, else the new last page (0 = cover)
  return { selectedPageIndex: Math.min(removed, left), activeSlotId: null, extraSlotIds: [] };
}

// ============================================
// Store Implementation
// ============================================

/** Apply rotation/mirror/filter/fit changes (0, false and undefined remove the field) */
const framingFields = (c: ImageSlotContent) => [c.zoom ?? 1, c.panX ?? 0.5, c.panY ?? 0.5, c.cropX ?? 0.5, c.cropY ?? 0.5];

function applyImageEdits(current: ImageSlotContent, edits: ImageEdits): ImageSlotContent {
  const next: ImageSlotContent = { ...current };
  if ('rotation' in edits) {
    if (edits.rotation && IMAGE_ROTATIONS.includes(edits.rotation)) next.rotation = edits.rotation;
    else delete next.rotation;
  }
  if ('flipX' in edits) {
    if (edits.flipX) next.flipX = true;
    else delete next.flipX;
  }
  if ('filter' in edits) {
    if (edits.filter && IMAGE_FILTERS.includes(edits.filter)) next.filter = edits.filter;
    else delete next.filter;
  }
  if ('fit' in edits) {
    // undefined = fit of the template slot
    if (edits.fit && IMAGE_FITS.includes(edits.fit)) next.fit = edits.fit;
    else delete next.fit;
  }
  return next;
}

export const useAppStore = create<AppState>()(
  subscribeWithSelector((set, get) => ({
    // Step
    step: 'import',
    // a photo waiting for its slot belongs to the editor
    setStep: (step) => set({ step, placing: null }),

    // Templates
    builtInBookTemplates: [],
    bookTemplates: [],
    builtInPageTemplates: [],
    pageTemplates: [],
    loadTemplates: (books, pages) =>
      set({ builtInBookTemplates: books, builtInPageTemplates: pages }),

    customBookTemplates: readCustomBookTemplates(),
    saveCustomBookTemplate: (template) =>
      set((state) => {
        const at = state.customBookTemplates.findIndex((t) => t.id === template.id);
        const customBookTemplates =
          at >= 0 ? state.customBookTemplates.map((t, i) => (i === at ? template : t)) : [...state.customBookTemplates, template];
        writeCustomBookTemplates(customBookTemplates);
        return { customBookTemplates };
      }),
    deleteCustomBookTemplate: (templateId) =>
      set((state) => {
        const customBookTemplates = state.customBookTemplates.filter((t) => t.id !== templateId);
        writeCustomBookTemplates(customBookTemplates);
        return { customBookTemplates };
      }),
    bookTemplateEditor: null,
    openBookTemplateEditor: ({ templateId = null, fromProject = false } = {}) =>
      set((state) => ({ bookTemplateEditor: { templateId, fromProject, returnStep: state.step }, step: 'book-template-editor' })),
    closeBookTemplateEditor: (selectId) =>
      set((state) => ({
        step: state.bookTemplateEditor?.returnStep ?? 'template',
        bookTemplateEditor: null,
        ...(selectId && { selectedBookTemplateId: selectId }),
      })),
    selectedBookTemplateId: null,
    setSelectedBookTemplateId: (id) => set({ selectedBookTemplateId: id }),

    customTemplates: readCustomTemplates(),
    saveCustomTemplate: (input, options = {}) =>
      set((state) => {
        const at = state.customTemplates.findIndex((t) => t.id === input.id);
        // the editor does not know the conflict mark of a library copy: keep it
        const previous = state.customTemplates[at];
        const template = previous?.conflictOf && !input.conflictOf ? { ...input, conflictOf: previous.conflictOf } : input;
        const customTemplates =
          at >= 0 ? state.customTemplates.map((t, i) => (i === at ? template : t)) : [...state.customTemplates, template];
        writeCustomTemplates(customTemplates);
        let project = state.project;
        if (project) {
          const hasCopy = project.templates?.some((t) => t.id === template.id) ?? false;
          const pageIndex = options.applyToPageIndex;
          const page = pageIndex === undefined ? undefined : getPageAt(project, pageIndex);
          if (hasCopy || page) {
            pushHistory(project);
            if (hasCopy) project = putProjectTemplate(project, template);
            if (page && pageIndex !== undefined) project = setPageAt(project, pageIndex, { ...page, templateId: template.id });
            project = { ...withTemplates(project, { ...state, customTemplates }), updatedAt: new Date() };
          }
        }
        return { customTemplates, project };
      }),
    deleteCustomTemplate: (templateId) =>
      set((state) => {
        const customTemplates = state.customTemplates.filter((t) => t.id !== templateId);
        writeCustomTemplates(customTemplates);
        return { customTemplates };
      }),

    resolveTemplateConflict: (kind, copyId, keep) =>
      set((state) => {
        const library = resolveLibraryConflict(
          { pageTemplates: state.customTemplates, bookTemplates: state.customBookTemplates },
          kind,
          copyId,
          keep,
        );
        writeCustomTemplates(library.pageTemplates);
        writeCustomBookTemplates(library.bookTemplates);
        return { customTemplates: library.pageTemplates, customBookTemplates: library.bookTemplates };
      }),

    setTemplateLibrary: (library) =>
      set(() => {
        writeCustomTemplates(library.pageTemplates);
        writeCustomBookTemplates(library.bookTemplates);
        return { customTemplates: library.pageTemplates, customBookTemplates: library.bookTemplates };
      }),

    templateEditor: null,
    openTemplateEditor: (templateId = null) =>
      set((state) => ({ templateEditor: { templateId, returnStep: state.step }, step: 'template-editor' })),
    closeTemplateEditor: () =>
      set((state) => ({ step: state.templateEditor?.returnStep ?? 'template', templateEditor: null })),

    // Project
    project: null,
    createProject: (name, bookTemplate, options) => {
      const project: BookProject = {
        id: generateId(),
        name,
        createdAt: new Date(),
        updatedAt: new Date(),
        bookTemplateId: bookTemplate.id,
        size: bookTemplate.defaultSize,
        bleed: bookTemplate.bleed,
        cover: {
          id: generateId(),
          templateId: bookTemplate.coverTemplateId,
          content: [],
        },
        pages: [],
        images: [],
        fonts: bookTemplate.fonts ?? [],
      };
      clearHistory();
      set({
        project,
        exportSettings: NEW_PROJECT_EXPORT_SETTINGS,
        selectedPageIndex: 0,
        activeSlotId: null,
        extraSlotIds: [],
        ...(options?.stayOnStep ? {} : { step: 'template' as const }),
      });
    },

    // Local project management
    savedProjects: [],

    loadSavedProjects: async () => {
      const projects = await listLocalProjects();
      set({ savedProjects: projects });
    },

    openProject: async (id: string) => {
      const stored = await loadProjectLocal(id);
      if (!stored) return;

      const project = JSON.parse(stored.data) as BookProject;

      // Restore object URLs from IndexedDB blobs
      const blobs = await getProjectImageBlobs(id);
      for (const blob of blobs) {
        const url = URL.createObjectURL(blob.blob);
        setObjectUrl(blob.id, url);
      }

      // Update image paths to use object URLs
      project.images = project.images.map((img) => {
        const objUrl = getObjectUrl(img.id);
        if (objUrl) {
          return { ...img, metadata: { ...img.metadata, path: objUrl } };
        }
        return img;
      });

      clearHistory();
      set({
        project,
        step: 'edit',
        selectedPageIndex: 0,
        activeSlotId: null,
        extraSlotIds: [],
        placing: null,
        exportSettings: { ...NEW_PROJECT_EXPORT_SETTINGS, ...project.exportSettings },
      });
      // files of photos removed before the last save
      void pruneImageBlobs(project).catch(() => {});
    },

    closeProject: async () => {
      const project = get().project;
      if (project) {
        await flushSave(project);
        await pruneImageBlobs(project).catch(() => {});
        for (const img of project.images) revokeObjectUrl(img.id);
      }
      clearHistory();
      set({ project: null, step: 'import', selectedPageIndex: 0, activeSlotId: null, extraSlotIds: [], placing: null });
      await get().loadSavedProjects();
    },

    saveOpenProject: async () => {
      const project = get().project;
      if (!project) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      await saveProjectLocal(project);
    },

    deleteProject: async (id: string) => {
      // Revoke all object URLs for this project
      const blobs = await getProjectImageBlobs(id);
      for (const blob of blobs) {
        revokeObjectUrl(blob.id);
      }

      await deleteProjectLocal(id);

      const state = get();
      if (state.project?.id === id) {
        set({ project: null, step: 'import' });
      }

      // Refresh list
      const projects = await listLocalProjects();
      set({ savedProjects: projects });
    },

    // Images
    addImages: (images) =>
      set((state) => {
        if (!state.project) return state;
        pushHistory(state.project);
        return {
          project: {
            ...state.project,
            images: [...state.project.images, ...images],
            updatedAt: new Date(),
          },
        };
      }),

    importProgress: null,
    importError: null,
    setImportError: (importError) => set({ importError }),
    updateReady: false,

    addImagesWithFiles: async (files: File[]) => {
      const state = get();
      if (!state.project) return;
      const projectId = state.project.id;

      // Progress is cumulative, so parallel drops add up correctly
      set((st) => ({
        importProgress: {
          done: st.importProgress?.done ?? 0,
          total: (st.importProgress?.total ?? 0) + files.length,
        },
      }));

      const newImages: ProjectImage[] = [];
      const failed: string[] = [];
      let firstError: unknown;
      try {
        for (const file of files) {
          try {
            const id = generateId();
            const [dims, exif, sha256] = await Promise.all([
              getImageDimensions(file),
              readExif(file),
              sha256Hex(file),
            ]);

            // Store blob in IndexedDB
            const storedImage: StoredImage = {
              id,
              projectId,
              blob: file,
              filename: file.name,
              mimeType: file.type,
              width: dims.width,
              height: dims.height,
              sha256,
            };
            await saveImageBlob(storedImage);

            // Create object URL for display
            const objectUrl = URL.createObjectURL(file);
            setObjectUrl(id, objectUrl);

            newImages.push({
              id,
              metadata: {
                filename: file.name,
                path: objectUrl,
                width: dims.width,
                height: dims.height,
                fileSize: file.size,
                mimeType: file.type,
                exif,
                sha256,
              },
              used: false,
            });

            set((st) =>
              st.importProgress ? { importProgress: { ...st.importProgress, done: st.importProgress.done + 1 } } : {},
            );
          } catch (err) {
            // one unreadable file must not cost the others
            failed.push(file.name);
            firstError ??= err;
          }
        }
      } finally {
        get().addImages(newImages);
        set((st) => {
          if (!st.importProgress) return {};
          // count failed files as processed
          const done = st.importProgress.done + (files.length - newImages.length);
          return done >= st.importProgress.total
            ? { importProgress: null }
            : { importProgress: { ...st.importProgress, done } };
        });
      }
      if (failed.length > 0) {
        const reason = firstError instanceof Error ? firstError.message : String(firstError);
        throw new Error(
          files.length === 1
            ? `Das Bild „${failed[0]}“ konnte nicht gespeichert werden (${reason}).`
            : `${failed.length} von ${files.length} Bildern konnten nicht gespeichert werden (${reason}).`,
        );
      }
    },

    clearPendingImages: (imageIds) =>
      set((state) => {
        if (!state.project) return state;
        const project = clearPending(state.project, imageIds);
        if (project === state.project) return state;
        pushHistory(state.project);
        return { project: { ...project, updatedAt: new Date() } };
      }),

    removeImages: (imageIds) =>
      set((state) => {
        const current = state.project;
        if (!current) return state;
        const ids = new Set(imageIds);
        if (!current.images.some((img) => ids.has(img.id))) return state;
        pushHistory(current);
        // empty the slots that show one of the photos (the file stays until close/open: undo)
        const strip = (page: Page): Page =>
          page.content.some((c) => c.type === 'image' && ids.has(c.imageId))
            ? { ...page, content: page.content.filter((c) => !(c.type === 'image' && ids.has(c.imageId))) }
            : page;
        const project: BookProject = {
          ...current,
          cover: strip(current.cover),
          ...(current.backCover && { backCover: strip(current.backCover) }),
          pages: current.pages.map(strip),
          images: current.images.filter((img) => !ids.has(img.id)),
          ...(current.masters && {
            masters: current.masters.map((m) => {
              if (!m.backgroundImageId || !ids.has(m.backgroundImageId)) return m;
              const { backgroundImageId: _gone, ...rest } = m;
              return rest;
            }),
          }),
        };
        const placing = state.placing?.kind === 'image' && ids.has(state.placing.imageId) ? null : state.placing;
        return { project: { ...withImageState(current, project, state), updatedAt: new Date() }, placing };
      }),

    // Sorting
    sortConfig: { criterion: 'date', direction: 'asc' },
    setSortConfig: (config) => set({ sortConfig: config }),
    groupConfig: null,
    setGroupConfig: (config) => set({ groupConfig: config }),

    // Page editing
    selectedPageIndex: 0,
    // a multiple selection belongs to one page
    setSelectedPageIndex: (index) =>
      set((state) => (state.selectedPageIndex === index ? { selectedPageIndex: index } : { selectedPageIndex: index, extraSlotIds: [] })),

    changePageTemplate: (pageIndex, templateId) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page || page.templateId === templateId) return state;
        pushHistory(state.project);
        // the photos move into the new layout by orientation; free slots take photos not in the
        // book (tray first, close in time), those without room go to the tray
        const d = distribution(state.project, state);
        const to = d.templatesById.get(templateId);
        const from = d.templatesById.get(page.templateId);
        const content = to
          ? relayoutPage(page, from, to, d.candidatesFor(pageIndex), d.imagesById, d.size).content
          : page.content;
        const project = withTemplates(setPageAt(state.project, pageIndex, { ...page, templateId, content }), state);
        return { project: { ...withImageState(state.project, project, state, { takenOut: true }), updatedAt: new Date() } };
      }),

    fillEmptySlots: (scope) => {
      const state = get();
      if (!state.project) return 0;
      const d = distribution(state.project, state);
      const indices = scope === 'book' ? state.project.pages.map((_, i) => i) : [scope.pageIndex];
      let project = state.project;
      const taken = new Set<string>();
      for (const pageIndex of indices) {
        const page = getPageAt(project, pageIndex);
        const template = page && d.templatesById.get(page.templateId);
        if (!page || !template) continue;
        const { content, usedCandidateIds } = fillPageSlots(page, template, d.candidatesFor(pageIndex, taken), d.imagesById, d.size);
        if (usedCandidateIds.length === 0) continue;
        usedCandidateIds.forEach((id) => taken.add(id));
        project = setPageAt(project, pageIndex, { ...page, content });
      }
      if (taken.size === 0) return 0;
      pushHistory(state.project);
      set({ project: { ...withImageState(state.project, project, state), updatedAt: new Date() } });
      return taken.size;
    },

    reflowFromPage: (pageIndex) =>
      set((state) => {
        if (!state.project || pageIndex < 0 || pageIndex >= state.project.pages.length) return state;
        const d = distribution(state.project, state);
        const pages = reflowPages({
          pages: state.project.pages,
          start: pageIndex,
          templates: d.templatesById,
          imagesById: d.imagesById,
          extraImages: state.project.images.filter((img) => img.pending && !d.placed.has(img.id)),
          autoTemplates: d.autoTemplates(),
          ...d.size,
        });
        pushHistory(state.project);
        const project = withTemplates({ ...state.project, pages }, state);
        return {
          project: { ...withImageState(state.project, project, state), updatedAt: new Date() },
          selectedPageIndex: Math.min(state.selectedPageIndex, pages.length),
          activeSlotId: null,
          extraSlotIds: [],
        };
      }),

    appendUnusedImages: () => {
      const state = get();
      if (!state.project) return 0;
      const d = distribution(state.project, state);
      const images = state.project.images.filter((img) => !d.placed.has(img.id));
      const { pages, firstNew } = insertPagesFor(state.project.pages, images, d.templatesById, d.imagesById, d.autoTemplates(), d.size);
      const added = pages.length - state.project.pages.length;
      if (added === 0) return 0;
      pushHistory(state.project);
      const project = withTemplates({ ...state.project, pages }, state);
      set({
        project: { ...withImageState(state.project, project, state), updatedAt: new Date() },
        // selection values are 1-based for content pages
        selectedPageIndex: firstNew + 1,
        activeSlotId: null,
        extraSlotIds: [],
      });
      return added;
    },

    applyChapters: (mode) => {
      const state = get();
      const current = state.project;
      if (!current) return 0;
      if (mode === null) {
        if (!current.pages.some((p) => p.chapterId)) return 0;
        pushHistory(current);
        const pages = current.pages.map(({ chapterId: _chapterId, ...page }) => page);
        set({ project: { ...current, pages, updatedAt: new Date() } });
        return 0;
      }
      const d = distribution(current, state);
      // leading pages of the book template's fixed sequence (title page …) stay
      const book = state.bookTemplates.find((b) => b.id === current.bookTemplateId);
      const fixed = (book?.pageSequence ?? []).flatMap((item) =>
        item.repeat === 'auto' ? [] : Array<string>(item.repeat === 'once' ? 1 : Math.max(0, item.repeat)).fill(item.templateId),
      );
      let keep = 0;
      while (keep < fixed.length && keep < current.pages.length) {
        const page = current.pages[keep]!;
        if (page.chapterId || page.templateId !== fixed[keep]) break;
        keep++;
      }
      const kept = current.pages.slice(0, keep);
      // photos on content pages only: the cover photos may appear inside the book again
      const onPages = (pages: Page[]) => placedImageIds({ cover: { id: '', templateId: '', content: [] }, pages }, d.templates);
      const keptPlaced = onPages(kept);
      const rebuilt = onPages(current.pages.slice(keep));
      const images = current.images.filter(
        (img) => !keptPlaced.has(img.id) && (rebuilt.has(img.id) || (img.pending && !d.placed.has(img.id))),
      );
      const chapters = groupIntoChapters(images, mode);
      if (chapters.length === 0) return 0;
      const newPages = layoutChapterPages(
        chapters,
        d.templatesById.get(CHAPTER_TEMPLATE_ID),
        d.autoTemplates(),
        d.size.pageWidth,
        d.size.pageHeight,
        kept[kept.length - 1]?.templateId,
      );
      // photo edits (rotation, mirroring, filter, fit) move with the photo
      const edits = new Map<string, ImageSlotContent>();
      for (const page of current.pages.slice(keep)) {
        for (const c of page.content) if (c.type === 'image' && c.imageId && !edits.has(c.imageId)) edits.set(c.imageId, c);
      }
      const withEdits = newPages.map((page) => ({
        ...page,
        content: page.content.map((c) => {
          const old = c.type === 'image' ? edits.get(c.imageId) : undefined;
          if (!old || c.type !== 'image') return c;
          const { rotation, flipX, filter, fit } = old;
          return { ...c, ...(rotation && { rotation }), ...(flipX && { flipX }), ...(filter && { filter }), ...(fit && { fit }) };
        }),
      }));
      pushHistory(current);
      const project = withTemplates({ ...current, pages: [...kept, ...withEdits] }, state);
      set({
        project: { ...withImageState(current, project, state), updatedAt: new Date() },
        selectedPageIndex: keep + 1,
        activeSlotId: null,
        extraSlotIds: [],
      });
      return chapters.length;
    },

    ensureBackCover: () =>
      set((state) => {
        if (!state.project || state.project.backCover) return state;
        pushHistory(state.project);
        return {
          project: {
            ...state.project,
            backCover: { id: generateId(), templateId: DEFAULT_BACK_COVER_TEMPLATE, content: [] },
            updatedAt: new Date(),
          },
        };
      }),

    setCoverSpread: (on) =>
      set((state) => {
        const current = state.project;
        if (!current || (current.coverSpread === true) === on) return state;
        pushHistory(current);
        const d = distribution(current, state);
        const book = state.bookTemplates.find((b) => b.id === current.bookTemplateId);
        const templateId = on ? DEFAULT_COVER_SPREAD_TEMPLATE : (book?.coverTemplateId ?? 'title-page');
        const cover = current.cover;
        const to = d.templatesById.get(templateId);
        // photos and texts move into the new layout like on a layout change
        const content = to
          ? relayoutPage(cover, d.templatesById.get(cover.templateId), to, d.candidatesFor(COVER_PAGE_INDEX), d.imagesById, d.size).content
          : cover.content;
        const { coverSpread: _old, ...rest } = current;
        const next: BookProject = { ...rest, ...(on && { coverSpread: true }), cover: { ...cover, templateId, content } };
        const project = withTemplates(next, state);
        return {
          project: { ...withImageState(current, project, state, { takenOut: true }), updatedAt: new Date() },
          // the back cover is part of the surface
          selectedPageIndex: on && state.selectedPageIndex < 0 ? 0 : state.selectedPageIndex,
          activeSlotId: null,
          extraSlotIds: [],
        };
      }),

    removeBackCover: () =>
      set((state) => {
        if (!state.project?.backCover) return state;
        pushHistory(state.project);
        const { backCover: _removed, ...project } = state.project;
        return {
          project: { ...withImageState(state.project, project, state), updatedAt: new Date() },
          selectedPageIndex: state.selectedPageIndex < 0 ? 0 : state.selectedPageIndex,
        };
      }),

    addPage: (position, templateId) =>
      set((state) => {
        if (!state.project) return state;
        pushHistory(state.project);
        // a page inserted after a chapter page belongs to that chapter
        const chapterId = state.project.pages[position - 1]?.chapterId;
        const newPage: Page = {
          id: generateId(),
          templateId,
          content: [],
          ...(chapterId && { chapterId }),
        };
        const pages = [...state.project.pages];
        pages.splice(position, 0, newPage);
        return {
          project: { ...withTemplates({ ...state.project, pages }, state), updatedAt: new Date() },
        };
      }),

    removePage: (index) =>
      set((state) => {
        if (!state.project) return state;
        pushHistory(state.project);
        const pages = state.project.pages.filter((_, i) => i !== index);
        return {
          project: { ...withImageState(state.project, withTemplates({ ...state.project, pages }, state), state), updatedAt: new Date() },
          ...afterRemoval(state, index + 1, pages.length),
        };
      }),

    movePage: (fromIndex, toIndex) =>
      set((state) => {
        if (!state.project) return state;
        pushHistory(state.project);
        const pages = [...state.project.pages];
        const [page] = pages.splice(fromIndex, 1);
        if (page) {
          // chapters are runs of pages: between other pages it belongs to the chapter it lands in
          const before = pages[toIndex - 1]?.chapterId;
          const after = pages[toIndex]?.chapterId;
          const { chapterId, ...rest } = page;
          const chapter = chapterId && (chapterId === before || chapterId === after) ? chapterId : before;
          pages.splice(toIndex, 0, chapter === chapterId ? page : { ...rest, ...(chapter && { chapterId: chapter }) });
        }
        return {
          project: { ...state.project, pages, updatedAt: new Date() },
          // selection values are 1-based for content pages
          selectedPageIndex: toIndex + 1,
          activeSlotId: null,
          extraSlotIds: [],
        };
      }),

    duplicatePage: (index) =>
      set((state) => {
        const original = state.project?.pages[index];
        if (!state.project || !original) return state;
        pushHistory(state.project);
        const copy: Page = { ...structuredClone(original), id: generateId() };
        const pages = [...state.project.pages];
        pages.splice(index + 1, 0, copy);
        return {
          project: { ...state.project, pages, updatedAt: new Date() },
          // selection values are 1-based for content pages
          selectedPageIndex: index + 2,
          activeSlotId: null,
          extraSlotIds: [],
        };
      }),

    setProjectBleed: (bleedMm) =>
      set((state) => {
        if (!state.project || !Number.isFinite(bleedMm)) return state;
        const bleed = Math.round(Math.min(10, Math.max(0, bleedMm)) * 10) / 10;
        if (bleed === state.project.bleed) return state;
        pushHistoryCoalesced(state.project, 'bleed');
        return { project: { ...state.project, bleed, updatedAt: new Date() } };
      }),

    addMaster: () => {
      const project = get().project;
      const masters = project?.masters ?? [];
      if (!project || masters.length >= MAX_MASTERS) return null;
      const taken = new Set(masters.map((m) => m.name));
      let n = masters.length + 1;
      while (taken.has(`Master ${n}`)) n++;
      const master: MasterPage = {
        id: generateId(),
        name: `Master ${n}`,
        // a further one would override the first on every page: assign it on purpose
        ...(masters.length === 0 && { from: 1 }),
        pageNumber: { position: 'bottom', align: 'outer' },
      };
      pushHistory(project);
      set({ project: { ...project, masters: [...masters, master], updatedAt: new Date() } });
      return master.id;
    },

    updateMaster: (id, changes) =>
      set((state) => {
        const current = state.project;
        if (!current?.masters?.some((m) => m.id === id)) return state;
        pushHistoryCoalesced(current, `master:${id}:${Object.keys(changes).join()}`);
        const masters = current.masters.map((m) => {
          if (m.id !== id) return m;
          const next = { ...m, ...changes };
          // absent instead of undefined: the documents of the devices are compared
          return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as unknown as MasterPage;
        });
        return { project: { ...withImageState(current, { ...current, masters }, state), updatedAt: new Date() } };
      }),

    deleteMaster: (id) =>
      set((state) => {
        const current = state.project;
        if (!current?.masters?.some((m) => m.id === id)) return state;
        pushHistory(current);
        const { masters: old, ...rest } = current;
        const masters = old!.filter((m) => m.id !== id);
        const pages = current.pages.map((p) => {
          if (p.masterId !== id) return p;
          const { masterId: _gone, ...page } = p;
          return page;
        });
        const project: BookProject = { ...rest, pages, ...(masters.length > 0 && { masters }) };
        return { project: { ...withImageState(current, project, state), updatedAt: new Date() } };
      }),

    setPageMaster: (pageIndex, masterId) =>
      set((state) => {
        const page = state.project?.pages[pageIndex];
        if (!state.project || !page || page.masterId === masterId) return state;
        pushHistory(state.project);
        const { masterId: _old, ...rest } = page;
        const next: Page = masterId === undefined ? rest : { ...rest, masterId };
        return { project: { ...setPageAt(state.project, pageIndex, next), updatedAt: new Date() } };
      }),

    masterDialogOpen: false,
    setMasterDialogOpen: (open) => set({ masterDialogOpen: open }),

    setPageSides: (sides) =>
      set((state) => {
        if (!state.project) return state;
        pushHistoryCoalesced(state.project, 'page-sides');
        const { pageSides: _old, ...rest } = state.project;
        // page 1 on the right is the default and not stored
        const isDefault = !sides || (sides.page === 1 && sides.side === 'right');
        return { project: { ...rest, ...(!isDefault && { pageSides: sides }), updatedAt: new Date() } };
      }),

    setBindingBleed: (on) =>
      set((state) => {
        if (!state.project || (state.project.bindingBleed !== false) === on) return state;
        pushHistory(state.project);
        const { bindingBleed: _old, ...rest } = state.project;
        return { project: { ...rest, ...(!on && { bindingBleed: false as const }), updatedAt: new Date() } };
      }),

    setPageBackground: (pageIndex, color) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page || page.background === color) return state;
        if (color !== undefined && !isPageColor(color)) return state;
        // the colour picker reports every intermediate colour: one undo step per page and second
        pushHistoryCoalesced(state.project, `background:${page.id}`);
        const next: Page = { ...page, background: color };
        if (color === undefined) delete next.background;
        return { project: { ...setPageAt(state.project, pageIndex, next), updatedAt: new Date() } };
      }),

    moveSlotImage: (from, to) =>
      set((state) => {
        if (!state.project) return state;
        if (from.pageIndex === to.pageIndex && from.slotId === to.slotId) return state;
        const fromPage = getPageAt(state.project, from.pageIndex);
        const source = fromPage?.content.find((c) => c.slotId === from.slotId);
        if (!fromPage || source?.type !== 'image' || !source.imageId) return state;
        const toPage = getPageAt(state.project, to.pageIndex);
        if (!toPage) return state;
        const target = toPage.content.find((c) => c.slotId === to.slotId);
        if (target && target.type !== 'image') return state;
        pushHistory(state.project);

        // the image keeps its own settings, the framing starts fresh in the new slot
        const moved = (c: ImageSlotContent, slotId: string): ImageSlotContent => resetFraming({ ...c, slotId });
        const swapIn = target?.imageId ? moved(target, from.slotId) : null;
        let project = state.project;
        // target first, then source (same page: work on the updated page)
        const withTarget = [...toPage.content.filter((c) => c.slotId !== to.slotId), moved(source, to.slotId)];
        project = setPageAt(project, to.pageIndex, { ...toPage, content: withTarget });
        const srcPage = getPageAt(project, from.pageIndex)!;
        const withSource = srcPage.content.filter((c) => c.slotId !== from.slotId);
        if (swapIn) withSource.push(swapIn);
        project = setPageAt(project, from.pageIndex, { ...srcPage, content: withSource });
        return { project: { ...withImageState(state.project, project, state), updatedAt: new Date() } };
      }),

    // Slot content
    setSlotImage: (pageIndex, slotId, imageId) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page) return state;
        // a photo in a text slot would be invisible and replace the text
        const slot = state.pageTemplates.find((t) => t.id === page.templateId)?.slots.find((sl) => sl.id === slotId);
        if (imageId && slot && slot.type !== 'image') return state;
        pushHistory(state.project);

        const content = page.content.filter((c) => c.slotId !== slotId);
        if (imageId) {
          content.push({ slotId, type: 'image', imageId, panX: 0.5, panY: 0.5, zoom: 1 });
        }
        const project = setPageAt(state.project, pageIndex, { ...page, content });
        return { project: { ...withImageState(state.project, project, state, { takenOut: true }), updatedAt: new Date() } };
      }),

    setSlotText: (pageIndex, slotId, text) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page) return state;
        pushHistory(state.project);

        const existing = page.content.find((c) => c.slotId === slotId && c.type === 'text');
        const content = page.content.filter((c) => c.slotId !== slotId);
        content.push({
          slotId,
          type: 'text',
          text,
          style: existing?.type === 'text' ? existing.style : undefined,
        });
        return {
          project: { ...setPageAt(state.project, pageIndex, { ...page, content }), updatedAt: new Date() },
        };
      }),

    setSlotTextStyle: (pageIndex, slotId, style) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page) return state;
        pushHistory(state.project);

        const hasText = page.content.some((c) => c.slotId === slotId && c.type === 'text');
        const content = hasText
          ? page.content.map((c) =>
              c.slotId === slotId && c.type === 'text' ? { ...c, style: { ...c.style, ...style } } : c,
            )
          : [...page.content, { slotId, type: 'text' as const, text: '', style }];
        return {
          project: { ...setPageAt(state.project, pageIndex, { ...page, content }), updatedAt: new Date() },
        };
      }),

    applyGeneratedLayout: ({ usedImageIds, ...layout }) =>
      set((state) => {
        if (!state.project) return state;
        if (state.project.pages.length > 0) pushHistory(state.project);
        const used = new Set(usedImageIds);
        const project = withTemplates(
          {
            ...state.project,
            ...layout,
            // a new layout starts with an empty tray „Zum Einsetzen“
            images: state.project.images.map(({ pending: _pending, ...img }) => ({ ...img, used: used.has(img.id) })),
            updatedAt: new Date(),
          },
          state,
        );
        generatedLayout = { cover: project.cover, backCover: project.backCover, pages: project.pages };
        return { project, selectedPageIndex: 0, activeSlotId: null, extraSlotIds: [] };
      }),

    navigatePage: (delta) => {
      const state = get();
      if (!state.project) return false;
      const order = selectionOrder(state.project);
      const target = order[order.indexOf(state.selectedPageIndex) + delta];
      if (target === undefined) return false;
      if (target < 0) state.ensureBackCover();
      state.setSelectedPageIndex(target);
      state.setActiveSlotId(null);
      return true;
    },

    placing: null,
    setPlacing: (placing) => set({ placing }),
    pickImage: (imageId) => {
      const state = get();
      const project = state.project;
      if (!project) return false;
      const pageIndex = selectionToPageIndex(state.selectedPageIndex);
      const page = getPageAt(project, pageIndex);
      const template = state.pageTemplates.find((t) => t.id === page?.templateId);
      const target = template?.slots.find((sl) => sl.id === state.activeSlotId);
      if (target?.type === 'image' && state.extraSlotIds.length === 0) {
        // an empty slot was filled: on to the next one. A replaced photo stays selected, so
        // that several photos can be tried in the same slot.
        const wasEmpty = !hasImage(page, target.id);
        state.setSlotImage(pageIndex, target.id, imageId);
        set({ placing: null, ...(wasEmpty && { activeSlotId: nextEmptySlot(get(), pageIndex, target.id) }) });
        return true;
      }
      set({ placing: { kind: 'image', imageId } });
      return false;
    },
    placeInto: (pageIndex, slotId, point) => {
      const { placing, project } = get();
      if (!placing || !get().dropPhoto(placing, pageIndex, slotId, point)) return;
      const filled = get().activeSlotId;
      const before = project ? getPageAt(project, pageIndex) : undefined;
      const advance = placing.kind === 'image' && filled !== null && !hasImage(before, filled);
      set({ placing: null, ...(advance && { activeSlotId: nextEmptySlot(get(), pageIndex, filled) }) });
    },
    dropPhoto: (source, pageIndex, slotId, point) => {
      if (pageIndex === BACK_COVER_PAGE_INDEX) get().ensureBackCover();
      const { project, pageTemplates } = get();
      const page = project ? getPageAt(project, pageIndex) : undefined;
      const template = pageTemplates.find((t) => t.id === page?.templateId);
      const target = page && template ? imageSlotForDrop(template, page, slotId, point) : null;
      if (!target) return false;
      if (source.kind === 'image') get().setSlotImage(pageIndex, target.id, source.imageId);
      else get().moveSlotImage({ pageIndex: source.pageIndex, slotId: source.slotId }, { pageIndex, slotId: target.id });
      set({ activeSlotId: target.id, extraSlotIds: [] });
      return true;
    },

    // Active slot
    activeSlotId: null,
    extraSlotIds: [],
    setActiveSlotId: (slotId) => set({ activeSlotId: slotId, extraSlotIds: [] }),
    toggleSlotSelection: (slotId) =>
      set((state) => {
        if (!state.activeSlotId) return { activeSlotId: slotId, extraSlotIds: [] };
        if (state.activeSlotId === slotId) {
          // the next selected slot becomes the active one
          const [next = null, ...rest] = state.extraSlotIds;
          return { activeSlotId: next, extraSlotIds: rest };
        }
        return state.extraSlotIds.includes(slotId)
          ? { extraSlotIds: state.extraSlotIds.filter((id) => id !== slotId) }
          : { extraSlotIds: [...state.extraSlotIds, slotId] };
      }),

    showGuides: readViewOption('showGuides', false),
    setShowGuides: (show) => {
      writeViewOption('showGuides', show);
      set({ showGuides: show });
    },
    pageOverviewOpen: false,
    setPageOverviewOpen: (open) => set({ pageOverviewOpen: open }),
    bookPreviewOpen: false,
    setBookPreviewOpen: (open) => set({ bookPreviewOpen: open }),
    imageDrawerOpen: false,
    setImageDrawerOpen: (open) => set({ imageDrawerOpen: open }),
    showSpreads: readViewOption('showSpreads', false),
    setShowSpreads: (show) => {
      writeViewOption('showSpreads', show);
      set({ showSpreads: show });
    },

    setSlotZoomPan: (pageIndex, slotId, zoom, panX, panY) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page) return state;
        const current = page.content.find((c) => c.slotId === slotId);
        if (current?.type !== 'image') return state;
        const { cropX: _x, cropY: _y, ...rest } = current;
        const next: ImageSlotContent = { ...rest, ...framingContent({ zoom, panX, panY }) };
        if (JSON.stringify(framingFields(next)) === JSON.stringify(framingFields(current))) return state;
        // a continuous gesture (dragging, wheel, held key) is one undo step
        pushHistoryCoalesced(state.project, `zoompan:${page.id}:${slotId}`);
        const content = page.content.map((c) =>
          c.slotId === slotId && c.type === 'image' ? next : c,
        );
        return {
          project: { ...setPageAt(state.project, pageIndex, { ...page, content }), updatedAt: new Date() },
        };
      }),

    setSlotImageEdits: (pageIndex, slotId, edits) => get().setSlotsImageEdits(pageIndex, [{ slotId, edits }]),

    setSlotsImageEdits: (pageIndex, changes) =>
      set((state) => {
        if (!state.project) return state;
        const page = getPageAt(state.project, pageIndex);
        if (!page) return state;
        let changed = false;
        const content = page.content.map((c) => {
          const change = changes.find((ch) => ch.slotId === c.slotId);
          if (!change || c.type !== 'image') return c;
          const next = applyImageEdits(c, change.edits);
          if (JSON.stringify(next) === JSON.stringify(c)) return c;
          changed = true;
          return next;
        });
        if (!changed) return state;
        // one undo step for all slots
        pushHistory(state.project);
        return { project: { ...setPageAt(state.project, pageIndex, { ...page, content }), updatedAt: new Date() } };
      }),

    // Undo/Redo
    undo: () =>
      set((state) => {
        if (history.past.length === 0 || !state.project) return state;
        history.future.push(structuredClone(state.project));
        return historyStep({ ...state, project: state.project }, history.past.pop()!);
      }),

    redo: () =>
      set((state) => {
        if (history.future.length === 0 || !state.project) return state;
        history.past.push(structuredClone(state.project));
        return historyStep({ ...state, project: state.project }, history.future.pop()!);
      }),

    canUndo: () => history.past.length > 0,
    canRedo: () => history.future.length > 0,

    // Export
    exportSettings: NEW_PROJECT_EXPORT_SETTINGS,
    // Stored with the project (no undo step), so the preset survives a reload
    setExportSettings: (settings) =>
      set((state) => {
        const exportSettings = { ...state.exportSettings, ...settings };
        return {
          exportSettings,
          project: state.project ? { ...state.project, exportSettings, updatedAt: new Date() } : state.project,
        };
      }),

    ignoreIssues: (keys) =>
      set((state) => {
        if (!state.project || keys.length === 0) return state;
        const ignoredIssues = [...new Set([...(state.project.ignoredIssues ?? []), ...keys])];
        return { project: { ...state.project, ignoredIssues, updatedAt: new Date() } };
      }),

    restoreIgnoredIssues: () =>
      set((state) => {
        if (!state.project?.ignoredIssues) return state;
        const { ignoredIssues: _ignored, ...project } = state.project;
        return { project: { ...project, updatedAt: new Date() } };
      }),
  })),
);

// ============================================
// Sync (stages 3 and 4)
// ============================================

/**
 * Put a value overwritten by a sync merge back („Zurückholen“): a normal, undoable edit.
 */
export function restoreProjectFromSync(project: BookProject): void {
  const current = useAppStore.getState().project;
  if (!current || current.id !== project.id) return;
  pushHistory(current);
  useAppStore.setState((state) => ({
    project: { ...project, updatedAt: new Date() },
    selectedPageIndex: Math.min(state.selectedPageIndex, Math.max(project.pages.length - 1, 0)),
    exportSettings: { ...NEW_PROJECT_EXPORT_SETTINGS, ...project.exportSettings },
  }));
}

/**
 * Replace the open project with a state from the sync server (fast-forward) or with
 * downloaded originals. Not an undo step; a new server state clears the undo history
 * (its snapshots belong to the old state).
 */
export function replaceProjectFromSync(project: BookProject, options: { keepHistory?: boolean } = {}): void {
  if (!options.keepHistory) {
    history.past = [];
    history.future = [];
  }
  useAppStore.setState((state) => ({
    project,
    selectedPageIndex: Math.min(state.selectedPageIndex, Math.max(project.pages.length - 1, 0)),
    exportSettings: { ...NEW_PROJECT_EXPORT_SETTINGS, ...project.exportSettings },
  }));
}

// ============================================
// Derived page templates
// ============================================

function updatePageTemplates() {
  const state = useAppStore.getState();
  const pageTemplates = availablePageTemplates(state.builtInPageTemplates, state.project, state.customTemplates);
  const prev = state.pageTemplates;
  if (pageTemplates.length === prev.length && pageTemplates.every((t, i) => t === prev[i])) return;
  useAppStore.setState({ pageTemplates });
}

function updateBookTemplates() {
  const state = useAppStore.getState();
  const bookTemplates = availableBookTemplates(state.builtInBookTemplates, state.customBookTemplates);
  const prev = state.bookTemplates;
  if (bookTemplates.length === prev.length && bookTemplates.every((t, i) => t === prev[i])) return;
  useAppStore.setState({ bookTemplates });
}

useAppStore.subscribe((state) => state.builtInBookTemplates, updateBookTemplates);
useAppStore.subscribe((state) => state.customBookTemplates, updateBookTemplates);
updateBookTemplates();

useAppStore.subscribe((state) => state.builtInPageTemplates, updatePageTemplates);
useAppStore.subscribe((state) => state.customTemplates, updatePageTemplates);
useAppStore.subscribe((state) => state.project?.templates, updatePageTemplates);
updatePageTemplates();

// ============================================
// Auto-save subscription
// ============================================

useAppStore.subscribe(
  (state) => state.project,
  (project) => {
    if (project) {
      debouncedSave(project);
    }
  },
);
