import PDFDocument from 'pdfkit';
import { CROP_MARK_LENGTH_MM, DEFAULT_FONT_FAMILY, type MmRect, type TextStyle } from '@memoryink/core';
import type { RenderElement, RenderPage, RenderText } from './layout.js';
import { cssColorOr, type RgbaColor } from './css-color.js';
import { FontFaceCatalog, faceCovers, resolveBundledFamily, type FontFace, type FontSource, type FontStyleName, type FontWeight } from './font-faces.js';
import { layoutText } from './text-layout.js';

// ============================================
// PDF rendering with PDFKit
// ============================================
//
// Draws the render model (layout.ts) directly into a PDF — the same result the HTML renderer
// (html.ts + Chromium) produces, without a browser. No Node APIs: fonts and prepared images
// come from the caller (file system on the server, IndexedDB/fetch in the browser).

/** Bytes of a prepared image (JPEG or PNG) referenced by RenderImage.src */
export interface ImageSource {
  load(src: string): Promise<Uint8Array>;
}

export interface PdfkitRenderOptions {
  title: string;
  fonts: FontSource;
  images: ImageSource;
}

/** A slot text that does not fit its box */
export interface RenderedOverflow {
  page: number | 'cover';
  slotId: string;
}

/** Characters of a text that none of the bundled fonts has */
export interface MissingGlyphs {
  page?: number | 'cover';
  slotId?: string;
  chars: string[];
}

export interface PdfkitRenderResult {
  pdf: Uint8Array;
  overflow: RenderedOverflow[];
  missing: MissingGlyphs[];
}

/** Height of the footer band below a proof page (mm) — same as html.ts */
const PROOF_FOOTER_MM = 8;
const PT_PER_MM = 72 / 25.4;
const PX_PER_PT = 96 / 72;
const pt = (mm: number) => mm * PT_PER_MM;

type Doc = PDFKit.PDFDocument;

/** PDFKit's current font (not part of its typings) */
interface PdfkitFont {
  ascender: number;
  descender: number;
}

/** An image opened once by PDFKit and drawn any number of times (typings lack openImage) */
interface OpenedImage {
  width: number;
  height: number;
}

function openImage(doc: Doc, data: Uint8Array): OpenedImage {
  return (doc as unknown as { openImage(src: Uint8Array): OpenedImage }).openImage(data);
}

function drawImage(doc: Doc, img: OpenedImage, x: number, y: number, size: { width: number; height: number }): void {
  doc.image(img as unknown as Buffer, x, y, size);
}

function fill(doc: Doc, color: RgbaColor): Doc {
  return doc.fillColor([color.r, color.g, color.b], color.alpha);
}

/** Registered PDFKit fonts per face key */
class FontRegistry {
  private readonly registered = new Set<string>();
  constructor(
    private readonly doc: Doc,
    private readonly catalog: FontFaceCatalog,
  ) {}

  async ensure(family: string, face: FontFace): Promise<string> {
    if (!this.registered.has(face.key)) {
      const data = await this.catalog.fileFor(family, face);
      this.doc.registerFont(face.key, data as unknown as Buffer);
      this.registered.add(face.key);
    }
    return face.key;
  }
}

interface FaceSet {
  family: string;
  faces: FontFace[];
}

/** Faces for a text: its family first, then the default font as fallback */
async function faceSets(catalog: FontFaceCatalog, style: TextStyle): Promise<FaceSet[]> {
  const weight: FontWeight = style.fontWeight === 'bold' ? 700 : 400;
  const fontStyle: FontStyleName = style.fontStyle === 'italic' ? 'italic' : 'normal';
  const family = resolveBundledFamily(style.fontFamily);
  const sets: FaceSet[] = [{ family, faces: await catalog.facesFor(family, weight, fontStyle) }];
  if (family !== DEFAULT_FONT_FAMILY) {
    sets.push({ family: DEFAULT_FONT_FAMILY, faces: await catalog.facesFor(DEFAULT_FONT_FAMILY, weight, fontStyle) });
  }
  return sets;
}

/** Register every face needed for `text`; returns code point → face key */
async function facesForText(text: string, sets: FaceSet[], fonts: FontRegistry): Promise<Map<number, string>> {
  const byCodePoint = new Map<number, string>();
  for (const ch of new Set(Array.from(text + ' '))) {
    const cp = ch.codePointAt(0)!;
    for (const set of sets) {
      const face = set.faces.find((f) => faceCovers(f, cp));
      if (face) {
        byCodePoint.set(cp, await fonts.ensure(set.family, face));
        break;
      }
    }
  }
  return byCodePoint;
}

/** Centre-rotated drawing like CSS transform: rotate(…) with transform-origin: center */
function withRotation(doc: Doc, rect: MmRect, rotation: number | undefined, draw: () => void): void {
  doc.save();
  if (rotation) doc.rotate(rotation, { origin: [pt(rect.x + rect.width / 2), pt(rect.y + rect.height / 2)] });
  draw();
  doc.restore();
}

