import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import puppeteer from 'puppeteer';
import { editorCoverWindow, type BookProject, type PageTemplate, type ProjectImage } from '@memoryink/core';
import { exportToPdf, closeBrowser, ghostscriptVersion } from './index.js';
import { GS_BINARY } from './ghostscript.js';

// ============================================
// PDF comparison test: export → Ghostscript → PNG → pixels
// ============================================
// Checks what really ends up on paper against the editor's model: image positions incl.
// zoom/pan (editorCoverWindow), contain fit, bleed extension, text position and colour,
// page background in the bleed, white slug and crop marks — for RGB and CMYK output.

const execFileAsync = promisify(execFile);
const chromeAvailable = await fs
  .access(puppeteer.executablePath())
  .then(() => true)
  .catch(() => false);
const gsAvailable = (await ghostscriptVersion()) !== null;

/** Render resolution: 254 dpi = 10 px per mm */
const PX_PER_MM = 10;
const TRIM = 200;
const BLEED = 3;
const SLUG = 10; // CROP_MARK_SLUG_MM

const BG = '#f2e6c8';
const PAGE_COLOR = '#203040';
const TEXT_COLOR = '#1a5fb4';
type Rgb = [number, number, number];
const QUAD: Record<'tl' | 'tr' | 'bl' | 'br', Rgb> = {
  tl: [220, 40, 40], // red
  tr: [40, 170, 60], // green
  bl: [40, 70, 210], // blue
  br: [235, 215, 40], // yellow
};

const templates = new Map<string, PageTemplate>([
  [
    'cmp',
    {
      id: 'cmp',
      name: 'Vergleich',
      category: 'test',
      background: BG,
      slots: [
        // touches left/top/right → extended into the bleed
        { id: 'hero', type: 'image', x: 0, y: 0, width: 100, height: 40 },
        // zoomed and panned, no bleed
        { id: 'zoom', type: 'image', x: 5, y: 45, width: 40, height: 40 },
        // contain, touches the right trim edge
        { id: 'contain', type: 'image', x: 55, y: 45, width: 45, height: 40, imageFit: 'contain' },
        {
          id: 'text',
          type: 'text',
          x: 10,
          y: 88,
          width: 80,
          height: 8,
          textStyle: { fontSize: 28, color: TEXT_COLOR, align: 'center', fontWeight: 'bold' },
        },
      ],
    },
  ],
]);

let dir: string;
let project: BookProject;

/** 2:1 test image with four coloured quadrants */
async function quadrantImage(name: string, w: number, h: number): Promise<ProjectImage> {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = QUAD[`${y < h / 2 ? 't' : 'b'}${x < w / 2 ? 'l' : 'r'}` as keyof typeof QUAD];
      raw.set(c, (y * w + x) * 3);
    }
  }
  const p = path.join(dir, `${name}.png`);
  await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toFile(p);
  return {
    id: name,
    used: true,
    metadata: { filename: `${name}.png`, path: p, width: w, height: h, fileSize: 0, mimeType: 'image/png', exif: {} },
  };
}

