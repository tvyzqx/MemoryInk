#!/usr/bin/env node
// Test files for an external PDF/X check (Acrobat Preflight, callas pdfToolbox, print service upload).
// See docs/pdfx-pruefung.md. Usage (after `pnpm build`):
//
//   GHOSTSCRIPT_PATH=/path/to/gs node packages/pdf-exporter/scripts/pdfx-samples.mjs [output dir]
//
// Writes one folder per variant (RGB, PDF/X-1a, PDF/X-3, PDF/X-4, layflat spreads, proof) and
// PRUEFPROTOKOLL.md with what was checked locally (boxes, PDF/X version, fonts, ink coverage).

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  closeBrowser,
  exportToPdf,
  ghostscriptVersion,
  readFonts,
  readInfo,
  readPageBoxes,
  resolveCmykProfile,
} from '../dist/index.js';

const run = promisify(execFile);
const GS = process.env.GHOSTSCRIPT_PATH || 'gs';
const outDir = path.resolve(process.argv[2] ?? 'pdfx-samples');

/** "Lato-Regular-latin (Type0/CIDFontType2)" …; Type3 fonts are flagged (some preflights warn) */
function fontLine(fonts) {
  if (fonts.length === 0) return '–';
  return fonts
    .map((f) => `${f.name || '(ohne Namen)'} (${f.type}${f.embedded ? '' : ', NICHT eingebettet'})`)
    .join(', ');
}

// ---- Test material ----------------------------------------------------------