function clipTo(doc: Doc, rect: MmRect): void {
  doc.rect(pt(rect.x), pt(rect.y), pt(rect.width), pt(rect.height)).clip();
}

interface TextResult {
  overflow: boolean;
  missing: string[];
}

/**
 * Draw a text box like the editor's CSS: flex box (vertical alignment), a full-width span
 * with text-align, line-height × font-size per line, overflow hidden.
 */
async function drawText(
  doc: Doc,
  el: Pick<RenderText, 'rect' | 'text' | 'style' | 'rotation'>,
  catalog: FontFaceCatalog,
  fonts: FontRegistry,
): Promise<TextResult> {
  const style = el.style;
  const size = Number(style.fontSize) > 0 ? Number(style.fontSize) : 12;
  const lineHeight = (Number(style.lineHeight) > 0 ? Number(style.lineHeight) : 1.4) * size;
  const sets = await faceSets(catalog, style);
  const faces = await facesForText(el.text, sets, fonts);
  const primary = faces.get(0x20) ?? [...faces.values()][0];
  if (!primary) return { overflow: false, missing: [] };

  const box = { x: pt(el.rect.x), y: pt(el.rect.y), width: pt(el.rect.width), height: pt(el.rect.height) };
  const layout = layoutText(el.text, box.width, {
    faceFor: (cp) => faces.get(cp) ?? null,
    width: (text, face) => doc.font(face).fontSize(size).widthOfString(text),
  });

  // Baseline inside a line box as in Blink: ascent/descent of the primary font rounded to px,
  // the rest of the line height split evenly above and below (half-leading)
  doc.font(primary).fontSize(size);
  const metrics = (doc as unknown as { _font: PdfkitFont })._font;
  const sizePx = size * PX_PER_PT;
  const ascent = Math.round((metrics.ascender / 1000) * sizePx) / PX_PER_PT;
  const descent = Math.round((-metrics.descender / 1000) * sizePx) / PX_PER_PT;
  const halfLeading = (lineHeight - (ascent + descent)) / 2;

  const contentHeight = layout.lines.length * lineHeight;
  const vAlign = style.verticalAlign === 'top' ? 0 : style.verticalAlign === 'bottom' ? 1 : 0.5;
  const hAlign = style.align === 'left' ? 0 : style.align === 'right' ? 1 : 0.5;
  const top = box.y + (box.height - contentHeight) * vAlign;

  withRotation(doc, el.rect, el.rotation, () => {
    clipTo(doc, el.rect);
    fill(doc, cssColorOr(style.color, '#000000'));
    layout.lines.forEach((line, i) => {
      const baseline = top + i * lineHeight + halfLeading + ascent;
      // lines entirely outside the box are clipped anyway
      if (baseline - ascent > box.y + box.height || baseline + descent < box.y) return;
      let x = box.x + (box.width - line.width) * hAlign;
      for (const run of line.runs) {
        if (run.text.trim()) {
          doc.font(run.face).fontSize(size).text(run.text, x, baseline, { lineBreak: false, baseline: 'alphabetic' });
        }
        x += run.width;
      }
    });
  });

  // as measured in Chromium: content taller (or wider) than the box by more than half a pixel
  const overflow = (contentHeight - box.height) * PX_PER_PT > 0.5 || layout.tooWide;
  return { overflow, missing: layout.missing };
}

