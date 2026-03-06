import { describe, it, expect } from 'vitest';
import {
  createTemplateRegistry,
  generateLayout,
  generatePage,
  replacePageTemplate,
  insertPage,
  removePage,
  movePage,
  suggestTemplates,
  DEFAULT_LAYOUT_OPTIONS,
} from './index.js';
import type {
  PageTemplate,
  BookTemplate,
  ImageMetadata,
  Page,
} from '@memoryink/core';

// ============================================
// Test Fixtures
// ============================================

function makeImage(filename: string, width = 1920, height = 1080): ImageMetadata {
  return {
    filename,
    path: `/photos/${filename}`,
    width,
    height,
    fileSize: 2_000_000,
    mimeType: 'image/jpeg',
    exif: {},
  };
}

const singleSlotTemplate: PageTemplate = {
  id: 'single',
  name: 'Single',
  category: 'basic',
  slots: [
    { id: 's1', type: 'image', x: 0, y: 0, width: 100, height: 100, preferredOrientation: 'landscape' },
  ],
};

const twoSlotTemplate: PageTemplate = {
  id: 'two-up',
  name: 'Two Up',
  category: 'basic',
  slots: [
    { id: 's1', type: 'image', x: 0, y: 0, width: 50, height: 100, preferredOrientation: 'portrait' },
    { id: 's2', type: 'image', x: 50, y: 0, width: 50, height: 100, preferredOrientation: 'portrait' },
  ],
};

const textOnlyTemplate: PageTemplate = {
  id: 'text-only',
  name: 'Text',
  category: 'text',
  slots: [
    { id: 't1', type: 'text', x: 10, y: 10, width: 80, height: 80 },
  ],
};

const bookTemplate: BookTemplate = {
  id: 'basic-book',
  name: 'Basic',
  category: 'basic',
  defaultSize: { width: 210, height: 297, unit: 'mm' },
  bleed: 3,
  coverTemplateId: 'single',
  pageSequence: [
    { templateId: 'single', repeat: 'auto' },
  ],
};

// ============================================
// createTemplateRegistry
// ============================================

describe('createTemplateRegistry', () => {
  it('creates a registry with page templates indexed by id', () => {
    const registry = createTemplateRegistry([singleSlotTemplate, twoSlotTemplate], []);
    expect(registry.pageTemplates.get('single')).toBe(singleSlotTemplate);
    expect(registry.pageTemplates.get('two-up')).toBe(twoSlotTemplate);
  });

  it('creates a registry with book templates indexed by id', () => {
    const registry = createTemplateRegistry([], [bookTemplate]);
    expect(registry.bookTemplates.get('basic-book')).toBe(bookTemplate);
  });

  it('handles empty arrays', () => {
    const registry = createTemplateRegistry([], []);
    expect(registry.pageTemplates.size).toBe(0);
    expect(registry.bookTemplates.size).toBe(0);
  });
});

// ============================================
// generatePage
// ============================================

describe('generatePage', () => {
  it('assigns images to image slots', () => {
    const images = [makeImage('a.jpg'), makeImage('b.jpg')];
    const queue = [...images];
    const used = new Set<string>();
    const page = generatePage(singleSlotTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);

    expect(page.templateId).toBe('single');
    expect(page.content).toHaveLength(1);
    expect(page.content[0]!.type).toBe('image');
  });

  it('removes used images from the queue', () => {
    const images = [makeImage('a.jpg'), makeImage('b.jpg')];
    const queue = [...images];
    const used = new Set<string>();
    generatePage(singleSlotTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);

    expect(queue).toHaveLength(1);
    expect(queue[0]!.filename).toBe('b.jpg');
  });

  it('fills all image slots if enough images are available', () => {
    const images = [makeImage('a.jpg'), makeImage('b.jpg'), makeImage('c.jpg')];
    const queue = [...images];
    const used = new Set<string>();
    const page = generatePage(twoSlotTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);

    expect(page.content).toHaveLength(2);
  });

  it('skips text slots (no content added for them)', () => {
    const queue = [makeImage('a.jpg')];
    const used = new Set<string>();
    const page = generatePage(textOnlyTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);

    expect(page.content).toHaveLength(0);
    expect(queue).toHaveLength(1); // image not consumed
  });

  it('returns page with generated id', () => {
    const queue = [makeImage('a.jpg')];
    const used = new Set<string>();
    const page = generatePage(singleSlotTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);
    expect(page.id).toBeTruthy();
  });

  it('prefers landscape images for landscape slots', () => {
    const portrait = makeImage('portrait.jpg', 1080, 1920);
    const landscape = makeImage('landscape.jpg', 1920, 1080);
    const queue = [portrait, landscape]; // portrait first
    const used = new Set<string>();
    const page = generatePage(singleSlotTemplate, queue, used, DEFAULT_LAYOUT_OPTIONS);

    // landscape slot prefers landscape → should pick landscape.jpg
    const content = page.content[0] as { imageId: string };
    expect(content.imageId).toContain('landscape.jpg');
  });
});