async function photo(name, w, h, from, to) {
  // diagonal gradient with a light and a dark patch — tests tonal range and resampling
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${w * 0.3}" cy="${h * 0.4}" r="${h * 0.18}" fill="#f6d7c3"/>
    <rect x="${w * 0.6}" y="${h * 0.55}" width="${w * 0.25}" height="${h * 0.3}" fill="#1b1b1b"/>
  </svg>`;
  const file = path.join(outDir, 'bilder', `${name}.jpg`);
  await sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toFile(file);
  return {
    id: name,
    used: true,
    metadata: { filename: `${name}.jpg`, path: file, width: w, height: h, fileSize: 0, mimeType: 'image/jpeg', exif: {} },
  };
}

const templates = new Map(
  [
    { id: 'vollbild', name: 'Vollbild', category: 'test', slots: [{ id: 'bild', type: 'image', x: 0, y: 0, width: 100, height: 100 }] },
    {
      id: 'bild-text',
      name: 'Bild + Text',
      category: 'test',
      background: '#f3ece0',
      slots: [
        { id: 'bild', type: 'image', x: 0, y: 0, width: 100, height: 62 },
        { id: 'titel', type: 'text', x: 12, y: 68, width: 76, height: 10, textStyle: { fontFamily: 'Playfair Display', fontSize: 22, color: '#000000' } },
        { id: 'text', type: 'text', x: 12, y: 79, width: 76, height: 14, textStyle: { fontFamily: 'Lato', fontSize: 8, color: '#000000', align: 'left', verticalAlign: 'top' } },
      ],
    },
    {
      id: 'zwei',
      name: 'Zwei Bilder',
      category: 'test',
      background: '#1f3b57',
      slots: [
        { id: 'a', type: 'image', x: 12, y: 10, width: 76, height: 38, imageFit: 'contain' },
        { id: 'b', type: 'image', x: 12, y: 52, width: 76, height: 38 },
        { id: 'farbe', type: 'text', x: 12, y: 91, width: 76, height: 6, textStyle: { fontFamily: 'Montserrat', fontSize: 10, color: '#e8b04a' } },
      ],
    },
    {
      id: 'titel',
      name: 'Titel',
      category: 'test',
      slots: [
        { id: 'bild', type: 'image', x: 0, y: 0, width: 100, height: 75 },
        { id: 'titel', type: 'text', x: 10, y: 80, width: 80, height: 12, textStyle: { fontFamily: 'Playfair Display', fontSize: 28, color: '#000000' } },
      ],
    },
  ].map((t) => [t.id, t]),
);

async function project() {
  const imgs = [
    await photo('see', 4200, 2800, '#3d7cc9', '#c9e3f5'),
    await photo('wald', 3000, 4000, '#1f5a2e', '#b7d77a'),
    await photo('abend', 4000, 3000, '#7a2b4a', '#f4a259'),
  ];
  const body = 'Kleiner Fließtext in 8 pt, Schwarz: muss nur mit K gedruckt werden (keine vier Farben). '.repeat(2);
  const pages = [];
  for (let i = 0; i < 26; i++) {
    const img = imgs[i % 3].id;
    const kind = i % 3;
    if (kind === 0) pages.push({ id: `s${i}`, templateId: 'vollbild', content: [{ slotId: 'bild', type: 'image', imageId: img }] });
    else if (kind === 1)
      pages.push({
        id: `s${i}`,
        templateId: 'bild-text',
        content: [
          { slotId: 'bild', type: 'image', imageId: img, zoom: 1.3, panX: 0.3, panY: 0.6 },
          { slotId: 'titel', type: 'text', text: `Kapitel ${i}` },
          { slotId: 'text', type: 'text', text: body },
        ],
      });
    else
      pages.push({
        id: `s${i}`,
        templateId: 'zwei',
        content: [
          { slotId: 'a', type: 'image', imageId: imgs[(i + 1) % 3].id },
          { slotId: 'b', type: 'image', imageId: img, filter: i % 2 ? 'sepia' : 'grayscale' },
          { slotId: 'farbe', type: 'text', text: 'Farbiger Text auf farbiger Fläche' },
        ],
      });
  }
  return {
    id: 'pdfx-test',
    name: 'PDFX-Test',
    createdAt: new Date(),
    updatedAt: new Date(),
    bookTemplateId: 'test',
    size: { width: 210, height: 210, unit: 'mm' },
    bleed: 3,
    fonts: ['Playfair Display', 'Lato', 'Montserrat'],
    images: imgs,
    cover: { id: 'cover', templateId: 'titel', content: [{ slotId: 'bild', type: 'image', imageId: 'see' }, { slotId: 'titel', type: 'text', text: 'PDF/X-Testbuch' }] },
    backCover: { id: 'back', templateId: 'vollbild', background: '#1f3b57', content: [{ slotId: 'bild', type: 'image', imageId: 'abend' }] },
    pages,
  };
}

// ---- Local checks -------------------------------------------------------------

const mm = (v) => `${Math.round(v * 10) / 10}`;

async function inkCoverage(file) {
  const { stdout } = await run(GS, ['-q', '-o', '-', '-sDEVICE=inkcov', file], { maxBuffer: 1 << 24 });
  return stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).slice(0, 4).map(Number));
}

async function describe(file, cmyk) {
  const bytes = await fs.readFile(file);
  const head = bytes.toString('latin1', 0, 8);
  const boxes = await readPageBoxes(bytes);
  const b = boxes[0];
  const lines = [
    `- Datei: \`${path.relative(outDir, file)}\` (${Math.round(bytes.length / 1024)} KB, ${head.trim()}, ${boxes.length} Seite(n))`,
    `- MediaBox ${mm(b.media.width)} × ${mm(b.media.height)} mm, TrimBox ${b.trim ? `${mm(b.trim.width)} × ${mm(b.trim.height)} mm bei (${mm(b.trim.x)}, ${mm(b.trim.y)})` : 'fehlt'}, BleedBox ${b.bleed ? `${mm(b.bleed.width)} × ${mm(b.bleed.height)} mm` : 'fehlt'}`,
    `- GTS_PDFXVersion: ${(await readInfo(bytes, 'GTS_PDFXVersion')) ?? '–'}`,
    `- Schriften: ${fontLine(await readFonts(bytes))}`,
    `- DeviceRGB im Dokument: ${bytes.includes('/DeviceRGB') ? 'ja' : 'nein'}, OutputIntents: ${bytes.includes('/OutputIntents') ? 'ja' : 'nein'}`,
  ];
  if (cmyk) {
    const ink = await inkCoverage(file);
    const max = ink.reduce((m, p) => Math.max(m, p[0] + p[1] + p[2] + p[3]), 0);
    lines.push(`- Mittlere Farbdeckung (inkcov) je Seite höchstens ${Math.round(max * 100)} % (Summe C+M+Y+K, Seitenmittel — kein Ersatz für die Prüfung des Gesamtfarbauftrags)`);
  }
  return lines.join('\n');
}

