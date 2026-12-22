import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import puppeteer from 'puppeteer';
import type { BookProject, PageTemplate, ProjectImage } from '@memoryink/core';
import { GS_BINARY } from './ghostscript.js';
import { exportToPdf, ExportAbortedError, closeBrowser, readPageBoxes, readInfo, readFontNames, readFonts, ghostscriptVersion, PreflightError, supportsPdfXLevels } from './index.js';

// ============================================
// Real end-to-end export: Chromium + sharp (+ Ghostscript for CMYK)
// Skipped automatically when Chromium is not available.
// ============================================

const chromeAvailable = await fs
  .access(puppeteer.executablePath())
  .then(() => true)
  .catch(() => false);
const gsVersion = await ghostscriptVersion();
const gsAvailable = gsVersion !== null;
const gsHasX4 = supportsPdfXLevels(gsVersion);

const templates = new Map<string, PageTemplate>([
  [
    'full',
    { id: 'full', name: 'Vollbild', category: 't', slots: [{ id: 'main', type: 'image', x: 0, y: 0, width: 100, height: 100 }] },
  ],
  [
    'title',
    {
      id: 'title',
      name: 'Titel',
      category: 't',
      background: '#f5f0e6',
      slots: [
        { id: 'img', type: 'image', x: 10, y: 10, width: 80, height: 60 },
        { id: 'text', type: 'text', x: 10, y: 75, width: 80, height: 10, textStyle: { fontSize: 20, align: 'center', fontFamily: 'Playfair Display' } },
      ],
    },
  ],
]);

let dir: string;
let project: BookProject;

async function makeImage(name: string, w: number, h: number, color: string): Promise<ProjectImage> {
  const p = path.join(dir, `${name}.jpg`);
  await sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toFile(p);
  return {
    id: name,
    used: true,
    metadata: { filename: `${name}.jpg`, path: p, width: w, height: h, fileSize: 0, mimeType: 'image/jpeg', exif: {} },
  };
}


