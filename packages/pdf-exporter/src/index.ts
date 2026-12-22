import puppeteer, { type Browser } from 'puppeteer';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BookProject, ExportReport, ExportSettings, Page, PageTemplate } from '@memoryink/core';
import { ImagePreparer } from './images.js';
import { layoutContentPage, type LayoutContext, type RenderPage } from './layout.js';
import { pageSize, renderDocument } from './html.js';
import { fontCssForPages, prepareLocalFonts } from './fonts.js';
import { renderPagesWithPdfkit } from './pdfkit-render.js';
import { runExport, throwIfAborted, type ExportOptions, type ExportPlatform, type RenderedPdf, type TextOverflow } from './export-core.js';
import { fileImageSource, nodeFontSource } from './font-source-node.js';
import { convertToCmyk, ghostscriptVersion, resolveCmykProfile, supportsPdfXLevels } from './ghostscript.js';

export { ExportAbortedError, PreflightError, PROOF_DPI } from './export-core.js';
export type { ExportOptions, ExportStepProgress, TextOverflow } from './export-core.js';
export { escapeHtml, renderDocument, renderPage } from './html.js';
export { layoutContentPage, layoutCover, layoutSpread, resolveImagePath } from './layout.js';
export type { RenderPage, RenderElement } from './layout.js';
export { applyPageBoxes, readPageBoxes, readInfo, readFontNames, readFonts } from './boxes.js';
export type { PdfFontInfo } from './boxes.js';
export { grayNeutralColors, grayNeutralOperators } from './neutral-gray.js';
export {
  ghostscriptVersion,
  resolveCmykProfile,
  effectivePdfXVersion,
  buildPdfXDefinition,
  supportsPdfXLevels,
  parseGsVersion,
  pdfXArgs,
  PDFX_LEVELS_MIN_GS,
  PDFX_LEVELS_MIN_GS_LABEL,
} from './ghostscript.js';
export { ImagePreparer, getOrientedSize } from './images.js';

/** What this server can produce — shown in the export UI */
export interface ExportCapabilities {
  /** Detected Ghostscript version, null if not installed */
  ghostscript: string | null;
  /** CMYK conversion possible (Ghostscript + CMYK profile) */
  cmyk: boolean;
  /** Native PDF/X-4 (Ghostscript ≥ 10.05); otherwise PDF/X-4 falls back to PDF/X-3 */
  pdfx4: boolean;
  /** A real Fogra39 profile is installed (not the generic Ghostscript profile) */
  fogra39: boolean;
}

export async function exportCapabilities(): Promise<ExportCapabilities> {
  const gs = await ghostscriptVersion();
  const profile = gs ? await resolveCmykProfile() : null;
  return {
    ghostscript: gs,
    cmyk: Boolean(gs && profile),
    pdfx4: Boolean(gs && profile && supportsPdfXLevels(gs)),
    fogra39: Boolean(profile && !profile.isFallback),
  };
}
export { bundledFontCss, usedBundledFamilies, prepareLocalFonts } from './fonts.js';

// ============================================
// Types
// ============================================

export interface ExportResult {
  coverPath?: string;
  contentPath?: string;
  /** Proof PDF (settings.proof) — then there are no cover/content files */
  proofPath?: string;
  reportPath: string;
  /** Number of PDF pages written (the cover spread counts as 1) */
  pageCount: number;
  report: ExportReport;
}

// ============================================
// Browser handling
// ============================================

let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = prepareLocalFonts()
      .then((fontConfig) =>
        puppeteer.launch({
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
          // bundled fonts via fontconfig → embedded as TrueType instead of Type3 (fonts.ts)
          ...(fontConfig ? { env: { ...process.env, FONTCONFIG_FILE: fontConfig } } : {}),
        }),
      )
      .then((browser) => {
        browser.on('disconnected', () => {
          browserPromise = null;
        });
        return browser;
      })
      .catch((err) => {
        browserPromise = null;
        throw err;
      });
  }
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  if (browserPromise) {
    const p = browserPromise;
    browserPromise = null;
    try {
      await (await p).close();
    } catch {
      /* already closed */
    }
  }
}

// ============================================
// Rendering
// ============================================

/**
 * Slot texts whose content is taller (or wider) than their box — they are cut off in the PDF.
 * Runs in the page (Chromium); compares the layout size of the inner span with the box.
 */
function measureOverflow(): { page: string; slotId: string }[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-slot]'))
    .filter((box) => {
      const span = box.firstElementChild as HTMLElement | null;
      if (!span) return false;
      return span.offsetHeight > box.clientHeight + 0.5 || span.scrollWidth > box.clientWidth + 0.5;
    })
    .map((box) => ({ page: box.dataset.page ?? '', slotId: box.dataset.slot ?? '' }));
}

/** Which renderer draws the pages: PDFKit (default) or Chromium (MEMORYINK_RENDERER=chrome) */
export type PdfRenderer = 'pdfkit' | 'chrome';

export function pdfRenderer(): PdfRenderer {
  return process.env.MEMORYINK_RENDERER === 'chrome' ? 'chrome' : 'pdfkit';
}

async function renderPdf(pages: RenderPage[], title: string, workDir: string, name: string): Promise<RenderedPdf> {
  return pdfRenderer() === 'pdfkit'
    ? renderPagesWithPdfkit(pages, { title, fonts: nodeFontSource, images: fileImageSource })
    : renderPdfInChromium(pages, title, workDir, name);
}

