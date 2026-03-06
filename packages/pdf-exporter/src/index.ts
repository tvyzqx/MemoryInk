import puppeteer, { Browser, Page as PuppeteerPage } from 'puppeteer';
import {
  BookProject,
  Page,
  PageTemplate,
  ExportSettings,
  DEFAULT_EXPORT_SETTINGS,
  convertUnit,
  Size,
  SlotDefinition,
  ImageSlotContent,
  TextSlotContent,
} from '@memoryink/core';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  generateColorProfileCss,
  prepareImagesForCmyk,
  cleanupCmykTempFiles,
} from './cmyk.js';
import { applyPdfXInPlace, type PdfXVersion, type PdfXOptions } from './pdfx.js';

export { convertImageToCmyk, isCmykSupported } from './cmyk.js';
export { applyPdfXMetadata, applyPdfXInPlace, type PdfXVersion, type PdfXOptions } from './pdfx.js';

// ============================================
// PDF Exporter Types
// ============================================

export interface ExportResult {
  coverPath?: string;
  contentPath?: string;
  allPath?: string;
  pageCount: number;
}

// ============================================
// HTML Generation for PDF
// ============================================

/**
 * Generate HTML for a single page
 */
function generatePageHtml(
  page: Page,
  template: PageTemplate,
  project: BookProject,
  settings: ExportSettings
): string {
  const size = project.size;
  const bleed = project.bleed;
  const widthMm = convertUnit(size.width, size.unit, 'mm');
  const heightMm = convertUnit(size.height, size.unit, 'mm');

  // Page dimensions including bleed
  const totalWidth = widthMm + bleed * 2;
  const totalHeight = heightMm + bleed * 2;

  // Generate slot HTML
  const slotsHtml = template.slots
    .map((slot) => {
      const content = page.content.find((c) => c.slotId === slot.id);
      return generateSlotHtml(slot, content, project, bleed);
    })
    .join('\n');

  return `
    <div class="page" style="
      width: ${totalWidth}mm;
      height: ${totalHeight}mm;
      position: relative;
      overflow: hidden;
      background: ${template.background ?? '#ffffff'};
    ">
      <!-- Bleed area indicator (for debugging) -->
      <div class="safe-area" style="
        position: absolute;
        left: ${bleed}mm;
        top: ${bleed}mm;
        width: ${widthMm}mm;
        height: ${heightMm}mm;
        pointer-events: none;
      "></div>

      <!-- Content -->
      ${slotsHtml}

      ${settings.includeCropMarks ? generateCropMarks(totalWidth, totalHeight, bleed) : ''}
    </div>
  `;
}

/**
 * Generate HTML for a slot
 */
function generateSlotHtml(
  slot: SlotDefinition,
  content: Page['content'][number] | undefined,
  project: BookProject,
  bleed: number
): string {
  // Convert percentage-based coordinates to mm (relative to safe area)
  const safeWidth = convertUnit(project.size.width, project.size.unit, 'mm');
  const safeHeight = convertUnit(project.size.height, project.size.unit, 'mm');

  const x = (slot.x / 100) * safeWidth + bleed;
  const y = (slot.y / 100) * safeHeight + bleed;
  const width = (slot.width / 100) * safeWidth;
  const height = (slot.height / 100) * safeHeight;

  const baseStyle = `
    position: absolute;
    left: ${x}mm;
    top: ${y}mm;
    width: ${width}mm;
    height: ${height}mm;
    ${slot.rotation ? `transform: rotate(${slot.rotation}deg);` : ''}
  `;

  if (slot.type === 'image') {
    const imageContent = content as ImageSlotContent | undefined;
    if (!imageContent) {
      return `<div style="${baseStyle} background: #f0f0f0;"></div>`;
    }

    const fit = imageContent.fit ?? slot.imageFit ?? 'cover';
    const panX = (imageContent.panX ?? 0.5) * 100;
    const panY = (imageContent.panY ?? 0.5) * 100;

    return `
      <div style="${baseStyle} overflow: hidden;">
        <img
          src="file://${imageContent.imageId}"
          style="
            width: 100%;
            height: 100%;
            object-fit: ${fit};
            object-position: ${panX}% ${panY}%;
          "
        />
      </div>
    `;
  }

  if (slot.type === 'text') {
    const textContent = content as TextSlotContent | undefined;
    const style = { ...slot.textStyle, ...textContent?.style };

    return `
      <div style="
        ${baseStyle}
        font-family: ${style.fontFamily ?? 'sans-serif'};
        font-size: ${style.fontSize ?? 12}pt;
        font-weight: ${style.fontWeight ?? 'normal'};
        font-style: ${style.fontStyle ?? 'normal'};
        color: ${style.color ?? '#000000'};
        text-align: ${style.align ?? 'left'};
        line-height: ${style.lineHeight ?? 1.4};
        display: flex;
        align-items: ${style.verticalAlign === 'bottom' ? 'flex-end' : style.verticalAlign === 'middle' ? 'center' : 'flex-start'};
      ">
        <span>${textContent?.text ?? ''}</span>
      </div>
    `;
  }

  return '';
}