describe.skipIf(!chromeAvailable)('exportToPdf (integration)', () => {
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-it-'));
    const red = await makeImage('red', 2600, 2600, '#d03030');
    const small = await makeImage('small', 400, 300, '#3060d0');
    project = {
      id: 'it',
      name: 'Test: Buch/1',
      createdAt: new Date(),
      updatedAt: new Date(),
      bookTemplateId: 'x',
      size: { width: 200, height: 200, unit: 'mm' },
      bleed: 3,
      fonts: [],
      images: [red, small],
      backCover: {
        id: 'back',
        templateId: 'full',
        content: [{ slotId: 'main', type: 'image', imageId: 'small' }],
      },
      cover: {
        id: 'cover',
        templateId: 'title',
        content: [
          { slotId: 'img', type: 'image', imageId: 'red' },
          { slotId: 'text', type: 'text', text: 'Unser <Buch>' },
        ],
      },
      pages: [
        { id: 'p1', templateId: 'full', content: [{ slotId: 'main', type: 'image', imageId: 'red' }] },
        { id: 'p2', templateId: 'full', content: [{ slotId: 'main', type: 'image', imageId: 'small' }] },
        { id: 'p3', templateId: 'unknown', content: [] },
      ],
    };
  });

  afterAll(async () => {
    await closeBrowser();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('single pages without bleed at the binding: alternating sides, one bleed narrower', async () => {
    const pages = project.pages.slice(0, 2);
    for (const [name, sides, bound] of [
      ['right', undefined, ['left', 'right']],
      ['left', { page: 1, side: 'left' as const }, ['right', 'left']],
    ] as const) {
      const p: BookProject = { ...project, pages, bindingBleed: false, ...(sides && { pageSides: sides }) };
      const r = await exportToPdf(p, templates, path.join(dir, `binding-${name}`), { target: 'content', includeCropMarks: false });
      const boxes = await readPageBoxes(await fs.readFile(r.contentPath!));
      expect(boxes).toHaveLength(2);
      boxes.forEach((b, i) => {
        expect(b.media.width).toBeCloseTo(203, 0);
        expect(b.media.height).toBeCloseTo(206, 0);
        expect(b.trim!.width).toBeCloseTo(200, 1);
        expect(b.bleed!.width).toBeCloseTo(203, 1);
        expect(b.trim!.x - b.media.x).toBeCloseTo(bound[i] === 'left' ? 0 : 3, 1);
      });
      expect(r.report.bindingBleed).toBe(false);
    }
  }, 120_000);

  it('master pages: background image, page number and title in the PDF', async () => {
    const p: BookProject = {
      ...project,
      pages: [
        { id: 'm1', templateId: 'title', content: [] },
        { id: 'm2', templateId: 'full', content: [{ slotId: 'main', type: 'image', imageId: 'red' }] },
        { id: 'm3', templateId: 'title', content: [], masterId: null },
        { id: 'm4', templateId: 'title', content: [] },
      ],
      masters: [
        {
          id: 'm',
          name: 'Alle',
          from: 1,
          background: '#ffffff',
          backgroundImageId: 'red',
          backgroundFade: 50,
          pageNumber: { position: 'bottom', align: 'outer' },
          bookTitle: { position: 'top', align: 'center', text: 'Mastertitel' },
        },
      ],
    };
    const out = path.join(dir, 'master');
    for (const pageLayout of ['single', 'spreads'] as const) {
      const r = await exportToPdf(p, templates, path.join(out, pageLayout), { target: 'content', pageLayout, includeCropMarks: false });
      expect(r.report.issues.filter((i) => i.severity === 'error')).toEqual([]);
      if (!gsAvailable) continue;
      const { execFileSync } = await import('node:child_process');
      const txt = path.join(out, `${pageLayout}-%d.txt`);
      execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=txtwrite', `-sOutputFile=${txt}`, r.contentPath!]);
      const text = (n: number) => fs.readFile(path.join(out, `${pageLayout}-${n}.txt`), 'utf-8').then((t) => t.replace(/\s+/g, ' ').trim());
      if (pageLayout === 'spreads') {
        // 1 | 2–3 | 4: the photo covers page 2, page 3 has no master
        expect([await text(1), await text(2), await text(3)]).toEqual(['Mastertitel 1', '', 'Mastertitel 4']);
        continue;
      }
      expect([await text(1), await text(2), await text(3), await text(4)]).toEqual(['Mastertitel 1', '', '', 'Mastertitel 4']);
      const png = path.join(out, 'p1.png');
      execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r20', '-dLastPage=1', `-sOutputFile=${png}`, r.contentPath!]);
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const at = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
      // #d03030 mixed half with white, also in the bleed
      for (const i of [at, 0]) {
        expect(Math.abs(data[i]! - 0xe7)).toBeLessThan(10);
        expect(Math.abs(data[i + 1]! - 0x97)).toBeLessThan(10);
      }
    }
  }, 120_000);

  it('never opens a path given as image id', async () => {
    const file = project.images[0]!.metadata.path;
    const p: BookProject = { ...project, pages: [{ id: 'x', templateId: 'full', content: [{ slotId: 'main', type: 'image', imageId: file }] }] };
    const r = await exportToPdf(p, templates, path.join(dir, 'path-id'), { target: 'content' });
    expect(r.report.issues.map((i) => i.code)).toContain('IMAGE_MISSING');
  }, 60_000);

  it('spreads follow the page sides: page 1 on the left faces page 2', async () => {
    const p: BookProject = { ...project, pages: project.pages.slice(0, 2), bindingBleed: false, pageSides: { page: 2, side: 'right' } };
    const r = await exportToPdf(p, templates, path.join(dir, 'left-spread'), { target: 'content', pageLayout: 'spreads', includeCropMarks: false });
    const boxes = await readPageBoxes(await fs.readFile(r.contentPath!));
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.trim!.width).toBeCloseTo(400, 1);
    expect(boxes[0]!.bleed!.width).toBeCloseTo(406, 1);
    expect(r.report.issues.find((i) => i.code === 'SPREAD_LAYOUT')!.message).toContain('paarweise');
  }, 120_000);

  it('writes cover, content and report with correct boxes', async () => {
    const out = path.join(dir, 'rgb');
    const r = await exportToPdf(project, templates, out, { spineWidthMm: 10, includeCropMarks: true });

    expect(path.basename(r.contentPath!)).toBe('Test- Buch-1-content.pdf');
    expect(r.pageCount).toBe(4);

    const content = await fs.readFile(r.contentPath!);
    const boxes = await readPageBoxes(content);
    expect(boxes).toHaveLength(3);
    for (const b of boxes) {
      expect(b.trim!.width).toBeCloseTo(200, 1);
      expect(b.trim!.height).toBeCloseTo(200, 1);
      expect(b.bleed!.width).toBeCloseTo(206, 1);
      // slug for crop marks around the bleed
      expect(b.media.width).toBeCloseTo(226, 0);
    }

    // images are really embedded (the old exporter produced ~3 KB empty pages)
    expect(content.length).toBeGreaterThan(20_000);

    const coverBytes = await fs.readFile(r.coverPath!);
    // back cover photo is rendered on the left panel
    const { execFileSync } = await import('node:child_process');
    if (gsAvailable) {
      const png = path.join(dir, 'cover.png');
      execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r10', '-dUseTrimBox', `-sOutputFile=${png}`, r.coverPath!]);
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const px = (fx: number, fy: number) => {
        const i = (Math.floor(fy * info.height) * info.width + Math.floor(fx * info.width)) * info.channels;
        return [data[i]!, data[i + 1]!, data[i + 2]!];
      };
      const [r1, g1, b1] = px(0.25, 0.5); // centre of the back panel → blue photo
      expect(b1).toBeGreaterThan(150);
      expect(r1).toBeLessThan(120);
      expect(g1).toBeLessThan(150);
      const [r2] = px(0.75, 0.3); // front panel photo → red
      expect(r2).toBeGreaterThan(150);
    }
    // bundled font is embedded (not a system fallback)
    expect(await readFontNames(coverBytes)).toEqual(expect.arrayContaining([expect.stringMatching(/^PlayfairDisplay/)]));
    const cover = await readPageBoxes(coverBytes);
    expect(cover[0]!.trim!.width).toBeCloseTo(410, 1);

    const report = JSON.parse(await fs.readFile(r.reportPath, 'utf-8'));
    expect(report.cover.spineWidthMm).toBe(10);
    const codes = report.issues.map((i: { code: string }) => i.code);
    expect(codes).toContain('IMAGE_LOW_DPI'); // 400 px on 206 mm
    expect(codes).toContain('TEMPLATE_MISSING');
    expect(report.ok).toBe(false);
  }, 120_000);

  it('Standard: PDF-Seite = Endformat + eingestellter Beschnitt, ohne Rand für Schnittmarken', async () => {
    const out = path.join(dir, 'exact-bleed');
    const r = await exportToPdf({ ...project, bleed: 3 }, templates, out, { target: 'content' });
    const boxes = await readPageBoxes(await fs.readFile(r.contentPath!));
    for (const b of boxes) {
      // 200 mm trim + 2 × 3 mm bleed — nothing more
      expect(b.media.width).toBeCloseTo(206, 1);
      expect(b.media.height).toBeCloseTo(206, 1);
      expect(b.bleed!.width).toBeCloseTo(206, 1);
      expect(b.trim!.x - b.media.x).toBeCloseTo(3, 1);
    }
    const r5 = await exportToPdf({ ...project, bleed: 5 }, templates, path.join(dir, 'exact-bleed-5'), { target: 'content' });
    const [b5] = await readPageBoxes(await fs.readFile(r5.contentPath!));
    expect(b5!.media.width).toBeCloseTo(210, 0);
  }, 120_000);

  it('Umschlag als eine Fläche: ein Foto über Rückseite, Rücken und Vorderseite', async () => {
    const surfaceTemplates = new Map(templates);
    surfaceTemplates.set('surface', {
      id: 'surface',
      name: 'Panorama',
      category: 'cover-spread',
      slots: [{ id: 'image', type: 'image', x: 0, y: 0, width: 100, height: 100 }],
    });
    const surface: BookProject = {
      ...project,
      coverSpread: true,
      cover: { id: 'cover', templateId: 'surface', content: [{ slotId: 'image', type: 'image', imageId: 'red' }] },
      // kept in the project, but not part of the surface
      backCover: { id: 'back', templateId: 'full', content: [{ slotId: 'main', type: 'image', imageId: 'small' }] },
    };
    const r = await exportToPdf(surface, surfaceTemplates, path.join(dir, 'surface'), { target: 'cover', spineWidthMm: 10 });
    const [box] = await readPageBoxes(await fs.readFile(r.coverPath!));
    expect(box!.trim!.width).toBeCloseTo(410, 1);
    expect(box!.media.width).toBeCloseTo(416, 1);
    if (gsAvailable) {
      const { execFileSync } = await import('node:child_process');
      const png = path.join(dir, 'surface.png');
      execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r10', `-sOutputFile=${png}`, r.coverPath!]);
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const red = (fx: number, fy: number) => {
        const i = (Math.floor(fy * info.height) * info.width + Math.floor(fx * info.width)) * info.channels;
        return data[i]! > 150 && data[i + 2]! < 120;
      };
      // back panel (no blue back cover photo), spine and front panel: all the one red photo
      expect(red(0.25, 0.5)).toBe(true);
      // spine above its text (the spine text sits in the middle)
      expect(red(0.5, 0.15)).toBe(true);
      expect(red(0.75, 0.5)).toBe(true);
      // the photo bleeds on the outer edges, too
      expect(red(0.002, 0.5)).toBe(true);
    }
  }, 120_000);

  it('Abbrechen: ein abgebrochenes Signal stoppt den Export ohne PDF', async () => {
    const controller = new AbortController();
    controller.abort();
    const out = path.join(dir, 'aborted');
    await expect(exportToPdf(project, templates, out, {}, { signal: controller.signal })).rejects.toBeInstanceOf(ExportAbortedError);
    await expect(fs.readdir(out)).rejects.toThrow();
  });

  it('Standard-Vorgabe A4 Hardcover: Umschlag 470 × 332 mm mit 15 mm Einschlag, Rücken nach Seitenzahl', async () => {
    const a4: BookProject = {
      ...project,
      size: { width: 210, height: 297, unit: 'mm' },
      pages: Array.from({ length: 60 }, (_, i) => ({
        id: `a4-${i}`,
        templateId: 'full',
        content: [{ slotId: 'main', type: 'image' as const, imageId: 'red' }],
      })),
    };
    const r = await exportToPdf(a4, templates, path.join(dir, 'a4'), {
      printServiceId: 'a4-hardcover-60',
      coverType: 'hardcover',
      paperStock: '200gsm',
      target: 'cover',
      includeCropMarks: false,
    });
    const [box] = await readPageBoxes(await fs.readFile(r.coverPath!));
    expect(box!.trim!.width).toBeCloseTo(440, 1);
    expect(box!.trim!.height).toBeCloseTo(302, 1);
    expect(box!.bleed!.width).toBeCloseTo(470, 1);
    expect(box!.bleed!.height).toBeCloseTo(332, 1);
    const report = JSON.parse(await fs.readFile(r.reportPath, 'utf-8'));
    expect(report.cover.spineWidthMm).toBe(10);
  }, 120_000);

  it('writes layflat spreads: 1 | 2-3, bleed only on the outer edges', async () => {
    const out = path.join(dir, 'spreads');
    const r = await exportToPdf(project, templates, out, { target: 'content', pageLayout: 'spreads', includeCropMarks: false });
    const content = await fs.readFile(r.contentPath!);
    const boxes = await readPageBoxes(content);
    // 3 pages → [_ | 1], [2 | 3]
    expect(boxes).toHaveLength(2);
    for (const b of boxes) {
      expect(b.trim!.width).toBeCloseTo(400, 1);
      expect(b.trim!.height).toBeCloseTo(200, 1);
      expect(b.bleed!.width).toBeCloseTo(406, 1);
      expect(b.media.width).toBeCloseTo(406, 0);
    }
    const report = JSON.parse(await fs.readFile(r.reportPath, 'utf-8'));
    expect(report.pageLayout).toBe('spreads');
    expect(report.contentPdfPageCount).toBe(2);
    expect(report.contentPageCount).toBe(3);
    expect(report.issues.map((i: { code: string }) => i.code)).toContain('SPREAD_LAYOUT');

    if (gsAvailable) {
      // first spread: left half blank (white), right half = page 1 (red photo)
      const { execFileSync } = await import('node:child_process');
      const png = path.join(dir, 'spread1.png');
      execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r10', '-dFirstPage=1', '-dLastPage=1', '-dUseTrimBox', `-sOutputFile=${png}`, r.contentPath!]);
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      const px = (fx: number, fy: number) => {
        const i = (Math.floor(fy * info.height) * info.width + Math.floor(fx * info.width)) * info.channels;
        return [data[i]!, data[i + 1]!, data[i + 2]!];
      };
      expect(px(0.25, 0.5)).toEqual([255, 255, 255]);
      const [r1, g1] = px(0.75, 0.5);
      expect(r1).toBeGreaterThan(150);
      expect(g1).toBeLessThan(100);
    }
  }, 120_000);

  it('reports text overflow (measured in Chromium) and the core preflight checks', async () => {
    const long = 'Ein sehr langer Satz, der niemals in diesen kleinen Textplatz passt. '.repeat(12);
    const p: BookProject = {
      ...project,
      backCover: undefined,
      cover: { id: 'cover', templateId: 'title', content: [{ slotId: 'img', type: 'image', imageId: 'red' }, { slotId: 'text', type: 'text', text: 'Kurz' }] },
      pages: [
        { id: 'p1', templateId: 'title', content: [{ slotId: 'img', type: 'image', imageId: 'red' }, { slotId: 'text', type: 'text', text: long }] },
        { id: 'p2', templateId: 'title', content: [{ slotId: 'img', type: 'image', imageId: 'red' }, { slotId: 'text', type: 'text', text: 'passt', style: { fontSize: 5 } }] },
        { id: 'p3', templateId: 'title', content: [{ slotId: 'img', type: 'image', imageId: 'red' }] },
      ],
    };
    const r = await exportToPdf(p, templates, path.join(dir, 'overflow'), { includeCropMarks: false, spineWidthMm: 10 });
    const byCode = (code: string) => r.report.issues.filter((i) => i.code === code);
    expect(byCode('TEXT_OVERFLOW')).toEqual([
      expect.objectContaining({ severity: 'warning', page: 1, pageId: 'p1', slotId: 'text' }),
    ]);
    expect(byCode('TEXT_TOO_SMALL')).toEqual([expect.objectContaining({ page: 2 })]);
    expect(byCode('TEXT_EMPTY')).toEqual([expect.objectContaining({ page: 3, severity: 'info' })]);
    expect(byCode('IMAGE_DUPLICATE')).toHaveLength(1);
    expect(byCode('PAGE_COUNT_ODD')).toHaveLength(1);
    // the report on disk contains the measured overflow too
    const onDisk = JSON.parse(await fs.readFile(r.reportPath, 'utf-8'));
    expect(onDisk.issues.map((i: { code: string }) => i.code)).toContain('TEXT_OVERFLOW');
  }, 120_000);

  it('aborts before writing PDFs when failOnErrors is set', async () => {
    const out = path.join(dir, 'strict');
    await expect(exportToPdf(project, templates, out, {}, { failOnErrors: true })).rejects.toBeInstanceOf(
      PreflightError,
    );
    const files = await fs.readdir(out);
    expect(files.some((f) => f.endsWith('.pdf'))).toBe(false);
  }, 120_000);

  it.skipIf(!gsHasX4)('produces PDF/X-4 (PDF 1.6) with Ghostscript ≥ 10.05', async () => {
    const out = path.join(dir, 'x4');
    const r = await exportToPdf(
      { ...project, pages: project.pages.slice(0, 1) },
      templates,
      out,
      { colorProfile: 'CMYK', pdfXConformance: 'PDF/X-4:2010', target: 'content', includeCropMarks: true },
    );
    const pdf = await fs.readFile(r.contentPath!);
    expect(pdf.toString('latin1', 0, 8)).toMatch(/^%PDF-1\.[6-7]/);
    expect(await readInfo(pdf, 'GTS_PDFXVersion')).toBe('PDF/X-4');
    expect(r.report.pdfx).toBe('PDF/X-4:2010');
    expect(r.report.issues.some((i) => i.code === 'PDFX_VERSION_FALLBACK')).toBe(false);
    const [b] = await readPageBoxes(pdf);
    expect(b!.trim!.width).toBeCloseTo(200, 1);
    expect(b!.bleed!.width).toBeCloseTo(206, 0);
  }, 120_000);

  it.skipIf(!gsAvailable || gsHasX4)('falls back to PDF/X-3 for PDF/X-4 with Ghostscript < 10.05', async () => {
    const out = path.join(dir, 'x4-fallback');
    const r = await exportToPdf(
      { ...project, pages: project.pages.slice(0, 1) },
      templates,
      out,
      { colorProfile: 'CMYK', pdfXConformance: 'PDF/X-4:2010', target: 'content', includeCropMarks: false },
    );
    const pdf = await fs.readFile(r.contentPath!);
    expect(pdf.toString('latin1', 0, 8)).toBe('%PDF-1.3');
    expect(await readInfo(pdf, 'GTS_PDFXVersion')).toBe('PDF/X-3:2002');
    expect(r.report.pdfx).toBe('PDF/X-3:2002');
    const w = r.report.issues.find((i) => i.code === 'PDFX_VERSION_FALLBACK');
    expect(w?.message).toContain('10.05');
    expect(w?.message).toContain(gsVersion!);
  }, 120_000);

  it('embeds the bundled fonts as TrueType (not Type3), also after the CMYK conversion', async () => {
    const p: BookProject = {
      ...project,
      pages: [
        {
          id: 'f1',
          templateId: 'title',
          content: [
            { slotId: 'img', type: 'image', imageId: 'red' },
            { slotId: 'text', type: 'text', text: 'Grüße aus Łódź', style: { fontFamily: 'Lato', fontStyle: 'italic', fontWeight: 'bold' } },
          ],
        },
      ],
    };
    const variants: { name: string; settings: Parameters<typeof exportToPdf>[3] }[] = [
      { name: 'rgb', settings: { target: 'content', includeCropMarks: false } },
    ];
    if (gsAvailable) {
      variants.push({ name: 'x1a', settings: { target: 'content', includeCropMarks: false, colorProfile: 'CMYK', pdfXConformance: 'PDF/X-1a:2001' } });
    }
    if (gsHasX4) {
      variants.push({ name: 'x4', settings: { target: 'content', includeCropMarks: false, colorProfile: 'CMYK', pdfXConformance: 'PDF/X-4:2010' } });
    }
    for (const v of variants) {
      const r = await exportToPdf(p, templates, path.join(dir, `fonts-${v.name}`), v.settings);
      const pdf = await fs.readFile(r.contentPath!);
      const fonts = await readFonts(pdf);
      expect(fonts.length, v.name).toBeGreaterThan(0);
      expect(fonts.filter((f) => f.type === 'Type3'), v.name).toEqual([]);
      expect(fonts.every((f) => f.embedded), v.name).toBe(true);
      // the bundled Lato Bold Italic (latin and latin-ext subsets for „Ł“), no other font
      expect(fonts.map((f) => f.name), v.name).toEqual(expect.arrayContaining([expect.stringMatching(/^Lato-BoldItalic/)]));
      expect(fonts.every((f) => /^Lato-BoldItalic/.test(f.name ?? '')), v.name).toBe(true);
      if (gsAvailable) {
        // text stays extractable (ToUnicode survives)
        const { execFileSync } = await import('node:child_process');
        const text = execFileSync(GS_BINARY, ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=txtwrite', '-sOutputFile=-', r.contentPath!]).toString('utf-8');
        expect(text, v.name).toContain('Grüße aus Łódź');
      }
    }
  }, 180_000);

  it.skipIf(!gsAvailable)('produces CMYK PDF/X-1a with output intent', async () => {
    const out = path.join(dir, 'x1a');
    const r = await exportToPdf(
      { ...project, pages: project.pages.slice(0, 1) },
      templates,
      out,
      { colorProfile: 'CMYK', pdfXConformance: 'PDF/X-1a:2001', target: 'content', includeCropMarks: false },
    );
    const pdf = await fs.readFile(r.contentPath!);
    const raw = pdf.toString('latin1');

    expect(raw.startsWith('%PDF-1.3')).toBe(true);
    expect(await readInfo(pdf, 'GTS_PDFXVersion')).toBe('PDF/X-1a:2001');
    expect(raw).toContain('/OutputIntents');
    expect(raw).toContain('/DeviceCMYK');
    expect(raw).not.toContain('/DeviceRGB');

    const [b] = await readPageBoxes(pdf);
    expect(b!.trim!.width).toBeCloseTo(200, 1);
    expect(b!.media.width).toBeCloseTo(206, 0);
    expect(r.report.colorSpace).toBe('CMYK');
    expect(b!.trim!.x).toBeCloseTo(3, 1);
  }, 120_000);
});