interface Raster {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

async function renderPage(pdf: string, page = 1): Promise<Raster> {
  const png = path.join(dir, `${path.basename(pdf, '.pdf')}-${page}.png`);
  await execFileAsync(GS_BINARY, [
    '-q',
    '-dSAFER',
    '-dBATCH',
    '-dNOPAUSE',
    '-sDEVICE=png16m',
    `-r${PX_PER_MM * 25.4}`,
    '-dTextAlphaBits=4',
    '-dGraphicsAlphaBits=4',
    `-dFirstPage=${page}`,
    `-dLastPage=${page}`,
    `-sOutputFile=${png}`,
    pdf,
  ]);
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** Pixel at a position in mm relative to the trim box origin (media box = trim + bleed + slug) */
function at(r: Raster, xMm: number, yMm: number): Rgb {
  const x = Math.round((xMm + BLEED + SLUG) * PX_PER_MM);
  const y = Math.round((yMm + BLEED + SLUG) * PX_PER_MM);
  const i = (y * r.width + x) * r.channels;
  return [r.data[i]!, r.data[i + 1]!, r.data[i + 2]!];
}

function hex(c: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;
}

function dist(a: Rgb, b: Rgb): number {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
}

/** Nearest of the named colours */
function classify(c: Rgb, palette: Record<string, Rgb>): string {
  return Object.entries(palette).sort(([, a], [, b]) => dist(c, a) - dist(c, b))[0]![0];
}

/**
 * Position (mm) along a line where the classified colour changes from `from` to `to`.
 * Scans in 0.1 mm steps.
 */
function edge(
  r: Raster,
  palette: Record<string, Rgb>,
  line: { x?: number; y?: number },
  range: [number, number],
  from: string,
  to: string,
): number | null {
  let prev: string | null = null;
  for (let v = range[0]; v <= range[1]; v += 0.1) {
    const c = classify(line.x !== undefined ? at(r, line.x, v) : at(r, v, line.y!), palette);
    if (prev === from && c === to) return v - 0.05;
    prev = c;
  }
  return null;
}

const PALETTE: Record<string, Rgb> = { ...QUAD, bg: hex(BG), white: [255, 255, 255] };

describe.skipIf(!chromeAvailable || !gsAvailable)('PDF comparison (Ghostscript rendering)', () => {
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-cmp-'));
    const quad = await quadrantImage('quad', 1600, 800);
    project = {
      id: 'cmp',
      name: 'Vergleich',
      createdAt: new Date(),
      updatedAt: new Date(),
      bookTemplateId: 'x',
      size: { width: TRIM, height: TRIM, unit: 'mm' },
      bleed: BLEED,
      fonts: [],
      images: [quad],
      cover: { id: 'c', templateId: 'cmp', content: [] },
      pages: [
        {
          id: 'p1',
          templateId: 'cmp',
          content: [
            { slotId: 'hero', type: 'image', imageId: 'quad' },
            { slotId: 'zoom', type: 'image', imageId: 'quad', zoom: 2, panX: 0.25, panY: 0.75 },
            { slotId: 'contain', type: 'image', imageId: 'quad' },
            { slotId: 'text', type: 'text', text: 'MMMM' },
          ],
        },
        // own page colour instead of the template's
        { id: 'p2', templateId: 'cmp', background: PAGE_COLOR, content: [] },
        // image edits: rotation + mirroring, colour filters
        {
          id: 'p3',
          templateId: 'cmp',
          content: [
            { slotId: 'hero', type: 'image', imageId: 'quad', filter: 'grayscale' },
            { slotId: 'zoom', type: 'image', imageId: 'quad', rotation: 90, flipX: true },
            { slotId: 'contain', type: 'image', imageId: 'quad', filter: 'sepia', rotation: 180 },
          ],
        },
      ],
    };
  });

  afterAll(async () => {
    await closeBrowser();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  /** Assertions shared by the RGB and the CMYK export (tolerance for the colour conversion) */
  function checkPage(r: Raster, tol: number) {
    // --- media box: trim + 2 × (bleed + slug)
    // (Ghostscript rounds the page size up to whole pixels)
    expect(Math.abs(r.width - (TRIM + 2 * (BLEED + SLUG)) * PX_PER_MM)).toBeLessThanOrEqual(1);

    // --- hero (0,0)-(200,80), bleed on three sides. Editor window of the 2:1 image in a
    // 2.5:1 slot: full width, centre → quadrant edges at x = 100 mm, y = 40 mm
    // (the bleed extension enlarges the crop a little around the same centre)
    expect(classify(at(r, 50, 20), PALETTE)).toBe('tl');
    expect(classify(at(r, 150, 20), PALETTE)).toBe('tr');
    expect(classify(at(r, 50, 60), PALETTE)).toBe('bl');
    expect(classify(at(r, 150, 60), PALETTE)).toBe('br');
    expect(Math.abs(edge(r, PALETTE, { y: 20 }, [90, 110], 'tl', 'tr')! - 100)).toBeLessThan(0.3);
    expect(Math.abs(edge(r, PALETTE, { x: 50 }, [30, 50], 'tl', 'bl')! - 40)).toBeLessThan(0.3);
    // bleed: image runs to the bleed edge on the left/top/right …
    expect(classify(at(r, -2.5, -2.5), PALETTE)).toBe('tl');
    expect(classify(at(r, 202.5, 10), PALETTE)).toBe('tr');
    // … but ends at the design rect at the bottom (page background below)
    expect(Math.abs(edge(r, PALETTE, { x: 50 }, [75, 85], 'bl', 'bg')! - 80)).toBeLessThan(0.3);

    // --- zoomed slot (10,90)-(90,170): edges where the editor shows them
    const w = editorCoverWindow(1600, 800, 80, 80, 2, 0.25, 0.75);
    const ex = 10 + ((800 - w.left) / w.width) * 80; // vertical quadrant edge
    const ey = 90 + ((400 - w.top) / w.height) * 80; // horizontal quadrant edge
    expect(ex).toBeCloseTo(70, 5);
    expect(ey).toBeCloseTo(110, 5);
    expect(Math.abs(edge(r, PALETTE, { y: 150 }, [40, 89], 'bl', 'br')! - ex)).toBeLessThan(0.3);
    expect(Math.abs(edge(r, PALETTE, { x: 30 }, [91, 160], 'tl', 'bl')! - ey)).toBeLessThan(0.3);
    expect(classify(at(r, 9.5, 130), PALETTE)).toBe('bg');
    expect(classify(at(r, 10.5, 130), PALETTE)).toBe('bl');

    // --- contain slot (110,90)-(200,170), 2:1 image → 90 × 45 mm centred vertically
    // (in the design rect, like the editor — not in the bleed-extended rect)
    expect(Math.abs(edge(r, PALETTE, { x: 130 }, [95, 120], 'bg', 'tl')! - 107.5)).toBeLessThan(0.3);
    expect(Math.abs(edge(r, PALETTE, { x: 130 }, [140, 160], 'bl', 'bg')! - 152.5)).toBeLessThan(0.3);
    expect(Math.abs(edge(r, PALETTE, { y: 120 }, [140, 170], 'tl', 'tr')! - 155)).toBeLessThan(0.3);
    expect(Math.abs(edge(r, PALETTE, { y: 120 }, [100, 115], 'bg', 'tl')! - 110)).toBeLessThan(0.3);
    expect(classify(at(r, 199.5, 120), PALETTE)).toBe('tr');
    expect(classify(at(r, 201, 120), PALETTE)).toBe('bg'); // no image in the bleed

    // --- text slot (20,176)-(180,192): pixels only inside, centred, in the text colour
    const textColor = hex(TEXT_COLOR);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let best = Infinity;
    for (let y = 171; y <= 198; y += 0.1) {
      for (let x = 10; x <= 190; x += 0.2) {
        const c = at(r, x, y);
        if (dist(c, hex(BG)) < 60) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        best = Math.min(best, dist(c, textColor));
      }
    }
    expect(minX).toBeGreaterThan(20);
    expect(maxX).toBeLessThan(180);
    expect(minY).toBeGreaterThan(176);
    expect(maxY).toBeLessThan(192);
    expect(Math.abs((minX + maxX) / 2 - 100)).toBeLessThan(1); // align: center
    expect(Math.abs((minY + maxY) / 2 - 184)).toBeLessThan(1.5); // vertical: middle
    expect(maxY - minY).toBeGreaterThan(6); // 28 pt caps ≈ 7 mm
    expect(best).toBeLessThan(tol);

    // --- background fills the bleed box, the slug stays white
    expect(dist(at(r, 100, 87), hex(BG))).toBeLessThan(tol);
    expect(dist(at(r, -2.5, 120), hex(BG))).toBeLessThan(tol);
    expect(dist(at(r, 100, 202.5), hex(BG))).toBeLessThan(tol);
    expect(at(r, 100, 204)).toEqual([255, 255, 255]);
    expect(at(r, -4, 100)).toEqual([255, 255, 255]);

    // --- crop marks: in the slug, 1 mm outside the bleed, never inside the bleed box
    const dark = (c: Rgb) => Math.max(...c) < 200;
    const near = (x: number, y: number) =>
      [-0.2, -0.1, 0, 0.1, 0.2].some((d) => dark(at(r, x + d, y)));
    expect(near(0, -7)).toBe(true); // vertical mark above the top-left corner
    expect(near(TRIM, 207)).toBe(true); // below the bottom-right corner
    expect([-0.2, -0.1, 0, 0.1, 0.2].some((d) => dark(at(r, -7, d)))).toBe(true);
    expect(dark(at(r, 0, -3.5))).toBe(false); // gap between bleed and mark
  }

  it('RGB export matches the editor model', async () => {
    const res = await exportToPdf(project, templates, path.join(dir, 'rgb'), { target: 'content', includeCropMarks: true });
    checkPage(await renderPage(res.contentPath!), 12);
  }, 120_000);

  it('page colour overrides the template colour, also in the bleed and in spreads', async () => {
    const single = await exportToPdf(project, templates, path.join(dir, 'bg'), { target: 'content', includeCropMarks: true });
    const r = await renderPage(single.contentPath!, 2);
    for (const [x, y] of [[100, 100], [-2.5, 50], [202.5, 150], [100, 202.5]] as const) {
      expect(dist(at(r, x, y), hex(PAGE_COLOR))).toBeLessThan(12);
    }
    expect(at(r, 100, 204)).toEqual([255, 255, 255]);

    // spreads: [_ | 1], [2 | 3] — page 2 on the left incl. its outer bleed, page 3 keeps the template colour
    const spreads = await exportToPdf(project, templates, path.join(dir, 'bg-spreads'), {
      target: 'content',
      pageLayout: 'spreads',
      includeCropMarks: false,
    });
    const s = await renderPage(spreads.contentPath!, 2);
    const px = (xMm: number, yMm: number): Rgb => {
      const i = (Math.round((yMm + BLEED) * PX_PER_MM) * s.width + Math.round((xMm + BLEED) * PX_PER_MM)) * s.channels;
      return [s.data[i]!, s.data[i + 1]!, s.data[i + 2]!];
    };
    expect(dist(px(-2, 100), hex(PAGE_COLOR))).toBeLessThan(12);
    expect(dist(px(199, 100), hex(PAGE_COLOR))).toBeLessThan(12);
    expect(dist(px(201, 120), hex(BG))).toBeLessThan(12);
  }, 120_000);

  it('rotation, mirroring and colour filters as in the editor', async () => {
    const res = await exportToPdf(project, templates, path.join(dir, 'edits'), { target: 'content', includeCropMarks: true });
    const r = await renderPage(res.contentPath!, 3);
    // CSS grayscale(1) / sepia(1) matrices (Chromium applies them to sRGB values)
    const apply = (m: number[][], c: Rgb) => m.map((row) => Math.min(255, Math.round(row.reduce((a, k, i) => a + k * c[i]!, 0)))) as Rgb;
    const gray = (c: Rgb) => apply([[0.2126, 0.7152, 0.0722], [0.2126, 0.7152, 0.0722], [0.2126, 0.7152, 0.0722]], c);
    const sepia = (c: Rgb) =>
      apply([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]], c);

    expect(dist(at(r, 50, 20), gray(QUAD.tl))).toBeLessThan(6);
    expect(dist(at(r, 150, 60), gray(QUAD.br))).toBeLessThan(6);

    // 90° clockwise, then mirrored = transposed: red top left, blue top right, green bottom left
    const t: Record<string, Rgb> = { ...QUAD, bg: hex(BG) };
    expect(classify(at(r, 30, 110), t)).toBe('tl');
    expect(classify(at(r, 70, 110), t)).toBe('bl');
    expect(classify(at(r, 30, 150), t)).toBe('tr');
    expect(classify(at(r, 70, 150), t)).toBe('br');
    expect(Math.abs(edge(r, t, { y: 110 }, [40, 89], 'tl', 'bl')! - 50)).toBeLessThan(0.3);

    // 180° + sepia in the contain slot: yellow (bottom right) is now top left
    const sp: Record<string, Rgb> = Object.fromEntries(Object.entries(QUAD).map(([k, c]) => [k, sepia(c)]));
    expect(dist(at(r, 130, 120), sp.br!)).toBeLessThan(6);
    expect(dist(at(r, 180, 140), sp.tl!)).toBeLessThan(6);
  }, 120_000);

  it('framing at 100 %: the part "cover" cuts off can be moved into the slot', async () => {
    const cropped: BookProject = {
      ...project,
      pages: [
        { id: 'c1', templateId: 'cmp', content: [{ slotId: 'zoom', type: 'image', imageId: 'quad', zoom: 1, panX: 0.2, panY: 0.5, cropX: 0.2 }] },
        { id: 'c2', templateId: 'cmp', content: [{ slotId: 'zoom', type: 'image', imageId: 'quad', cropY: 0.2, rotation: 90, flipX: true }] },
      ],
    };
    const res = await exportToPdf(cropped, templates, path.join(dir, 'crop'), { target: 'content', includeCropMarks: true });
    // slot (10,90)-(90,170); 800 of 1600 px hidden, 160 of them on the left → middle of the image at 640 / 800
    const a = await renderPage(res.contentPath!, 1);
    expect(Math.abs(edge(a, PALETTE, { y: 110 }, [40, 89], 'tl', 'tr')! - 74)).toBeLessThan(0.3);
    // transposed image: the same from the top
    const b = await renderPage(res.contentPath!, 2);
    expect(Math.abs(edge(b, PALETTE, { x: 30 }, [100, 169], 'tl', 'tr')! - 154)).toBeLessThan(0.3);
  }, 120_000);

  it('proof (Korrekturabzug): one RGB PDF, cover + spreads in trim size, note only below the page', async () => {
    const res = await exportToPdf(project, templates, path.join(dir, 'proof'), {
      proof: true,
      spineWidthMm: 10,
      colorProfile: 'CMYK',
      pdfXConformance: 'PDF/X-4:2010',
      dpi: 300,
    });
    expect(res.coverPath).toBeUndefined();
    expect(res.contentPath).toBeUndefined();
    expect(path.basename(res.proofPath!)).toBe('Vergleich-korrekturabzug.pdf');
    expect(res.report).toMatchObject({ proof: true, colorSpace: 'RGB', pdfx: null, dpi: 150, pageLayout: 'spreads' });
    // cover + [_ | 1] + [2 | 3]
    expect(res.pageCount).toBe(3);

    const pdf = await fs.readFile(res.proofPath!);
    const { readPageBoxes } = await import('./index.js');
    const boxes = await readPageBoxes(pdf);
    expect(boxes[0]!.media.width).toBeCloseTo(2 * TRIM + 10, 0); // back | spine | front, no bleed
    expect(boxes[1]!.media.width).toBeCloseTo(2 * TRIM, 0);
    expect(boxes[1]!.media.height).toBeCloseTo(TRIM + 8, 0); // + footer band

    // spread 2 = pages 2 | 3: page 2 (own colour) left, page 3 right; the trim edge is the PDF edge
    const r = await renderPage(res.proofPath!, 3);
    const px = (xMm: number, yMm: number): Rgb => {
      const i = (Math.round(yMm * PX_PER_MM) * r.width + Math.round(xMm * PX_PER_MM)) * r.channels;
      return [r.data[i]!, r.data[i + 1]!, r.data[i + 2]!];
    };
    expect(dist(px(0.5, 100), hex(PAGE_COLOR))).toBeLessThan(12);
    // page 3: grayscale hero at the top left of the right half
    expect(dist(px(TRIM + 50, 20), [78, 78, 78])).toBeLessThan(10);
    // footer band: white with grey text, nothing of the page bleeds into it
    let text = 0;
    for (let x = 1; x < 2 * TRIM - 1; x += 0.5) {
      const c = px(x, TRIM + 4);
      if (Math.max(...c) < 200) text++;
      expect(dist(c, hex(PAGE_COLOR))).toBeGreaterThan(30);
    }
    expect(text).toBeGreaterThan(20);
  }, 120_000);

  it('CMYK: black text uses the black ink only, coloured text all inks it needs', async () => {
    const black: BookProject = {
      ...project,
      pages: [
        { id: 'k1', templateId: 'cmp', background: '#ffffff', content: [{ slotId: 'text', type: 'text', text: 'Schwarz', style: { color: '#000000' } }] },
        { id: 'k2', templateId: 'cmp', background: '#ffffff', content: [{ slotId: 'text', type: 'text', text: 'Blau' }] },
      ],
    };
    for (const pdfx of ['PDF/X-1a:2001', 'PDF/X-4:2010'] as const) {
      const res = await exportToPdf(black, templates, path.join(dir, `ink-${pdfx.slice(6, 8)}`), {
        target: 'content',
        colorProfile: 'CMYK',
        pdfXConformance: pdfx,
      });
      const { stdout } = await execFileAsync(GS_BINARY, ['-q', '-o', '-', '-sDEVICE=inkcov', res.contentPath!]);
      const [k1, k2] = stdout
        .trim()
        .split('\n')
        .map((l) => l.trim().split(/\s+/).slice(0, 4).map(Number));
      // page 1: crop marks and black text → K only
      expect(k1!.slice(0, 3)).toEqual([0, 0, 0]);
      expect(k1![3]).toBeGreaterThan(0.001);
      // page 2: blue text needs cyan and magenta
      expect(k2![0]).toBeGreaterThan(0.001);
      expect(k2![1]).toBeGreaterThan(0.0005);
    }
  }, 120_000);

  it('CMYK (PDF/X-3) export keeps positions and roughly the colours', async () => {
    const res = await exportToPdf(project, templates, path.join(dir, 'cmyk'), {
      target: 'content',
      colorProfile: 'CMYK',
      pdfXConformance: 'PDF/X-3:2002',
      includeCropMarks: true,
    });
    expect(res.report.colorSpace).toBe('CMYK');
    checkPage(await renderPage(res.contentPath!), 45);
  }, 120_000);
});