/**
 * Generate crop marks for print
 */
function generateCropMarks(
  totalWidth: number,
  totalHeight: number,
  bleed: number
): string {
  const markLength = 5;
  const markOffset = 2;
  const strokeStyle = 'stroke: black; stroke-width: 0.25mm;';

  return `
    <svg class="crop-marks" style="
      position: absolute;
      top: 0;
      left: 0;
      width: ${totalWidth}mm;
      height: ${totalHeight}mm;
      pointer-events: none;
    ">
      <!-- Top-left -->
      <line x1="${bleed - markOffset}mm" y1="${bleed}mm"
            x2="${bleed - markOffset - markLength}mm" y2="${bleed}mm"
            style="${strokeStyle}" />
      <line x1="${bleed}mm" y1="${bleed - markOffset}mm"
            x2="${bleed}mm" y2="${bleed - markOffset - markLength}mm"
            style="${strokeStyle}" />

      <!-- Top-right -->
      <line x1="${totalWidth - bleed + markOffset}mm" y1="${bleed}mm"
            x2="${totalWidth - bleed + markOffset + markLength}mm" y2="${bleed}mm"
            style="${strokeStyle}" />
      <line x1="${totalWidth - bleed}mm" y1="${bleed - markOffset}mm"
            x2="${totalWidth - bleed}mm" y2="${bleed - markOffset - markLength}mm"
            style="${strokeStyle}" />

      <!-- Bottom-left -->
      <line x1="${bleed - markOffset}mm" y1="${totalHeight - bleed}mm"
            x2="${bleed - markOffset - markLength}mm" y2="${totalHeight - bleed}mm"
            style="${strokeStyle}" />
      <line x1="${bleed}mm" y1="${totalHeight - bleed + markOffset}mm"
            x2="${bleed}mm" y2="${totalHeight - bleed + markOffset + markLength}mm"
            style="${strokeStyle}" />

      <!-- Bottom-right -->
      <line x1="${totalWidth - bleed + markOffset}mm" y1="${totalHeight - bleed}mm"
            x2="${totalWidth - bleed + markOffset + markLength}mm" y2="${totalHeight - bleed}mm"
            style="${strokeStyle}" />
      <line x1="${totalWidth - bleed}mm" y1="${totalHeight - bleed + markOffset}mm"
            x2="${totalWidth - bleed}mm" y2="${totalHeight - bleed + markOffset + markLength}mm"
            style="${strokeStyle}" />
    </svg>
  `;
}

/**
 * Generate full HTML document for export
 */
