import {
  PageTemplate,
  BookTemplate,
  Page,
  ImageSlotContent,
  SlotDefinition,
  ImageMetadata,
  ImageOrientation,
  getImageOrientation,
  generateId,
} from '@memoryink/core';

// ============================================
// Layout Engine Types
// ============================================

export interface LayoutOptions {
  /** Whether to match image orientation to slot preference */
  matchOrientation: boolean;
  /** How to handle extra images that don't fit */
  overflowBehavior: 'add-pages' | 'skip' | 'force-fit';
  /** Maximum pages to generate (0 = unlimited) */
  maxPages: number;
}

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
  matchOrientation: true,
  overflowBehavior: 'add-pages',
  maxPages: 100,
};

export interface LayoutResult {
  pages: Page[];
  usedImages: string[];
  skippedImages: string[];
}

// ============================================
// Template Loading
// ============================================

export interface TemplateRegistry {
  pageTemplates: Map<string, PageTemplate>;
  bookTemplates: Map<string, BookTemplate>;
}

/**
 * Create a template registry from arrays of templates
 */
export function createTemplateRegistry(
  pageTemplates: PageTemplate[],
  bookTemplates: BookTemplate[]
): TemplateRegistry {
  return {
    pageTemplates: new Map(pageTemplates.map((t) => [t.id, t])),
    bookTemplates: new Map(bookTemplates.map((t) => [t.id, t])),
  };
}

// ============================================
// Layout Generation
// ============================================

/**
 * Generate a book layout from images and a book template
 */
export function generateLayout(
  images: ImageMetadata[],
  bookTemplate: BookTemplate,
  registry: TemplateRegistry,
  options: Partial<LayoutOptions> = {}
): LayoutResult {
  const opts = { ...DEFAULT_LAYOUT_OPTIONS, ...options };
  const result: LayoutResult = {
    pages: [],
    usedImages: [],
    skippedImages: [],
  };

  // Create a queue of images, sorted if needed
  const imageQueue = [...images];
  const usedImagePaths = new Set<string>();

  // Generate pages based on the book template's page sequence
  for (const sequenceItem of bookTemplate.pageSequence) {
    const pageTemplate = registry.pageTemplates.get(sequenceItem.templateId);
    if (!pageTemplate) {
      console.warn(`Page template not found: ${sequenceItem.templateId}`);
      continue;
    }

    const repeat =
      sequenceItem.repeat === 'once'
        ? 1
        : sequenceItem.repeat === 'auto'
          ? Infinity
          : sequenceItem.repeat;

    for (let i = 0; i < repeat; i++) {
      if (imageQueue.length === 0) break;
      if (opts.maxPages > 0 && result.pages.length >= opts.maxPages) break;

      const page = generatePage(pageTemplate, imageQueue, usedImagePaths, opts);
      if (page.content.length === 0 && sequenceItem.repeat === 'auto') {
        // No images could be placed, stop this template
        break;
      }

      result.pages.push(page);
    }
  }

  // Mark used and skipped images
  result.usedImages = Array.from(usedImagePaths);
  result.skippedImages = imageQueue.map((img) => img.path);

  return result;
}

/**
 * Generate a single page from a template
 */
export function generatePage(
  template: PageTemplate,
  imageQueue: ImageMetadata[],
  usedImages: Set<string>,
  options: LayoutOptions
): Page {
  const page: Page = {
    id: generateId(),
    templateId: template.id,
    content: [],
  };

  // Get image slots from template
  const imageSlots = template.slots.filter((slot) => slot.type === 'image');

  for (const slot of imageSlots) {
    const image = findBestImage(slot, imageQueue, options);
    if (!image) continue;

    // Remove image from queue and mark as used
    const index = imageQueue.indexOf(image);
    if (index >= 0) {
      imageQueue.splice(index, 1);
    }
    usedImages.add(image.path);

    // Create slot content
    const content: ImageSlotContent = {
      slotId: slot.id,
      type: 'image',
      imageId: image.path, // Using path as ID for now
      fit: slot.imageFit,
      panX: 0.5,
      panY: 0.5,
      zoom: 1,
    };

    page.content.push(content);
  }

  return page;
}