// ============================================
// generateLayout
// ============================================

describe('generateLayout', () => {
  const registry = createTemplateRegistry(
    [singleSlotTemplate, twoSlotTemplate],
    [bookTemplate]
  );

  it('distributes images across pages', () => {
    const images = [
      makeImage('a.jpg'), makeImage('b.jpg'), makeImage('c.jpg'),
    ];
    const result = generateLayout(images, bookTemplate, registry);

    expect(result.pages.length).toBeGreaterThan(0);
    expect(result.usedImages.length).toBe(3);
    expect(result.skippedImages).toHaveLength(0);
  });

  it('marks unused images as skipped', () => {
    const emptyBook: BookTemplate = {
      ...bookTemplate,
      pageSequence: [{ templateId: 'single', repeat: 1 }],
    };
    const images = [makeImage('a.jpg'), makeImage('b.jpg'), makeImage('c.jpg')];
    const result = generateLayout(images, emptyBook, registry);

    expect(result.usedImages).toHaveLength(1);
    expect(result.skippedImages).toHaveLength(2);
  });

  it('respects maxPages option', () => {
    const images = Array.from({ length: 10 }, (_, i) => makeImage(`img${i}.jpg`));
    const result = generateLayout(images, bookTemplate, registry, { maxPages: 3 });
    expect(result.pages.length).toBeLessThanOrEqual(3);
  });

  it('returns empty pages for empty image list', () => {
    const result = generateLayout([], bookTemplate, registry);
    expect(result.pages).toHaveLength(0);
    expect(result.usedImages).toHaveLength(0);
  });

  it('warns and skips unknown template ids', () => {
    const badBook: BookTemplate = {
      ...bookTemplate,
      pageSequence: [{ templateId: 'nonexistent', repeat: 1 }],
    };
    const images = [makeImage('a.jpg')];
    const result = generateLayout(images, badBook, registry);
    expect(result.pages).toHaveLength(0);
    expect(result.skippedImages).toHaveLength(1);
  });
});

// ============================================
// replacePageTemplate
// ============================================

describe('replacePageTemplate', () => {
  it('replaces templateId', () => {
    const page: Page = {
      id: 'p1',
      templateId: 'single',
      content: [{ slotId: 's1', type: 'image', imageId: '/a.jpg' }],
    };
    const result = replacePageTemplate(page, twoSlotTemplate);
    expect(result.templateId).toBe('two-up');
  });

  it('preserves page id', () => {
    const page: Page = { id: 'p1', templateId: 'single', content: [] };
    const result = replacePageTemplate(page, twoSlotTemplate);
    expect(result.id).toBe('p1');
  });

  it('remaps content to new slot ids by index', () => {
    const page: Page = {
      id: 'p1',
      templateId: 'two-up',
      content: [
        { slotId: 's1', type: 'image', imageId: '/a.jpg' },
        { slotId: 's2', type: 'image', imageId: '/b.jpg' },
      ],
    };
    // Replace with single-slot template (only 1 image slot)
    const result = replacePageTemplate(page, singleSlotTemplate);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.slotId).toBe('s1');
  });
});

// ============================================
// insertPage
// ============================================

