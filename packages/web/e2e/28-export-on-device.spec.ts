import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import type { BookProject, ExportSettings, PageTemplate, ProjectImage } from '@memoryink/core';
import { exportToPdf } from '@memoryink/pdf-exporter';
import { goToExportStep } from './helpers.js';

// ============================================
// Export on this device (web worker) compared with the export of the server (sharp, files):
// same pages, same drawing commands (texts, positions, fonts), nearly the same pixels.
// ============================================

// the exporter's own dependencies
const exporterRequire = createRequire(new URL('../../pdf-exporter/package.json', import.meta.url));
const sharp = exporterRequire('sharp') as typeof import('sharp');
const { PDFDocument, PDFName, PDFRawStream, PDFArray, PDFDict, decodePDFRawStream } = exporterRequire('pdf-lib') as typeof import('pdf-lib');

const TEMPLATES = path.resolve(import.meta.dirname, '../../../templates/pages');
const templates = new Map<string, PageTemplate>(
  fs.readdirSync(TEMPLATES).map((f) => {
    const t = JSON.parse(fs.readFileSync(path.join(TEMPLATES, f), 'utf-8')) as PageTemplate;
    return [t.id, t];
  }),
);

let dir: string;
let project: BookProject;

/** Photo-like image: colour gradients with fine detail, different in every corner */
async function photo(id: string, w: number, h: number, finish: (s: import('sharp').Sharp) => import('sharp').Sharp): Promise<ProjectImage> {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const detail = 25 * Math.sin(x / 5) * Math.cos(y / 7);
      raw[i] = 30 + (190 * x) / w + detail;
      raw[i + 1] = 30 + (190 * y) / h + detail;
      raw[i + 2] = 200 - (150 * (x + y)) / (w + h) + detail;
    }
  }
  const file = path.join(dir, `${id}.jpg`);
  await finish(sharp(raw, { raw: { width: w, height: h, channels: 3 } })).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toFile(file);
  return {
    id,
    used: true,
    metadata: { filename: `${id}.jpg`, path: file, width: w, height: h, fileSize: fs.statSync(file).size, mimeType: 'image/jpeg', exif: {} },
  };
}

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memoryink-device-export-'));
  const image = (slotId: string, imageId: string, more: object = {}) => ({ slotId, type: 'image' as const, imageId, ...more });
  const text = (slotId: string, value: string, style?: object) => ({ slotId, type: 'text' as const, text: value, ...(style ? { style } : {}) });
  const duo = (id: string, left: object, right: object, imageId = 'wide') => ({
    id,
    templateId: 'two-portrait',
    content: [image('left', imageId, left), image('right', imageId, right)],
  });
  const wide = await photo('wide', 3000, 2000, (s) => s);
  const turned = await photo('turned', 1600, 1200, (s) => s.withMetadata({ orientation: 6 }));
  const p3 = await photo('p3', 1500, 1500, (s) => s.withIccProfile('p3'));
  const missing: ProjectImage = { ...wide, id: 'missing', metadata: { ...wide.metadata, path: '' } };
  project = {
    id: 'device-export',
    name: 'Gerät & Server',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'x',
    size: { width: 210, height: 210, unit: 'mm' },
    bleed: 3,
    fonts: [],
    images: [wide, turned, p3, missing],
    masters: [
      {
        id: 'm',
        name: 'Alle',
        from: 6,
        background: '#fff3d6',
        backgroundImageId: 'wide',
        backgroundFade: 60,
        pageNumber: { position: 'bottom', align: 'outer' },
        bookTitle: { position: 'top', align: 'center' },
      },
    ],
    cover: {
      id: 'cover',
      templateId: 'title-page',
      content: [
        image('main-image', 'wide', { zoom: 1.4, panX: 0.2, panY: 0.9 }),
        text('title', 'Größe & „Zitat“ – Łódź', { fontFamily: 'Playfair Display', fontStyle: 'italic' }),
        text('subtitle', 'Sommer 2026', { fontFamily: 'Montserrat' }),
      ],
    },
    pages: [
      { id: 'p1', templateId: 'full-bleed', content: [image('main', 'wide')] },
      duo('p2', { rotation: 90 }, { rotation: 270, flipX: true }),
      duo('p3', { rotation: 180, zoom: 1.5, panX: 0.1, panY: 0.3 }, { flipX: true, panX: 0.8 }),
      duo('p4', { filter: 'grayscale' }, { filter: 'sepia', rotation: 90, flipX: true, panX: 0.3 }),
      duo('p5', { fit: 'contain' }, { fit: 'fill' }, 'turned'),
      {
        id: 'p6',
        templateId: 'image-with-caption',
        content: [
          image('main-image', 'p3'),
          text('title', 'Eine Überschrift, die umbrechen darf', { fontFamily: 'Lato' }),
          text('description', 'Erste Zeile\nZweite Zeile mit Zeichen ohne Schrift: 漢', { fontFamily: 'Roboto' }),
        ],
      },
      { id: 'p7', templateId: 'full-bleed', content: [image('main', 'missing')] },
      { id: 'p8', templateId: 'full-bleed', content: [image('main', 'turned')] },
    ],
  } as BookProject;
});