/**
 * Find the best image for a slot based on orientation preference
 */
function findBestImage(
  slot: SlotDefinition,
  images: ImageMetadata[],
  options: LayoutOptions
): ImageMetadata | undefined {
  if (images.length === 0) return undefined;

  if (!options.matchOrientation || !slot.preferredOrientation) {
    // Just return the first available image
    return images[0];
  }

  // Try to find an image matching the preferred orientation
  const preferred = slot.preferredOrientation;
  const slotOrientation = getSlotOrientation(slot);

  // First pass: exact orientation match
  const exactMatch = images.find((img) => {
    const imgOrientation = getImageOrientation(img.width, img.height);
    return imgOrientation === preferred;
  });

  if (exactMatch) return exactMatch;

  // Second pass: match slot aspect ratio
  const aspectMatch = images.find((img) => {
    const imgOrientation = getImageOrientation(img.width, img.height);
    return imgOrientation === slotOrientation;
  });

  if (aspectMatch) return aspectMatch;

  // Fallback: return first image
  return images[0];
}

/**
 * Get the orientation of a slot based on its dimensions
 */
function getSlotOrientation(slot: SlotDefinition): ImageOrientation {
  return getImageOrientation(slot.width, slot.height);
}

// ============================================
// Page Manipulation
// ============================================

/**
 * Replace a page's template while preserving content
 */
export function replacePageTemplate(
  page: Page,
  newTemplate: PageTemplate
): Page {
  const newPage: Page = {
    ...page,
    id: page.id,
    templateId: newTemplate.id,
    content: [],
  };

  // Map old content to new slots by index
  const oldImageContent = page.content.filter(
    (c): c is ImageSlotContent => c.type === 'image'
  );
  const newImageSlots = newTemplate.slots.filter((s) => s.type === 'image');

  for (let i = 0; i < newImageSlots.length && i < oldImageContent.length; i++) {
    const slot = newImageSlots[i];
    const content = oldImageContent[i];
    if (slot && content) {
      newPage.content.push({
        ...content,
        slotId: slot.id,
      });
    }
  }

  return newPage;
}

/**
 * Insert a new page at a specific position
 */
export function insertPage(
  pages: Page[],
  position: number,
  template: PageTemplate
): Page[] {
  const newPage: Page = {
    id: generateId(),
    templateId: template.id,
    content: [],
  };

  const result = [...pages];
  result.splice(position, 0, newPage);
  return result;
}

/**
 * Remove a page at a specific position
 */
export function removePage(pages: Page[], position: number): Page[] {
  const result = [...pages];
  result.splice(position, 1);
  return result;
}

/**
 * Move a page from one position to another
 */
export function movePage(
  pages: Page[],
  fromIndex: number,
  toIndex: number
): Page[] {
  const result = [...pages];
  const [page] = result.splice(fromIndex, 1);
  if (page) {
    result.splice(toIndex, 0, page);
  }
  return result;
}

// ============================================
// Template Matching Utilities
// ============================================

/**
 * Suggest templates based on a set of images
 */
export function suggestTemplates(
  images: ImageMetadata[],
  availableTemplates: PageTemplate[]
): PageTemplate[] {
  // Count orientations
  let landscape = 0;
  let portrait = 0;
  let square = 0;

  for (const img of images) {
    const orientation = getImageOrientation(img.width, img.height);
    if (orientation === 'landscape') landscape++;
    else if (orientation === 'portrait') portrait++;
    else square++;
  }

  // Score templates based on how well they match the image set
  const scored = availableTemplates.map((template) => {
    let score = 0;
    const imageSlots = template.slots.filter((s) => s.type === 'image');

    for (const slot of imageSlots) {
      const pref = slot.preferredOrientation;
      if (pref === 'landscape' && landscape > 0) {
        score += 2;
        landscape--;
      } else if (pref === 'portrait' && portrait > 0) {
        score += 2;
        portrait--;
      } else if (pref === 'square' && square > 0) {
        score += 2;
        square--;
      } else {
        score += 1; // Generic slot
      }
    }

    return { template, score };
  });

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);

  return scored.map((s) => s.template);
}
export * from './book-layout.js';
export * from './distribute.js';
export * from './chapters.js';