describe('insertPage', () => {
  const existingPages: Page[] = [
    { id: 'p1', templateId: 'single', content: [] },
    { id: 'p2', templateId: 'single', content: [] },
  ];

  it('inserts a page at position 0', () => {
    const result = insertPage(existingPages, 0, singleSlotTemplate);
    expect(result).toHaveLength(3);
    expect(result[0]!.templateId).toBe('single');
    expect(result[1]!.id).toBe('p1');
  });

  it('inserts at end', () => {
    const result = insertPage(existingPages, 2, twoSlotTemplate);
    expect(result).toHaveLength(3);
    expect(result[2]!.templateId).toBe('two-up');
  });

  it('does not mutate the original array', () => {
    insertPage(existingPages, 0, singleSlotTemplate);
    expect(existingPages).toHaveLength(2);
  });

  it('gives new page a unique id', () => {
    const result = insertPage(existingPages, 0, singleSlotTemplate);
    const newPage = result[0]!;
    expect(newPage.id).not.toBe('p1');
    expect(newPage.id).not.toBe('p2');
  });
});

// ============================================
// removePage
// ============================================

describe('removePage', () => {
  const pages: Page[] = [
    { id: 'p1', templateId: 'single', content: [] },
    { id: 'p2', templateId: 'single', content: [] },
    { id: 'p3', templateId: 'single', content: [] },
  ];

  it('removes page at given index', () => {
    const result = removePage(pages, 1);
    expect(result).toHaveLength(2);
    expect(result.map((p) => p.id)).toEqual(['p1', 'p3']);
  });

  it('removes first page', () => {
    const result = removePage(pages, 0);
    expect(result[0]!.id).toBe('p2');
  });

  it('removes last page', () => {
    const result = removePage(pages, 2);
    expect(result[result.length - 1]!.id).toBe('p2');
  });

  it('does not mutate the original array', () => {
    removePage(pages, 0);
    expect(pages).toHaveLength(3);
  });
});

// ============================================
// movePage
// ============================================

describe('movePage', () => {
  const pages: Page[] = [
    { id: 'p1', templateId: 'single', content: [] },
    { id: 'p2', templateId: 'single', content: [] },
    { id: 'p3', templateId: 'single', content: [] },
  ];

  it('moves page forward', () => {
    const result = movePage(pages, 0, 2);
    expect(result.map((p) => p.id)).toEqual(['p2', 'p3', 'p1']);
  });

  it('moves page backward', () => {
    const result = movePage(pages, 2, 0);
    expect(result.map((p) => p.id)).toEqual(['p3', 'p1', 'p2']);
  });

  it('same position returns same order', () => {
    const result = movePage(pages, 1, 1);
    expect(result.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('does not mutate the original array', () => {
    movePage(pages, 0, 2);
    expect(pages[0]!.id).toBe('p1');
  });
});

// ============================================
// suggestTemplates
// ============================================

const twoLandscapeTemplate: PageTemplate = {
  id: 'two-landscape',
  name: 'Two Landscape',
  category: 'basic',
  slots: [
    { id: 's1', type: 'image', x: 0, y: 0, width: 100, height: 50, preferredOrientation: 'landscape' },
    { id: 's2', type: 'image', x: 0, y: 50, width: 100, height: 50, preferredOrientation: 'landscape' },
  ],
};

describe('suggestTemplates', () => {
  it('ranks templates matching image orientations higher', () => {
    // Two landscape images → two-landscape template (score 4) beats two-up portrait template (score 2)
    const images = [makeImage('a.jpg', 1920, 1080), makeImage('b.jpg', 1920, 1080)];
    const suggestions = suggestTemplates(images, [twoSlotTemplate, twoLandscapeTemplate]);

    // twoLandscapeTemplate has 2 landscape slots → score 4
    // twoSlotTemplate has 2 portrait slots → score 2 (generic fallback)
    expect(suggestions[0]!.id).toBe('two-landscape');
  });

  it('returns all templates', () => {
    const images = [makeImage('a.jpg')];
    const suggestions = suggestTemplates(images, [singleSlotTemplate, twoSlotTemplate]);
    expect(suggestions).toHaveLength(2);
  });

  it('handles empty image list', () => {
    const suggestions = suggestTemplates([], [singleSlotTemplate]);
    expect(suggestions).toHaveLength(1);
  });

  it('handles empty template list', () => {
    const suggestions = suggestTemplates([makeImage('a.jpg')], []);
    expect(suggestions).toHaveLength(0);
  });
});
