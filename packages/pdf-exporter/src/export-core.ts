import { PDFDocument } from 'pdf-lib';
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
  type PageGeometry,
  type PageTemplate,
  type PreflightIssue,
  MIN_RECOMMENDED_DPI,
  allSpreads,
  effectiveMargins,
  firstPageSide,
  type Spread,
} from '@memoryink/core';
import { layoutContentPage, layoutCover, layoutSpread, type LayoutContext, type RenderPage } from './layout.js';
import type { ImagePreparation } from './image-types.js';
import { applyPageBoxes } from './boxes.js';
import { grayNeutralColors } from './neutral-gray.js';
import type { MissingGlyphs } from './pdfkit-render.js';
import { effectivePdfXVersion, PDFX_LEVELS_MIN_GS_LABEL, type CmykProfile } from './ghostscript-args.js';

// ============================================
// Export flow, independent of the platform
// ============================================
//
// The same steps on the server (index.ts: files, sharp, gs process) and in the browser
// (Web Worker: IndexedDB, canvas, Ghostscript as WebAssembly). No Node APIs in this file or
// in anything it imports — browser.test.ts checks that.

/** Image resolution of a proof (Korrekturabzug) */
export const PROOF_DPI = 150;

export interface ExportOptions {
  /** Do not write PDFs if preflight finds errors (default: false — errors are only reported) */
  failOnErrors?: boolean;
  /** Cancels the export (client went away / pressed „Abbrechen“); throws ExportAbortedError */
  signal?: AbortSignal;
  /** Called when the export enters the next step (for progress displays) */
  onProgress?: (progress: ExportStepProgress) => void;
}

/**
 * Steps of an export: layout of all pages (incl. preflight), then per part rendering and
 * — for CMYK/PDF/X — the conversion with Ghostscript (the slow part).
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

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ExportAbortedError();
}

export class PreflightError extends Error {
  constructor(public readonly report: ExportReport) {
    super('Preflight hat Fehler gefunden — Export abgebrochen.');
    this.name = 'PreflightError';
  }
}

/** A slot text that does not fit its box (measured in Chromium) */
export interface TextOverflow {
  page: number | 'cover';
  slotId: string;
}

/** Result of rendering pages into one RGB PDF */
export interface RenderedPdf {
  pdf: Uint8Array;
  overflow: TextOverflow[];
  /** Characters no bundled font has (PDFKit renderer) */
  missing?: MissingGlyphs[];
}

export interface ConvertRequest {
  /** RGB PDF */
  pdf: Uint8Array;
  part: 'cover' | 'content';
  fileName: string;
  title: string;
  profile: CmykProfile;
  /** null → plain CMYK PDF without PDF/X */
  pdfxVersion: string | null;
  jpegQuality: number;
}

/** What the export needs from its surroundings */
export interface ExportPlatform {
  imagePreparer(dpi: number, quality: number): ImagePreparation;
  /** Source of an image for the preparer; null = missing (default: local file path) */
  resolveImage?: (project: BookProject, imageId: string) => string | null;
  render(pages: RenderPage[], title: string, name: string): Promise<RenderedPdf>;
  /** Ghostscript version, null if CMYK/PDF-X is not possible */
  ghostscriptVersion(): Promise<string | null>;
  cmykProfile(requestedIdentifier: string): Promise<CmykProfile | null>;
  /** Convert to CMYK (optionally PDF/X) and store the result as `fileName` */
  convertAndWrite(request: ConvertRequest): Promise<void>;
  /** Store a result file (a repeated name replaces the file) */
  write(fileName: string, data: Uint8Array | string): Promise<void>;
}

export interface CoreExportResult {
  /** Names of the written files */
  files: { cover?: string; content?: string; proof?: string; report: string };
  pageCount: number;
  report: ExportReport;
}

interface WriteOptions {
  pages: RenderPage[];
  fileName: string;
  title: string;
  name: 'cover' | 'content';
  cmyk: { profile: CmykProfile; pdfx: string | null } | null;
  quality: number;
  /** Collects characters no bundled font has (PDFKit renderer) */
  missing?: MissingGlyphs[];
}