test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Put the project and its originals into IndexedDB and open its export step */
async function openProject(page: Page, settings: Partial<ExportSettings>, choosePlace = true) {
  await page.goto('/');
  await expect(page.locator('input[type="file"]').first()).toBeAttached();
  const images = project.images
    .filter((i) => i.metadata.path)
    .map((i) => ({ ...i.metadata, id: i.id, base64: fs.readFileSync(i.metadata.path).toString('base64') }));
  const stored: BookProject = {
    ...project,
    exportSettings: settings as ExportSettings,
    images: project.images.map((i) => ({ ...i, metadata: { ...i.metadata, path: '' } })),
  };
  await page.evaluate(
    async ({ stored, images }) => {
      const blobs = await Promise.all(images.map(async (i) => (await fetch(`data:${i.mimeType};base64,${i.base64}`)).blob()));
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('memoryink');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction(['projects', 'images'], 'readwrite');
      tx.objectStore('projects').put({ id: stored.id, name: stored.name, updatedAt: new Date().toISOString(), data: JSON.stringify(stored) });
      images.forEach(({ base64: _, ...i }, n) =>
        tx.objectStore('images').put({ id: i.id, projectId: stored.id, blob: blobs[n], filename: i.filename, mimeType: i.mimeType, width: i.width, height: i.height }),
      );
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { stored, images },
  );
  await page.reload();
  await page.getByTestId('saved-projects').getByRole('button', { name: 'Öffnen' }).click();
  await page.getByRole('button', { name: 'Exportieren →' }).click();
  await expect(page.getByRole('heading', { name: 'Druckfertig exportieren' })).toBeVisible();
  if (choosePlace) await page.getByRole('button', { name: 'Auf diesem Gerät' }).click();
}

async function download(page: Page, link: string): Promise<{ name: string; data: Buffer }> {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-result').getByRole('link', { name: link }).click(),
  ]);
  return { name: file.suggestedFilename(), data: fs.readFileSync((await file.path())!) };
}

interface PdfPage {
  size: { width: number; height: number };
  boxes: number[][];
  commands: string;
  fonts: string[];
  images: Buffer[];
}

async function readPdf(data: Uint8Array): Promise<PdfPage[]> {
  const doc = await PDFDocument.load(data);
  return doc.getPages().map((page) => {
    const contents = page.node.Contents()!;
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
    const resources = page.node.Resources()!;
    const entries = (name: string) =>
      (resources.lookupMaybe(PDFName.of(name), PDFDict)?.entries() ?? []).map(([key, ref]) => ({ key: key.asString(), value: doc.context.lookup(ref) }));
    return {
      size: page.getSize(),
      boxes: [page.getTrimBox(), page.getBleedBox()].map((b) => [b.x, b.y, b.width, b.height]),
      commands: streams.map((s) => Buffer.from(decodePDFRawStream(s as InstanceType<typeof PDFRawStream>).decode()).toString('latin1')).join('\n'),
      fonts: entries('Font').map((f) => (f.value as InstanceType<typeof PDFDict>).get(PDFName.of('BaseFont'))!.toString()).sort(),
      images: entries('XObject').map((x) => Buffer.from((x.value as InstanceType<typeof PDFRawStream>).contents)),
    };
  });
}