function generateDocument(
  pages: Page[],
  templates: Map<string, PageTemplate>,
  project: BookProject,
  settings: ExportSettings
): string {
  const pagesHtml = pages
    .map((page) => {
      const template = templates.get(page.templateId);
      if (!template) {
        console.warn(`Template not found: ${page.templateId}`);
        return '';
      }
      return generatePageHtml(page, template, project, settings);
    })
    .join('\n<div class="page-break"></div>\n');

  const widthMm = convertUnit(project.size.width, project.size.unit, 'mm');
  const heightMm = convertUnit(project.size.height, project.size.unit, 'mm');
  const totalWidth = widthMm + project.bleed * 2;
  const totalHeight = heightMm + project.bleed * 2;

  const colorProfileCss = generateColorProfileCss(settings.colorProfile);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <style>
        ${colorProfileCss}
        @page {
          size: ${totalWidth}mm ${totalHeight}mm;
          margin: 0;
        }

        * {
          box-sizing: border-box;
          margin: 0;
          padding: 0;
        }

        body {
          margin: 0;
          padding: 0;
        }

        .page {
          page-break-after: always;
        }

        .page:last-child {
          page-break-after: avoid;
        }

        .page-break {
          page-break-after: always;
          height: 0;
        }

        img {
          display: block;
        }
      </style>
    </head>
    <body>
      ${pagesHtml}
    </body>
    </html>
  `;
}

// ============================================
// PDF Export Functions
// ============================================

let browserInstance: Browser | null = null;

/**
 * Get or create a browser instance
 */
async function getBrowser(): Promise<Browser> {
  if (!browserInstance) {
    browserInstance = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
  }
  return browserInstance;
}

/**
 * Close the browser instance
 */
export async function closeBrowser(): Promise<void> {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
  }
}

/**
 * Export a book project to PDF
 */
export async function exportToPdf(
  project: BookProject,
  templates: Map<string, PageTemplate>,
  outputDir: string,
  settings: Partial<ExportSettings> = {}
): Promise<ExportResult> {
  const opts = { ...DEFAULT_EXPORT_SETTINGS, ...settings };
  const result: ExportResult = { pageCount: 0 };

  await fs.mkdir(outputDir, { recursive: true });

  // Pre-process images for CMYK if needed
  let cmykMap = new Map<string, string>();
  let cmykTmpDirs: string[] = [];

  if (opts.colorProfile === 'CMYK') {
    const allImagePaths = [
      ...extractImagePaths(project.cover, project),
      ...project.pages.flatMap((p) => extractImagePaths(p, project)),
    ];
    const uniquePaths = [...new Set(allImagePaths)];
    const { converted, tmpDirs } = await prepareImagesForCmyk(uniquePaths, opts.quality);
    cmykMap = converted;
    cmykTmpDirs = tmpDirs;
  }

  // Apply CMYK image substitutions to project
  const processedProject = cmykMap.size > 0
    ? substituteImagePaths(project, cmykMap)
    : project;

  const browser = await getBrowser();

  try {
    // Build PDF/X options from export settings
    const pdfxOpts: PdfXOptions | null =
      opts.pdfXConformance && opts.pdfXConformance !== 'none'
        ? {
            version: opts.pdfXConformance as PdfXVersion,
            outputConditionIdentifier: opts.outputConditionIdentifier ?? 'FOGRA39',
          }
        : null;

    // Export cover if needed
    if (opts.target === 'cover' || opts.target === 'all') {
      const coverHtml = generateDocument([processedProject.cover], templates, processedProject, opts);
      const coverPath = path.join(outputDir, `${project.name}-cover.pdf`);
      await exportHtmlToPdf(browser, coverHtml, coverPath, project.size, project.bleed);
      if (pdfxOpts) {
        await applyPdfXInPlace(coverPath, project.name, pdfxOpts);
      }
      result.coverPath = coverPath;
      result.pageCount += 1;
    }

    // Export content if needed
    if (opts.target === 'content' || opts.target === 'all') {
      const contentHtml = generateDocument(processedProject.pages, templates, processedProject, opts);
      const contentPath = path.join(outputDir, `${project.name}-content.pdf`);
      await exportHtmlToPdf(browser, contentHtml, contentPath, project.size, project.bleed);
      if (pdfxOpts) {
        await applyPdfXInPlace(contentPath, project.name, pdfxOpts);
      }
      result.contentPath = contentPath;
      result.pageCount += project.pages.length;
    }
  } finally {
    await cleanupCmykTempFiles(cmykTmpDirs);
  }

  return result;
}

/**
 * Extract all local image paths referenced in a page.
 */
function extractImagePaths(page: Page, project: BookProject): string[] {
  return page.content
    .filter((c): c is ImageSlotContent => c.type === 'image')
    .map((c) => {
      const img = project.images.find((i) => i.id === c.imageId);
      return img?.metadata.path ?? c.imageId;
    })
    .filter((p) => p.startsWith('/') || p.startsWith('file://'));
}

/**
 * Return a shallow copy of the project with image paths substituted.
 */
function substituteImagePaths(
  project: BookProject,
  pathMap: Map<string, string>
): BookProject {
  const substituteContent = (content: Page['content']): Page['content'] =>
    content.map((c) => {
      if (c.type !== 'image') return c;
      const ic = c as ImageSlotContent;
      const newPath = pathMap.get(ic.imageId);
      return newPath ? { ...ic, imageId: newPath } : ic;
    });

  const substitutePage = (page: Page): Page => ({
    ...page,
    content: substituteContent(page.content),
  });

  return {
    ...project,
    cover: substitutePage(project.cover),
    pages: project.pages.map(substitutePage),
  };
}

/**
 * Export HTML to PDF using Puppeteer
 */
async function exportHtmlToPdf(
  browser: Browser,
  html: string,
  outputPath: string,
  size: Size,
  bleed: number
): Promise<void> {
  const page = await browser.newPage();

  try {
    await page.setContent(html, { waitUntil: 'networkidle0' });

    const widthMm = convertUnit(size.width, size.unit, 'mm');
    const heightMm = convertUnit(size.height, size.unit, 'mm');

    await page.pdf({
      path: outputPath,
      width: `${widthMm + bleed * 2}mm`,
      height: `${heightMm + bleed * 2}mm`,
      printBackground: true,
      preferCSSPageSize: true,
    });
  } finally {
    await page.close();
  }
}

/**
 * Generate a preview image of a page
 */
export async function generatePreview(
  page: Page,
  template: PageTemplate,
  project: BookProject,
  outputPath: string,
  scale = 1
): Promise<string> {
  const browser = await getBrowser();
  const browserPage = await browser.newPage();

  try {
    const settings: ExportSettings = {
      ...DEFAULT_EXPORT_SETTINGS,
      includeCropMarks: false,
      includeBleedMarks: false,
    };

    const html = generateDocument([page], new Map([[template.id, template]]), project, settings);
    await browserPage.setContent(html, { waitUntil: 'networkidle0' });

    const widthMm = convertUnit(project.size.width, project.size.unit, 'mm');
    const heightMm = convertUnit(project.size.height, project.size.unit, 'mm');
    const widthPx = convertUnit(widthMm + project.bleed * 2, 'mm', 'px', 96) * scale;
    const heightPx = convertUnit(heightMm + project.bleed * 2, 'mm', 'px', 96) * scale;

    await browserPage.setViewport({
      width: Math.ceil(widthPx),
      height: Math.ceil(heightPx),
      deviceScaleFactor: 2,
    });

    await browserPage.screenshot({
      path: outputPath,
      type: 'png',
    });

    return outputPath;
  } finally {
    await browserPage.close();
  }
}