async function writePdf(platform: ExportPlatform, opts: WriteOptions, onProgress?: ExportOptions['onProgress']): Promise<TextOverflow[]> {
  onProgress?.({ step: 'render', part: opts.name });
  // one variable for all stages: on a phone only one copy of the book may stay in memory
  let { pdf, overflow, missing } = await platform.render(opts.pages, opts.title, opts.name);
  opts.missing?.push(...(missing ?? []));
  const geometries: PageGeometry[] = opts.pages.map((p) => p.geometry);
  pdf = await applyPageBoxes(pdf, geometries, {
    title: opts.title,
    compatible: opts.cmyk !== null,
  });

  if (!opts.cmyk) {
    await platform.write(opts.fileName, pdf);
    return overflow;
  }

  // black / gray text and lines: black ink only (see neutral-gray.ts)
  ({ pdf } = await grayNeutralColors(pdf));
  onProgress?.({ step: 'convert', part: opts.name });
  await platform.convertAndWrite({
    pdf,
    part: opts.name,
    fileName: opts.fileName,
    title: opts.title,
    profile: opts.cmyk.profile,
    pdfxVersion: opts.cmyk.pdfx,
    jpegQuality: opts.quality,
  });
  return overflow;
}

/** Runs a whole export; see exportToPdf() for the files it produces */
export async function runExport(
  project: BookProject,
  templates: Map<string, PageTemplate>,
  settings: Partial<ExportSettings>,
  options: ExportOptions,
  platform: ExportPlatform,
): Promise<CoreExportResult> {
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
  const issues: PreflightIssue[] = [];

  // ---- Colour pipeline -------------------------------------------------
  const wantsPdfX = Boolean(opts.pdfXConformance && opts.pdfXConformance !== 'none');
  const wantsCmyk = opts.colorProfile === 'CMYK' || wantsPdfX;
  let cmyk: WriteOptions['cmyk'] = null;
  let pdfxVersion: string | null = null;

  if (wantsCmyk) {
    const gs = await platform.ghostscriptVersion();
    const profile = gs ? await platform.cmykProfile(opts.outputConditionIdentifier ?? 'FOGRA39') : null;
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
          message: `Kein Fogra39-Profil (ISOcoated_v2_eci.icc) gefunden — es wurde das generische Profil „${baseNameOf(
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
    preparer: platform.imagePreparer(opts.dpi, opts.quality),
    resolveImage: platform.resolveImage,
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
    iccProfile: cmyk ? baseNameOf(cmyk.profile.path) : undefined,
    dpi: opts.dpi,
    printServiceId: preset?.id,
    ...(opts.proof ? { proof: true } : {}),
    issues,
    ok: !issues.some((i) => i.severity === 'error'),
  };
  const reportFile = `${baseName}-report.json`;
  await platform.write(reportFile, JSON.stringify(report, null, 2));

  if (options.failOnErrors && !report.ok) {
    throw new PreflightError(report);
  }

  // ---- Write PDFs ------------------------------------------------------
  throwIfAborted(options.signal);
  const result: CoreExportResult = { pageCount: 0, files: { report: reportFile }, report };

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
      const rendered = await platform.render(pages, `${title} – Korrekturabzug`, `proof-${i}`);
      overflow.push(...rendered.overflow);
      missing.push(...(rendered.missing ?? []));
      const doc = await PDFDocument.load(rendered.pdf);
      for (const page of await merged.copyPages(doc, doc.getPageIndices())) merged.addPage(page);
    }
    if (groups.length > 0) {
      const proofFile = `${baseName}-korrekturabzug.pdf`;
      await platform.write(proofFile, await merged.save());
      result.files.proof = proofFile;
      result.pageCount = merged.getPageCount();
    }
  }

  if (coverLayout && !opts.proof) {
    const coverFile = `${baseName}-cover.pdf`;
    overflow.push(...await writePdf(platform, {
      pages: [coverLayout.page],
      fileName: coverFile,
      title: `${title} – Cover`,
      name: 'cover',
      cmyk,
      quality: opts.quality,
      missing,
    }, options.onProgress));
    result.files.cover = coverFile;
    result.pageCount += 1;
  }

  if (contentPages.length > 0 && !opts.proof) {
    throwIfAborted(options.signal);
    const contentFile = `${baseName}-content.pdf`;
    overflow.push(...await writePdf(platform, {
      pages: contentPages,
      fileName: contentFile,
      title,
      name: 'content',
      cmyk,
      quality: opts.quality,
      missing,
    }, options.onProgress));
    result.files.content = contentFile;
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
    await platform.write(reportFile, JSON.stringify(report, null, 2));
  }

  return result;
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

/** File name of a path */
function baseNameOf(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}
