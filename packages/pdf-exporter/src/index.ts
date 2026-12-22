import puppeteer, { type Browser } from 'puppeteer';
import { PDFDocument } from 'pdf-lib';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_EXPORT_SETTINGS,
  coverSpecFor,
  PRINT_SERVICE_PRESETS,
  preflightProject,
  sanitizeFilename,
  sizeToMm,
  type BookProject,
  type ExportReport,
  type ExportSettings,
  type Page,
  type PageGeometry,
  type PageTemplate,
  type PreflightIssue,
  MIN_RECOMMENDED_DPI,
  allSpreads,
  effectiveMargins,
  firstPageSide,
  type Spread,
} from '@memoryink/core';
import { ImagePreparer } from './images.js';
import { layoutContentPage, layoutCover, layoutSpread, type LayoutContext, type RenderPage } from './layout.js';
import { pageSize, renderDocument } from './html.js';
import { applyPageBoxes } from './boxes.js';
import { grayNeutralColors } from './neutral-gray.js';
import { fontCssForPages, prepareLocalFonts } from './fonts.js';
import { renderPagesWithPdfkit, type MissingGlyphs } from './pdfkit-render.js';
import { fileImageSource, nodeFontSource } from './font-source-node.js';
import {
  convertToCmyk,
  effectivePdfXVersion,
  ghostscriptVersion,
  resolveCmykProfile,
  supportsPdfXLevels,
  PDFX_LEVELS_MIN_GS_LABEL,
  type CmykProfile,
} from './ghostscript.js';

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

/** Image resolution of a proof (Korrekturabzug) */
export const PROOF_DPI = 150;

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

export interface ExportOptions {
  /** Do not write PDFs if preflight finds errors (default: false — errors are only reported) */
  failOnErrors?: boolean;
  /** Cancels the export (client went away / pressed „Abbrechen“); throws ExportAbortedError */
  signal?: AbortSignal;
  /** Called when the export enters the next step (for progress displays) */
  onProgress?: (progress: ExportStepProgress) => void;
}

/**
 * Steps of an export: layout of all pages (incl. preflight), then per part rendering in
 * Chromium and — for CMYK/PDF/X — the conversion with Ghostscript (the slow part).
 */
export type ExportStepProgress =
  | { step: 'layout' }
  | { step: 'render'; part: 'cover' | 'content' | 'proof' }
  | { step: 'convert'; part: 'cover' | 'content' };