/** Mean and maximum difference of two JPEGs (0–255) */
async function imageDifference(a: Buffer, b: Buffer): Promise<{ mean: number; max: number }> {
  const [x, y] = await Promise.all([a, b].map((d) => sharp(d).raw().toBuffer({ resolveWithObject: true })));
  expect([x!.info.width, x!.info.height, x!.info.channels]).toEqual([y!.info.width, y!.info.height, y!.info.channels]);
  let sum = 0;
  let max = 0;
  for (let i = 0; i < x!.data.length; i++) {
    const d = Math.abs(x!.data[i]! - y!.data[i]!);
    sum += d;
    if (d > max) max = d;
  }
  return { mean: sum / x!.data.length, max };
}

async function expectSamePdf(device: Uint8Array, server: Uint8Array) {
  const [a, b] = await Promise.all([readPdf(device), readPdf(server)]);
  expect(a.length).toBe(b.length);
  for (const [i, page] of a.entries()) {
    const other = b[i]!;
    expect(page.size, `Seite ${i + 1}: Größe`).toEqual(other.size);
    expect(page.boxes, `Seite ${i + 1}: Boxen`).toEqual(other.boxes);
    expect(page.commands, `Seite ${i + 1}: Zeichenbefehle`).toBe(other.commands);
    expect(page.fonts, `Seite ${i + 1}: Schriften`).toEqual(other.fonts);
    expect(page.images.length, `Seite ${i + 1}: Bilder`).toBe(other.images.length);
    for (const [n, image] of page.images.entries()) {
      const diff = await imageDifference(image, other.images[n]!);
      if (process.env.E2E_VERBOSE) {
        const [m, o] = await Promise.all([image, other.images[n]!].map((d) => sharp(d).metadata()));
        console.log(`Seite ${i + 1} Bild ${n + 1}: ${m!.width}×${m!.height} Ø ${diff.mean.toFixed(2)} max ${diff.max} · ${m!.chromaSubsampling} ${image.length} B / ${o!.chromaSubsampling} ${other.images[n]!.length} B`);
      }
      expect(diff.mean, `Seite ${i + 1}, Bild ${n + 1}: mittlere Abweichung`).toBeLessThan(2);
    }
  }
}

const RGB: Partial<ExportSettings> = { printServiceId: '', target: 'all', coverType: 'hardcover', paperStock: '200gsm', coverWrapMm: 15, coverPanelExtraMm: 5, spineWidthMm: 6, pdfXConformance: 'none', colorProfile: 'sRGB', format: 'pdf', includeCropMarks: true, dpi: 300, quality: 95 };

/** The same export as the server does it */
async function serverExport(settings: Partial<ExportSettings>) {
  const out = path.join(dir, settings.proof ? 'proof' : 'print');
  const result = await exportToPdf(project, templates, out, settings);
  return { ...result, read: (p: string | undefined) => new Uint8Array(fs.readFileSync(p!)) };
}

const issueCodes = (report: { issues: { code: string; page?: number | string }[] }) => report.issues.map((i) => `${i.page ?? ''}:${i.code}`).sort();