// ---- Run ------------------------------------------------------------------------

const variants = [
  { dir: '1-rgb', title: 'RGB (Fotobuch-Dienste)', settings: { pdfXConformance: 'none', colorProfile: 'sRGB' } },
  { dir: '2-pdfx1a', title: 'PDF/X-1a:2001', settings: { pdfXConformance: 'PDF/X-1a:2001', colorProfile: 'CMYK' }, cmyk: true },
  { dir: '3-pdfx3', title: 'PDF/X-3:2002', settings: { pdfXConformance: 'PDF/X-3:2002', colorProfile: 'CMYK' }, cmyk: true },
  { dir: '4-pdfx4', title: 'PDF/X-4:2010', settings: { pdfXConformance: 'PDF/X-4:2010', colorProfile: 'CMYK' }, cmyk: true },
  {
    dir: '5-pdfx4-layflat',
    title: 'PDF/X-4, Doppelseiten (Layflat), Hardcover',
    settings: { pdfXConformance: 'PDF/X-4:2010', colorProfile: 'CMYK', pageLayout: 'spreads', coverType: 'hardcover', coverWrapMm: 15 },
    cmyk: true,
  },
  { dir: '6-korrekturabzug', title: 'Korrekturabzug (nicht für den Druck)', settings: { proof: true } },
];

await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(path.join(outDir, 'bilder'), { recursive: true });
const gs = await ghostscriptVersion();
const profile = gs ? await resolveCmykProfile() : null;
const book = await project();
const report = [
  '# PDF/X-Testdateien — lokales Prüfprotokoll',
  '',
  `Erzeugt: ${new Date().toISOString()} · Ghostscript: ${gs ?? 'nicht gefunden'} · CMYK-Profil: ${profile ? path.basename(profile.path) : '–'}${profile?.isFallback ? ' (**generisches Ersatzprofil**, für verbindliche Farben MEMORYINK_CMYK_ICC auf ISOcoated_v2_eci.icc setzen)' : ''}`,
  '',
  'Buch: 210 × 210 mm, 3 mm Beschnitt, 26 Innenseiten, Umschlag mit Rückseite; Vollbilder, Bild + Text (8 pt schwarz), Bilder mit contain, Schwarzweiß/Sepia, farbiger Text auf Farbfläche, Seitenfarben. Checkliste: docs/pdfx-pruefung.md',
  '',
];

try {
  for (const v of variants) {
    if (v.cmyk && !profile) {
      report.push(`## ${v.title}`, '', 'Übersprungen: kein Ghostscript/CMYK-Profil.', '');
      continue;
    }
    const dir = path.join(outDir, v.dir);
    const res = await exportToPdf(book, templates, dir, { spineText: 'PDF/X-Testbuch', printServiceId: undefined, ...v.settings });
    report.push(`## ${v.title}`, '');
    report.push(`Prüfbericht: \`${path.relative(outDir, res.reportPath)}\` — ${res.report.colorSpace}${res.report.pdfx ? `, ${res.report.pdfx}` : ''}, ${res.report.issues.length} Hinweis(e): ${[...new Set(res.report.issues.map((i) => i.code))].join(', ') || '–'}`, '');
    for (const file of [res.coverPath, res.contentPath, res.proofPath].filter(Boolean)) {
      report.push(await describe(file, v.cmyk), '');
    }
    console.log(`✓ ${v.title}`);
  }
} finally {
  await closeBrowser();
}
await fs.writeFile(path.join(outDir, 'PRUEFPROTOKOLL.md'), report.join('\n'), 'utf-8');
console.log(`\nTestdateien und Protokoll: ${outDir}`);