export class ExportAbortedError extends Error {
  constructor() {
    super('Export abgebrochen.');
    this.name = 'ExportAbortedError';
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ExportAbortedError();
}

export class PreflightError extends Error {
  constructor(public readonly report: ExportReport) {
    super('Preflight hat Fehler gefunden — Export abgebrochen.');
    this.name = 'PreflightError';
  }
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

/** A slot text that does not fit its box (measured in Chromium) */
export interface TextOverflow {
  page: number | 'cover';
  slotId: string;
}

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

async function renderPdf(
  pages: RenderPage[],
  title: string,
  workDir: string,
  name: string,
  missing?: MissingGlyphs[],
): Promise<{ pdf: Uint8Array; overflow: TextOverflow[] }> {
  if (pdfRenderer() === 'pdfkit') {
    const rendered = await renderPagesWithPdfkit(pages, { title, fonts: nodeFontSource, images: fileImageSource });
    missing?.push(...rendered.missing);
    return { pdf: rendered.pdf, overflow: rendered.overflow };
  }
  return renderPdfInChromium(pages, title, workDir, name);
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

interface WriteOptions {
  pages: RenderPage[];
  outputPath: string;
  title: string;
  workDir: string;
  name: 'cover' | 'content';
  cmyk: { profile: CmykProfile; pdfx: string | null } | null;
  quality: number;
  /** Collects characters no bundled font has (PDFKit renderer) */
  missing?: MissingGlyphs[];
}

async function writePdf(opts: WriteOptions, onProgress?: ExportOptions['onProgress']): Promise<TextOverflow[]> {
  onProgress?.({ step: 'render', part: opts.name });
  const { pdf: rgb, overflow } = await renderPdf(opts.pages, opts.title, opts.workDir, opts.name, opts.missing);
  const geometries: PageGeometry[] = opts.pages.map((p) => p.geometry);
  const boxed = await applyPageBoxes(rgb, geometries, {
    title: opts.title,
    compatible: opts.cmyk !== null,
  });

  if (!opts.cmyk) {
    await fs.writeFile(opts.outputPath, boxed);
    return overflow;
  }

  // black / gray text and lines: black ink only (see neutral-gray.ts)
  const { pdf: neutral } = await grayNeutralColors(boxed);
  const rgbPath = path.join(opts.workDir, `${opts.name}-rgb.pdf`);
  await fs.writeFile(rgbPath, neutral);
  onProgress?.({ step: 'convert', part: opts.name });
  await convertToCmyk({
    inputPath: rgbPath,
    outputPath: opts.outputPath,
    title: opts.title,
    profile: opts.cmyk.profile,
    pdfxVersion: opts.cmyk.pdfx,
    jpegQuality: opts.quality,
    workDir: opts.workDir,
  });
  return overflow;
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
  let opts: ExportSettings = { ...DEFAULT_EXPORT_SETTINGS, ...stripUndefined(settings) };
  if (opts.proof) {
    // Korrekturabzug: fast and small — spreads as the book shows them, RGB, no marks
    opts = {
      ...opts,
      pageLayout: 'spreads',
      includeCropMarks: false,
      colorProfile: 'sRGB',
      pdfXConformance: 'none',
      format: 'pdf',
      dpi: Math.min(opts.dpi, PROOF_DPI),
      quality: Math.min(opts.quality, 80),
    };
  }
  const preset = opts.printServiceId
    ? PRINT_SERVICE_PRESETS.find((p) => p.id === opts.printServiceId)
    : undefined;

  throwIfAborted(options.signal);
  await fs.mkdir(outputDir, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-export-'));
  const issues: PreflightIssue[] = [];

  try {
    // ---- Colour pipeline -------------------------------------------------
    const wantsPdfX = Boolean(opts.pdfXConformance && opts.pdfXConformance !== 'none');
    const wantsCmyk = opts.colorProfile === 'CMYK' || wantsPdfX;
    let cmyk: WriteOptions['cmyk'] = null;
    let pdfxVersion: string | null = null;

    if (wantsCmyk) {
      const gs = await ghostscriptVersion();
      const profile = gs ? await resolveCmykProfile(opts.outputConditionIdentifier ?? 'FOGRA39') : null;
      if (!gs || !profile) {
        issues.push({
          severity: 'error',
          code: 'COLOR_CONVERSION_UNAVAILABLE',
          message: !gs
            ? 'Ghostscript ist nicht installiert — CMYK/PDF-X ist nicht möglich, es wurde ein RGB-PDF erzeugt.'
            : 'Kein CMYK-ICC-Profil gefunden — es wurde ein RGB-PDF erzeugt.',
        });
      } else {
        if (profile.isFallback) {
          issues.push({
            severity: 'warning',
            code: 'ICC_PROFILE_FALLBACK',
            message: `Kein Fogra39-Profil (ISOcoated_v2_eci.icc) gefunden — es wurde das generische Profil „${path.basename(
              profile.path,
            )}“ verwendet. Für verbindliche Farben MEMORYINK_CMYK_ICC setzen.`,
          });
        }
        if (wantsPdfX) {
          pdfxVersion = effectivePdfXVersion(opts.pdfXConformance, gs);
          if (opts.pdfXConformance === 'PDF/X-4:2010' && pdfxVersion !== 'PDF/X-4:2010') {
            issues.push({
              severity: 'warning',
              code: 'PDFX_VERSION_FALLBACK',
              message:
                `PDF/X-4 benötigt Ghostscript ≥ ${PDFX_LEVELS_MIN_GS_LABEL} — Ghostscript ${gs} schreibt PDF/X nur als PDF 1.3 mit reduzierter Transparenz. Es wurde PDF/X-3:2002 (CMYK) erzeugt, das von nahezu allen Druckereien akzeptiert wird.`,
            });
          }
        }
        cmyk = { profile, pdfx: pdfxVersion };
      }
    }

    // ---- Checks without rendering (margins, binding, fonts, duplicates, page count)
    issues.push(...preflightProject({ project, templates, settings: opts }));

    const ctx: LayoutContext = {
      project,
      templates,
      preparer: new ImagePreparer(workDir, opts.dpi, opts.quality),
      issues,
      cropMarks: opts.includeCropMarks,
      margins: effectiveMargins(project, opts),
      minEffectiveDpi: preset?.minEffectiveDpi ?? Math.min(MIN_RECOMMENDED_DPI, opts.dpi),
    };

    const baseName = sanitizeFilename(project.name);
    const title = project.name || 'Fotobuch';
    const wantCover = opts.target === 'cover' || opts.target === 'all';
    const wantContent = (opts.target === 'content' || opts.target === 'all') && project.pages.length > 0;

    // ---- Layout (collects all preflight issues before writing) -----------
    options.onProgress?.({ step: 'layout' });
    let coverLayout: Awaited<ReturnType<typeof layoutCover>> | null = null;
    if (wantCover) {
      throwIfAborted(options.signal);
      coverLayout = await layoutCover(ctx, { ...coverSpecFor(opts, preset), spineText: opts.spineText });
    }
    const contentPages: RenderPage[] = [];
    const spreads = opts.pageLayout === 'spreads';
    if (wantContent && spreads) {
      const n = project.pages.length;
      const at = (s: number | null) => (s !== null && s >= 1 && s <= n ? { page: project.pages[s - 1]!, pageNumber: s } : null);
      const contentSpreads = allSpreads(n, firstPageSide(project)).filter((sp) => sp.kind === 'pages');
      for (const spread of contentSpreads) {
        throwIfAborted(options.signal);
        const page = await layoutSpread(at(spread.left), at(spread.right), ctx);
        const sides = [spread.left, spread.right].filter((s): s is number => s !== null && s >= 1 && s <= n);
        if (opts.proof) {
          page.proof = { left: '', right: sides.length > 1 ? `Seiten ${sides[0]}–${sides[1]}` : `Seite ${sides[0] ?? ''}` };
        }
        contentPages.push(page);
      }
      issues.push({
        severity: 'info',
        code: 'SPREAD_LAYOUT',
        message: spreadLayoutMessage(contentSpreads),
      });
    } else if (wantContent) {
      for (const [i, page] of project.pages.entries()) {
        throwIfAborted(options.signal);
        contentPages.push(await layoutContentPage(page, i + 1, ctx));
      }
    }

    // ---- Report ----------------------------------------------------------
    const trim = sizeToMm(project.size);
    const report: ExportReport = {
      createdAt: new Date().toISOString(),
      projectName: project.name,
      trimSize: { width: round2(trim.width), height: round2(trim.height) },
      bleedMm: project.bleed,
      ...(project.bindingBleed === false && !spreads ? { bindingBleed: false as const } : {}),
      contentPageCount: project.pages.length,
      pageLayout: spreads ? 'spreads' : 'single',
      contentPdfPageCount: contentPages.length,
      cover: coverLayout
        ? {
            spineWidthMm: coverLayout.geometry.spineWidth,
            trimWidthMm: round2(coverLayout.geometry.trimWidth),
            trimHeightMm: round2(coverLayout.geometry.trimHeight),
            wrapMm: coverLayout.geometry.wrap,
          }
        : undefined,
      colorSpace: cmyk ? 'CMYK' : 'RGB',
      pdfx: cmyk ? pdfxVersion : null,
      iccProfile: cmyk ? path.basename(cmyk.profile.path) : undefined,
      dpi: opts.dpi,
      printServiceId: preset?.id,
      ...(opts.proof ? { proof: true } : {}),
      issues,
      ok: !issues.some((i) => i.severity === 'error'),
    };
    const reportPath = path.join(outputDir, `${baseName}-report.json`);
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf-8');

    if (options.failOnErrors && !report.ok) {
      throw new PreflightError(report);
    }

    // ---- Write PDFs ------------------------------------------------------
    throwIfAborted(options.signal);
    const result: ExportResult = { pageCount: 0, reportPath, report };

    const overflow: TextOverflow[] = [];
    const missing: MissingGlyphs[] = [];
    if (opts.proof) {
      const note = `KORREKTURABZUG – nicht für den Druck · ${title} · ${new Date().toLocaleDateString('de-DE')}`;
      const groups: RenderPage[][] = [];
      if (coverLayout) {
        coverLayout.page.proof = {
          left: note,
          right: `Umschlag: Rückseite | Rücken ${coverLayout.geometry.spineWidth} mm | Vorderseite`,
        };
        groups.push([coverLayout.page]);
      }
      if (contentPages.length > 0) {
        for (const p of contentPages) p.proof = { left: note, right: p.proof?.right ?? '' };
        groups.push(contentPages);
      }
      // cover and spreads differ in size: render separately, then join
      options.onProgress?.({ step: 'render', part: 'proof' });
      const merged = await PDFDocument.create();
      merged.setTitle(`${title} – Korrekturabzug`);
      for (const [i, pages] of groups.entries()) {
        const rendered = await renderPdf(pages, `${title} – Korrekturabzug`, workDir, `proof-${i}`, missing);
        overflow.push(...rendered.overflow);
        const doc = await PDFDocument.load(rendered.pdf);
        for (const page of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(page);
      }
      if (groups.length > 0) {
        const proofPath = path.join(outputDir, `${baseName}-korrekturabzug.pdf`);
        await fs.writeFile(proofPath, await merged.save());
        result.proofPath = proofPath;
        result.pageCount = merged.getPageCount();
      }
    }

    if (coverLayout && !opts.proof) {
      const coverPath = path.join(outputDir, `${baseName}-cover.pdf`);
      overflow.push(...await writePdf({
        pages: [coverLayout.page],
        outputPath: coverPath,
        title: `${title} – Cover`,
        workDir,
        name: 'cover',
        cmyk,
        quality: opts.quality,
        missing,
      }, options.onProgress));
      result.coverPath = coverPath;
      result.pageCount += 1;
    }

    if (contentPages.length > 0 && !opts.proof) {
      throwIfAborted(options.signal);
      const contentPath = path.join(outputDir, `${baseName}-content.pdf`);
      overflow.push(...await writePdf({
        pages: contentPages,
        outputPath: contentPath,
        title,
        workDir,
        name: 'content',
        cmyk,
        quality: opts.quality,
        missing,
      }, options.onProgress));
      result.contentPath = contentPath;
      result.pageCount += contentPages.length;
    }

    // ---- Measured while rendering: characters missing in the fonts ---------
    for (const m of missing) {
      const where = m.page === undefined ? 'Masterseite' : m.page === 'cover' ? 'Umschlag' : `Seite ${m.page}`;
      const chars = m.chars.slice(0, 8).map((c) => `„${c}“`).join(', ');
      report.issues.push({
        severity: 'warning',
        code: 'TEXT_GLYPH_MISSING',
        message: `${where}: Zeichen ${chars} gibt es in der Schrift nicht — sie werden als Kästchen gedruckt.`,
        page: m.page,
        pageId: typeof m.page === 'number' ? project.pages[m.page - 1]?.id : undefined,
        slotId: m.slotId,
      });
    }

    // ---- Measured while rendering: texts that do not fit their box --------
    if (overflow.length > 0 || missing.length > 0) {
      for (const o of overflow) {
        report.issues.push({
          severity: 'warning',
          code: 'TEXT_OVERFLOW',
          message: `${o.page === 'cover' ? 'Umschlag' : `Seite ${o.page}`}: Text in „${o.slotId}“ passt nicht in den Textplatz und wird abgeschnitten.`,
          page: o.page,
          pageId: o.page === 'cover' ? undefined : project.pages[o.page - 1]?.id,
          slotId: o.slotId,
        });
      }
      await fs.writeFile(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    }

    return result;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Which pages stand alone in the spread export */
function spreadLayoutMessage(spreads: Spread[]): string {
  const alone = spreads.flatMap((sp) =>
    sp.left === null ? [`Seite ${sp.right} steht allein rechts`] : sp.right === null ? [`Seite ${sp.left} allein links`] : [],
  );
  if (alone.length === 0) return 'Doppelseiten-Export: alle Seiten stehen sich paarweise gegenüber.';
  return `Doppelseiten-Export: ${alone.join(', ')}; die freie Hälfte bleibt weiß (wird bei Layflat meist auf den Umschlag kaschiert).`;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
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