test.describe('Export auf diesem Gerät', () => {
  test('RGB-Druckdaten wie vom Server, ohne Upload', async ({ page }) => {
    test.setTimeout(180_000);
    const uploads: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET') uploads.push(r.url());
    });
    await openProject(page, RGB);
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    await expect(page.getByTestId('export-result')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('export-result')).toContainText('Auf diesem Gerät erstellt');

    const server = await serverExport(RGB);
    const cover = await download(page, 'Umschlag');
    const content = await download(page, 'Innenteil');
    expect([cover.name, content.name]).toEqual([server.coverPath, server.contentPath].map((p) => path.basename(p!)));
    await expectSamePdf(cover.data, server.read(server.coverPath));
    await expectSamePdf(content.data, server.read(server.contentPath));

    const report = JSON.parse((await download(page, 'Prüfbericht')).data.toString('utf-8'));
    expect(issueCodes(report)).toEqual(issueCodes(server.report));
    expect(issueCodes(report)).toEqual(expect.arrayContaining(['7:IMAGE_MISSING', '6:TEXT_GLYPH_MISSING']));
    expect(uploads).toEqual([]);
  });

  test('Korrekturabzug wie vom Server, auch bei CMYK-Einstellung', async ({ page }) => {
    test.setTimeout(180_000);
    const settings: Partial<ExportSettings> = { ...RGB, pdfXConformance: 'PDF/X-4:2010', colorProfile: 'CMYK', format: 'pdf-x4' };
    await openProject(page, settings);
    // print data in CMYK need the server
    await expect(page.getByTestId('export-place-hint')).toContainText('PDF/X-4 geht nur auf dem Server');
    await expect(page.getByRole('button', { name: 'PDF exportieren' })).toBeDisabled();

    await page.getByTestId('export-proof').click();
    await expect(page.getByTestId('export-result')).toBeVisible({ timeout: 120_000 });
    const server = await serverExport({ ...settings, proof: true });
    const proof = await download(page, 'Korrekturabzug');
    expect(proof.name).toBe(path.basename(server.proofPath!));
    await expectSamePdf(proof.data, server.read(server.proofPath));
  });

  test('Abbrechen beendet den Export; die Auswahl bleibt auf dem Gerät gespeichert', async ({ page }) => {
    await openProject(page, { ...RGB, dpi: 600 });
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    await page.getByTestId('export-cancel').click();
    await expect(page.getByTestId('export-cancelled')).toBeVisible();
    await expect(page.getByTestId('export-result')).toHaveCount(0);

    await goToExportStep(page, dir);
    await expect(page.getByRole('button', { name: 'Auf diesem Gerät' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Auf dem Server' }).click();
    await expect(page.getByTestId('export-place-hint')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'PDF exportieren' })).toBeEnabled();
  });

  /** A server that demands a login; returns the requests that are not the plain session/capability checks */
  async function serverWithLogin(page: Page): Promise<string[]> {
    const calls: string[] = [];
    const cors = (origin: string) => ({
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'x-memoryink-client, content-type',
      'access-control-allow-methods': 'GET, POST, PUT, DELETE',
    });
    await page.route(/^http:\/\/localhost:3001\//, async (route) => {
      const req = route.request();
      const headers = cors((await req.headerValue('origin')) ?? '*');
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const url = new URL(req.url()).pathname;
      if (url === '/session' && req.method() === 'GET') {
        return route.fulfill({ status: 200, headers, json: { authMode: 'token', authenticated: false } });
      }
      calls.push(`${req.method()} ${url}`);
      return route.fulfill({ status: 401, headers, json: { authMode: 'token' } });
    });
    return calls;
  }

  test('ohne Anmeldung: Vorgabe ist das Gerät, kein Token nötig', async ({ page }) => {
    test.setTimeout(180_000);
    const calls = await serverWithLogin(page);
    await openProject(page, RGB, false);
    await expect(page.getByRole('button', { name: 'Auf diesem Gerät' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('export-login-status')).toHaveCount(0);
    calls.length = 0;
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    await expect(page.getByTestId('export-result')).toContainText('Auf diesem Gerät erstellt', { timeout: 120_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(calls).toEqual([]);
  });

  test('ohne Anmeldung: Korrekturabzug eines CMYK-Buchs, Druckdaten brauchen den Server', async ({ page }) => {
    test.setTimeout(180_000);
    await serverWithLogin(page);
    await openProject(page, { ...RGB, pdfXConformance: 'PDF/X-4:2010', colorProfile: 'CMYK', format: 'pdf-x4' }, false);
    await expect(page.getByRole('button', { name: 'Auf dem Server' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('export-login-status')).toContainText('verlangt eine Anmeldung');
    await expect(page.getByTestId('export-proof-place')).toContainText('Korrekturabzug entsteht auf diesem Gerät');
    await page.getByTestId('export-proof').click();
    await expect(page.getByTestId('export-result')).toContainText('Auf diesem Gerät erstellt', { timeout: 120_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.getByRole('button', { name: 'Anmelden und exportieren' }).click();
    await expect(page.getByRole('dialog', { name: 'Beim Export-Server anmelden' })).toBeVisible();
  });

  test('ohne Verbindung: Export mit allen Schriften aus dem Cache der App', async ({ page, context }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    await openProject(page, RGB, false);
    await context.setOffline(true);
    await page.getByRole('button', { name: 'PDF exportieren' }).click();
    await expect(page.getByTestId('export-result')).toContainText('Auf diesem Gerät erstellt', { timeout: 120_000 });
    const server = await serverExport(RGB);
    await expectSamePdf((await download(page, 'Innenteil')).data, server.read(server.contentPath));
  });
});
