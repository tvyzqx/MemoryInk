import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { BookProject, Page, PageTemplate, ExportSettings } from '@memoryink/core';

// ============================================
// Mock puppeteer before importing the module
// ============================================

vi.mock('puppeteer', () => {
  const mockPage = {
    setContent: vi.fn().mockResolvedValue(undefined),
    pdf: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(undefined),
    setViewport: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };

  const mockBrowser = {
    newPage: vi.fn().mockResolvedValue(mockPage),
    close: vi.fn().mockResolvedValue(undefined),
  };

  return {
    default: {
      launch: vi.fn().mockResolvedValue(mockBrowser),
    },
  };
});

// Mock fs to avoid file system access
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

// ============================================
// Import after mocks are set up
// ============================================

const { exportToPdf, closeBrowser } = await import('./index.js');

// ============================================
// Test Fixtures
// ============================================

const pageTemplate: PageTemplate = {
  id: 'single',
  name: 'Single',
  category: 'basic',
  background: '#ffffff',
  slots: [
    {
      id: 's1',
      type: 'image',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      imageFit: 'cover',
    },
  ],
};

const coverPage: Page = {
  id: 'cover',
  templateId: 'single',
  content: [
    {
      slotId: 's1',
      type: 'image',
      imageId: '/photos/cover.jpg',
      fit: 'cover',
      panX: 0.5,
      panY: 0.5,
      zoom: 1,
    },
  ],
};

const contentPage: Page = {
  id: 'page1',
  templateId: 'single',
  content: [
    {
      slotId: 's1',
      type: 'image',
      imageId: '/photos/page1.jpg',
      fit: 'cover',
      panX: 0.5,
      panY: 0.5,
      zoom: 1,
    },
  ],
};

const project: BookProject = {
  id: 'proj1',
  name: 'My Photo Book',
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-02'),
  bookTemplateId: 'basic',
  size: { width: 210, height: 297, unit: 'mm' },
  bleed: 3,
  cover: coverPage,
  pages: [contentPage],
  images: [],
  fonts: [],
};

const templates = new Map([[pageTemplate.id, pageTemplate]]);

// ============================================
// exportToPdf
// ============================================

describe('exportToPdf', () => {
  afterEach(async () => {
    await closeBrowser();
  });

  it('exports cover when target is "cover"', async () => {
    const result = await exportToPdf(project, templates, '/tmp/output', {
      target: 'cover',
    });

    expect(result.coverPath).toContain('My Photo Book-cover.pdf');
    expect(result.contentPath).toBeUndefined();
    expect(result.pageCount).toBe(1);
  });

  it('exports content when target is "content"', async () => {
    const result = await exportToPdf(project, templates, '/tmp/output', {
      target: 'content',
    });

    expect(result.contentPath).toContain('My Photo Book-content.pdf');
    expect(result.coverPath).toBeUndefined();
    expect(result.pageCount).toBe(1);
  });

  it('exports both when target is "all"', async () => {
    const result = await exportToPdf(project, templates, '/tmp/output', {
      target: 'all',
    });

    expect(result.coverPath).toBeDefined();
    expect(result.contentPath).toBeDefined();
    expect(result.pageCount).toBe(2); // 1 cover + 1 content page
  });

  it('uses default export settings when none provided', async () => {
    const result = await exportToPdf(project, templates, '/tmp/output');
    // Default target is 'all' → both paths should be set
    expect(result.coverPath).toBeDefined();
    expect(result.contentPath).toBeDefined();
  });

  it('includes project name in output file names', async () => {
    const result = await exportToPdf(project, templates, '/tmp/output', {
      target: 'all',
    });
    expect(result.coverPath).toContain('My Photo Book');
    expect(result.contentPath).toContain('My Photo Book');
  });

  it('counts multiple content pages correctly', async () => {
    const multiPageProject: BookProject = {
      ...project,
      pages: [contentPage, contentPage, contentPage],
    };
    const result = await exportToPdf(multiPageProject, templates, '/tmp/output', {
      target: 'content',
    });
    expect(result.pageCount).toBe(3);
  });
});

// ============================================
// closeBrowser
// ============================================

describe('closeBrowser', () => {
  it('can be called multiple times without error', async () => {
    await expect(closeBrowser()).resolves.toBeUndefined();
    await expect(closeBrowser()).resolves.toBeUndefined();
  });
});
