import { create } from 'zustand';
import type {
  BookProject,
  BookTemplate,
  PageTemplate,
  ProjectImage,
  Page,
  Size,
  ExportSettings,
  SortConfig,
  GroupConfig,
  TextStyle,
} from '@memoryink/core';
import { generateId, DEFAULT_EXPORT_SETTINGS } from '@memoryink/core';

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
}

// ============================================
// Store Types
// ============================================

export type AppStep = 'import' | 'template' | 'edit' | 'export';

export interface AppState {
  // Current step in the workflow
  step: AppStep;
  setStep: (step: AppStep) => void;

  // Templates
  bookTemplates: BookTemplate[];
  pageTemplates: PageTemplate[];
  loadTemplates: (books: BookTemplate[], pages: PageTemplate[]) => void;

  // Current project
  project: BookProject | null;
  createProject: (name: string, bookTemplate: BookTemplate) => void;

  // Images
  addImages: (images: ProjectImage[]) => void;
  removeImage: (imageId: string) => void;

  // Sorting
  sortConfig: SortConfig;
  setSortConfig: (config: SortConfig) => void;
  groupConfig: GroupConfig | null;
  setGroupConfig: (config: GroupConfig | null) => void;

  // Page editing
  selectedPageIndex: number;
  setSelectedPageIndex: (index: number) => void;
  changePageTemplate: (pageIndex: number, templateId: string) => void;
  addPage: (position: number, templateId: string) => void;
  removePage: (index: number) => void;
  movePage: (fromIndex: number, toIndex: number) => void;

  // Slot content
  setSlotImage: (pageIndex: number, slotId: string, imageId: string) => void;
  setSlotText: (pageIndex: number, slotId: string, text: string) => void;
  setSlotZoomPan: (pageIndex: number, slotId: string, zoom: number, panX: number, panY: number) => void;
  setSlotTextStyle: (pageIndex: number, slotId: string, style: Partial<TextStyle>) => void;

  // Active slot (for zoom/pan and text editing)
  activeSlotId: string | null;
  setActiveSlotId: (slotId: string | null) => void;

  // Undo/Redo
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;

  // Export
  exportSettings: ExportSettings;
  setExportSettings: (settings: Partial<ExportSettings>) => void;
}

// ============================================
// Store Implementation
// ============================================

export const useAppStore = create<AppState>((set, get) => ({
  // Step
  step: 'import',
  setStep: (step) => set({ step }),

  // Templates
  bookTemplates: [],
  pageTemplates: [],
  loadTemplates: (books, pages) =>
    set({ bookTemplates: books, pageTemplates: pages }),

  // Project
  project: null,
  createProject: (name, bookTemplate) => {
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
    set({ project, step: 'template' });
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

  removeImage: (imageId) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      return {
        project: {
          ...state.project,
          images: state.project.images.filter((img) => img.id !== imageId),
          updatedAt: new Date(),
        },
      };
    }),

  // Sorting
  sortConfig: { criterion: 'date', direction: 'asc' },
  setSortConfig: (config) => set({ sortConfig: config }),
  groupConfig: null,
  setGroupConfig: (config) => set({ groupConfig: config }),

  // Page editing
  selectedPageIndex: 0,
  setSelectedPageIndex: (index) => set({ selectedPageIndex: index }),

  changePageTemplate: (pageIndex, templateId) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = [...state.project.pages];
      const page = pages[pageIndex];
      if (page) {
        pages[pageIndex] = { ...page, templateId };
      }
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
      };
    }),

  addPage: (position, templateId) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const newPage: Page = {
        id: generateId(),
        templateId,
        content: [],
      };
      const pages = [...state.project.pages];
      pages.splice(position, 0, newPage);
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
      };
    }),

  removePage: (index) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = state.project.pages.filter((_, i) => i !== index);
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
        selectedPageIndex: Math.min(index, pages.length - 1),
      };
    }),

  movePage: (fromIndex, toIndex) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = [...state.project.pages];
      const [page] = pages.splice(fromIndex, 1);
      if (page) {
        pages.splice(toIndex, 0, page);
      }
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
        selectedPageIndex: toIndex,
      };
    }),

  // Slot content
  setSlotImage: (pageIndex, slotId, imageId) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = [...state.project.pages];
      const page = pages[pageIndex];
      if (!page) return state;

      const content = page.content.filter((c) => c.slotId !== slotId);
      content.push({
        slotId,
        type: 'image',
        imageId,
        panX: 0.5,
        panY: 0.5,
        zoom: 1,
      });

      pages[pageIndex] = { ...page, content };

      // Mark image as used
      const images = state.project.images.map((img) =>
        img.id === imageId ? { ...img, used: true } : img
      );

      return {
        project: { ...state.project, pages, images, updatedAt: new Date() },
      };
    }),

  setSlotText: (pageIndex, slotId, text) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = [...state.project.pages];
      const page = pages[pageIndex];
      if (!page) return state;

      const existing = page.content.find((c) => c.slotId === slotId && c.type === 'text');
      const content = page.content.filter((c) => c.slotId !== slotId);
      content.push({
        slotId,
        type: 'text',
        text,
        style: existing?.type === 'text' ? existing.style : undefined,
      });

      pages[pageIndex] = { ...page, content };
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
      };
    }),

  setSlotTextStyle: (pageIndex, slotId, style) =>
    set((state) => {
      if (!state.project) return state;
      pushHistory(state.project);
      const pages = [...state.project.pages];
      const page = pages[pageIndex];
      if (!page) return state;

      const content = page.content.map((c) =>
        c.slotId === slotId && c.type === 'text'
          ? { ...c, style: { ...c.style, ...style } }
          : c
      );

      pages[pageIndex] = { ...page, content };
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
      };
    }),

  // Active slot
  activeSlotId: null,
  setActiveSlotId: (slotId) => set({ activeSlotId: slotId }),

  setSlotZoomPan: (pageIndex, slotId, zoom, panX, panY) =>
    set((state) => {
      if (!state.project) return state;
      // No history push for zoom/pan — too granular (continuous dragging)
      const pages = [...state.project.pages];
      const page = pages[pageIndex];
      if (!page) return state;

      const content = page.content.map((c) =>
        c.slotId === slotId && c.type === 'image'
          ? { ...c, zoom, panX, panY }
          : c
      );

      pages[pageIndex] = { ...page, content };
      return {
        project: { ...state.project, pages, updatedAt: new Date() },
      };
    }),

  // Undo/Redo
  undo: () =>
    set((state) => {
      if (history.past.length === 0 || !state.project) return state;
      history.future.push(structuredClone(state.project));
      const previous = history.past.pop()!;
      return { project: previous };
    }),

  redo: () =>
    set((state) => {
      if (history.future.length === 0 || !state.project) return state;
      history.past.push(structuredClone(state.project));
      const next = history.future.pop()!;
      return { project: next };
    }),

  canUndo: () => history.past.length > 0,
  canRedo: () => history.future.length > 0,

  // Export
  exportSettings: DEFAULT_EXPORT_SETTINGS,
  setExportSettings: (settings) =>
    set((state) => ({
      exportSettings: { ...state.exportSettings, ...settings },
    })),
}));