async function drawElement(
  doc: Doc,
  el: RenderElement,
  catalog: FontFaceCatalog,
  fonts: FontRegistry,
  image: (src: string) => Promise<OpenedImage | null>,
): Promise<TextResult | null> {
  switch (el.kind) {
    case 'rect':
      doc.save();
      fill(doc, cssColorOr(el.color, '#ffffff'));
      doc.rect(pt(el.rect.x), pt(el.rect.y), pt(el.rect.width), pt(el.rect.height)).fill();
      doc.restore();
      return null;
    case 'image': {
      const img = await image(el.src);
      if (!img) throw new Error(`Bild konnte nicht gerendert werden: ${el.src}`);
      withRotation(doc, el.rect, el.rotation, () => {
        clipTo(doc, el.rect);
        const box = { x: pt(el.rect.x), y: pt(el.rect.y), width: pt(el.rect.width), height: pt(el.rect.height) };
        if (el.objectFit === 'contain') {
          const scale = Math.min(box.width / img.width, box.height / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          drawImage(doc, img, box.x + (box.width - w) / 2, box.y + (box.height - h) / 2, { width: w, height: h });
        } else {
          drawImage(doc, img, box.x, box.y, { width: box.width, height: box.height });
        }
      });
      return null;
    }
    case 'text':
      return drawText(doc, el, catalog, fonts);
  }
}

/** Crop and fold marks in the slug, starting outside the bleed — same geometry as html.ts */
function drawCropMarks(doc: Doc, page: RenderPage): void {
  const g = page.geometry;
  if (!page.cropMarks || g.slug <= 0) return;
  const t = g.trimBox;
  const gap = g.bleed + 1;
  const len = Math.min(CROP_MARK_LENGTH_MM, g.slug - 1);
  const left = t.x;
  const right = t.x + t.width;
  const top = t.y;
  const bottom = t.y + t.height;

  doc.save();
  doc.lineWidth(pt(0.1)).strokeColor([0, 0, 0]).lineCap('butt');
  const line = (x1: number, y1: number, x2: number, y2: number) => doc.moveTo(pt(x1), pt(y1)).lineTo(pt(x2), pt(y2)).stroke();
  for (const x of [left, right]) {
    line(x, top - gap, x, top - gap - len);
    line(x, bottom + gap, x, bottom + gap + len);
  }
  for (const y of [top, bottom]) {
    const gapLeft = t.x - g.bleedBox.x + 1;
    const gapRight = g.bleedBox.x + g.bleedBox.width - right + 1;
    line(left - gapLeft, y, left - gapLeft - len, y);
    line(right + gapRight, y, right + gapRight + len, y);
  }
  for (const x of page.foldMarksX ?? []) {
    line(x, top - gap, x, top - gap - len);
    line(x, bottom + gap, x, bottom + gap + len);
  }
  doc.restore();
}

/** Render pages into one PDF (pages may differ in size) */
export async function renderPagesWithPdfkit(pages: RenderPage[], opts: PdfkitRenderOptions): Promise<PdfkitRenderResult> {
  const doc = new PDFDocument({
    autoFirstPage: false,
    pdfVersion: '1.4',
    info: { Title: opts.title, Creator: 'MemoryInk' },
    // no initial Helvetica: never used, and the browser build of PDFKit does not include it
    font: null as unknown as string,
  });
  const chunks: Uint8Array[] = [];
  doc.on('data', (chunk: Uint8Array) => chunks.push(chunk));
  const ended = new Promise<void>((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });

  const catalog = new FontFaceCatalog(opts.fonts);
  const fonts = new FontRegistry(doc, catalog);
  const images = new Map<string, Promise<OpenedImage | null>>();
  const image = (src: string) => {
    let pending = images.get(src);
    if (!pending) {
      pending = opts.images.load(src).then(
        (data) => openImage(doc, data),
        () => null,
      );
      images.set(src, pending);
    }
    return pending;
  };

  const overflow: RenderedOverflow[] = [];
  const missing: MissingGlyphs[] = [];

  for (const page of pages) {
    const g = page.geometry;
    const t = g.trimBox;
    const proof = page.proof;
    const size = proof ? { width: t.width, height: t.height + PROOF_FOOTER_MM } : { width: g.mediaWidth, height: g.mediaHeight };
    doc.addPage({ size: [pt(size.width), pt(size.height)], margin: 0 });

    doc.save();
    if (proof) {
      // trim area only, shifted to the page origin
      doc.rect(0, 0, pt(t.width), pt(t.height)).clip();
      doc.translate(pt(-t.x), pt(-t.y));
    }
    fill(doc, cssColorOr(page.background, '#ffffff'));
    doc.rect(pt(g.bleedBox.x), pt(g.bleedBox.y), pt(g.bleedBox.width), pt(g.bleedBox.height)).fill();
    for (const el of page.elements) {
      const result = await drawElement(doc, el, catalog, fonts, image);
      if (!result || el.kind !== 'text') continue;
      if (result.overflow && el.check) overflow.push({ ...el.check });
      if (result.missing.length > 0) missing.push({ page: el.check?.page, slotId: el.check?.slotId, chars: result.missing });
    }
    doc.restore();

    if (proof) {
      // footer band: grey rule on top, note left and right (7 pt default font, grey)
      doc.save();
      fill(doc, cssColorOr('#bbbbbb', '#bbbbbb'));
      doc.rect(0, pt(t.height), pt(t.width), pt(0.2)).fill();
      doc.restore();
      const band = { y: t.height + 0.2, height: PROOF_FOOTER_MM - 0.2 };
      const footerStyle: TextStyle = { fontSize: 7, color: '#666666', verticalAlign: 'middle', lineHeight: 1.2 };
      const half = (t.width - 2 - 4) / 2;
      await drawText(doc, { rect: { x: 1, y: band.y, width: half, height: band.height }, text: proof.left, style: { ...footerStyle, align: 'left' } }, catalog, fonts);
      await drawText(
        doc,
        { rect: { x: 1 + half + 4, y: band.y, width: half, height: band.height }, text: proof.right, style: { ...footerStyle, align: 'right' } },
        catalog,
        fonts,
      );
    } else {
      drawCropMarks(doc, page);
    }
  }

  doc.end();
  await ended;
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const pdf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    pdf.set(c, offset);
    offset += c.length;
  }
  return { pdf, overflow, missing };
}