async function renderPdfInChromium(
  pages: RenderPage[],
  title: string,
  workDir: string,
  name: string,
): Promise<{ pdf: Uint8Array; overflow: TextOverflow[] }> {
  const html = renderDocument(pages, title, await fontCssForPages(pages));
  const htmlPath = path.join(workDir, `${name}.html`);
  await fs.writeFile(htmlPath, html, 'utf-8');

  const browser = await getBrowser();
  const tab = await browser.newPage();
  try {
    // Loaded from a file:// URL so that the prepared local images may be referenced
    await tab.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load', timeout: 5 * 60_000 });
    const broken = await tab.evaluate(async () => {
      await document.fonts.ready;
      return Array.from(document.images)
        .filter((img) => !img.complete || img.naturalWidth === 0)
        .map((img) => img.src);
    });
    if (broken.length > 0) {
      throw new Error(
        `${broken.length} Bild(er) konnten nicht gerendert werden: ${broken.slice(0, 3).join(', ')}`,
      );
    }

    const overflow = (await tab.evaluate(measureOverflow)).map((o) => ({
      page: o.page === 'cover' ? ('cover' as const) : Number(o.page),
      slotId: o.slotId,
    }));

    const { width: mediaWidth, height: mediaHeight } = pageSize(pages[0]!);
    const pdf = await tab.pdf({
      width: `${mediaWidth}mm`,
      height: `${mediaHeight}mm`,
      printBackground: true,
      preferCSSPageSize: true,
      timeout: 10 * 60_000,
    });
    return { pdf, overflow };
  } finally {
    await tab.close().catch(() => {});
  }
}

// ============================================
// Export
// ============================================

/**
 * Export a book project to print-ready PDF files.
 *
 * Produces (depending on `settings.target`):
 *  - `<name>-cover.pdf`   — cover spread (back | spine | front) with bleed/wrap
 *  - `<name>-content.pdf` — all content pages with bleed
 *  - `<name>-report.json` — preflight report
 *
 * Every page carries a TrimBox and BleedBox. With crop marks enabled the media
 * box is enlarged by a slug that holds the marks (outside the bleed).
 */
export async function exportToPdf(
  project: BookProject,
  templates: Map<string, PageTemplate>,
  outputDir: string,
  settings: Partial<ExportSettings> = {},
  options: ExportOptions = {},
): Promise<ExportResult> {
  throwIfAborted(options.signal);
  await fs.mkdir(outputDir, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-export-'));
  const outputPath = (fileName: string) => path.join(outputDir, fileName);
  const platform: ExportPlatform = {
    imagePreparer: (dpi, quality) => new ImagePreparer(workDir, dpi, quality),
    render: (pages, title, name) => renderPdf(pages, title, workDir, name),
    ghostscriptVersion,
    cmykProfile: resolveCmykProfile,
    async convertAndWrite({ pdf, part, fileName, ...convert }) {
      const inputPath = path.join(workDir, `${part}-rgb.pdf`);
      await fs.writeFile(inputPath, pdf);
      await convertToCmyk({ ...convert, inputPath, outputPath: outputPath(fileName), workDir });
    },
    write: (fileName, data) => fs.writeFile(outputPath(fileName), data),
  };
  try {
    const { files, ...result } = await runExport(project, templates, settings, options, platform);
    return {
      ...result,
      ...(files.cover ? { coverPath: outputPath(files.cover) } : {}),
      ...(files.content ? { contentPath: outputPath(files.content) } : {}),
      ...(files.proof ? { proofPath: outputPath(files.proof) } : {}),
      reportPath: outputPath(files.report),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ============================================
// Preview
// ============================================

/**
 * Render a PNG preview of one content page (trim area only, no marks).
 */
export async function generatePreview(
  page: Page,
  template: PageTemplate,
  project: BookProject,
  outputPath: string,
  scale = 1,
): Promise<string> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-preview-'));
  try {
    const ctx: LayoutContext = {
      project,
      templates: new Map([[template.id, template]]),
      preparer: new ImagePreparer(workDir, 150, 85),
      issues: [],
      cropMarks: false,
      minEffectiveDpi: 0,
    };
    const rendered = await layoutContentPage(page, 1, ctx);
    const htmlPath = path.join(workDir, 'preview.html');
    await fs.writeFile(htmlPath, renderDocument([rendered], 'Vorschau', await fontCssForPages([rendered])), 'utf-8');

    const browser = await getBrowser();
    const tab = await browser.newPage();
    try {
      const pxPerMm = 96 / 25.4;
      const g = rendered.geometry;
      await tab.setViewport({
        width: Math.ceil(g.mediaWidth * pxPerMm),
        height: Math.ceil(g.mediaHeight * pxPerMm),
        deviceScaleFactor: scale,
      });
      await tab.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });
      await tab.evaluate(() => document.fonts.ready);
      await tab.screenshot({
        path: outputPath as `${string}.png`,
        type: 'png',
        clip: {
          x: g.trimBox.x * pxPerMm,
          y: g.trimBox.y * pxPerMm,
          width: g.trimBox.width * pxPerMm,
          height: g.trimBox.height * pxPerMm,
        },
      });
      return outputPath;
    } finally {
      await tab.close().catch(() => {});
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
