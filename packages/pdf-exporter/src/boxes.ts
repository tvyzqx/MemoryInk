import { PDFArray, PDFDocument, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFStream, PDFString } from 'pdf-lib';
import type { MmRect, PageGeometry } from '@memoryink/core';

/** pdf-lib keeps getInfoDict() private */
function infoDict(doc: PDFDocument): PDFDict {
  return (doc as unknown as { getInfoDict(): PDFDict }).getInfoDict();
}

// ============================================
// Page boxes (TrimBox / BleedBox) and document info
// ============================================
//
// Print services and PDF/X require TrimBox (final size) and BleedBox on every
// page. Chromium only writes a MediaBox, so we add them afterwards. Positions
// are scaled against the MediaBox Chromium actually produced (it rounds page
// sizes slightly), keeping boxes consistent with the rendered content.

export interface BoxOptions {
  title?: string;
  /** Keep the PDF compatible with PDF 1.3/1.4 readers (no object streams) */
  compatible?: boolean;
}

const PT_PER_MM = 72 / 25.4;

/**
 * Convert a top-left based mm rectangle into PDF user space.
 * Chromium lays out content in exact CSS millimetres from the top-left corner,
 * but rounds the page size slightly — so boxes are anchored at the top edge of
 * the actual MediaBox and keep their exact millimetre size.
 */
function toPdfRect(r: MmRect, mediaTopPt: number, mediaLeftPt: number) {
  return {
    x: mediaLeftPt + r.x * PT_PER_MM,
    y: mediaTopPt - (r.y + r.height) * PT_PER_MM,
    width: r.width * PT_PER_MM,
    height: r.height * PT_PER_MM,
  };
}

export async function applyPageBoxes(
  pdfBytes: Uint8Array,
  geometries: PageGeometry[],
  options: BoxOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const pages = doc.getPages();

  if (pages.length !== geometries.length) {
    throw new Error(
      `Seitenanzahl im PDF (${pages.length}) passt nicht zur erwarteten Anzahl (${geometries.length}).`,
    );
  }

  pages.forEach((page, i) => {
    const g = geometries[i]!;
    const media = page.getMediaBox();
    const top = media.y + media.height;
    const trim = toPdfRect(g.trimBox, top, media.x);
    const bleed = toPdfRect(g.bleedBox, top, media.x);
    page.setTrimBox(trim.x, trim.y, trim.width, trim.height);
    page.setBleedBox(bleed.x, bleed.y, bleed.width, bleed.height);
    // CropBox = MediaBox so viewers show the slug with crop marks
    page.setCropBox(media.x, media.y, media.width, media.height);
  });

  if (options.title) {
    doc.setTitle(options.title, { showInWindowTitleBar: true });
  }
  doc.setCreator('MemoryInk');
  doc.setProducer('MemoryInk PDF Exporter');
  // PDF/X requires the Trapped key
  infoDict(doc).set(PDFName.of('Trapped'), PDFName.of('False'));

  return doc.save({ useObjectStreams: !options.compatible });
}

/** Read the page boxes of a PDF (in mm) — used by tests and the preflight report */
export async function readPageBoxes(pdfBytes: Uint8Array): Promise<
  {
    media: MmRect;
    trim: MmRect | null;
    bleed: MmRect | null;
  }[]
> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const toMm = (v: number) => (v / 72) * 25.4;
  const conv = (r: { x: number; y: number; width: number; height: number }): MmRect => ({
    x: toMm(r.x),
    y: toMm(r.y),
    width: toMm(r.width),
    height: toMm(r.height),
  });
  return doc.getPages().map((p) => {
    const hasTrim = p.node.get(PDFName.of('TrimBox')) !== undefined;
    const hasBleed = p.node.get(PDFName.of('BleedBox')) !== undefined;
    return {
      media: conv(p.getMediaBox()),
      trim: hasTrim ? conv(p.getTrimBox()) : null,
      bleed: hasBleed ? conv(p.getBleedBox()) : null,
    };
  });
}

/** Read Info dictionary string entries (e.g. GTS_PDFXVersion) */
export async function readInfo(pdfBytes: Uint8Array, key: string): Promise<string | undefined> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const v = infoDict(doc).get(PDFName.of(key));
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return v?.toString();
}

export interface PdfFontInfo {
  /** BaseFont without subset prefix ("" if a Type3 font has no name) */
  name: string;
  /** Font type, e.g. "Type3", "TrueType", "Type0/CIDFontType2", "Type1" */
  type: string;
  /** Font program embedded (FontFile/FontFile2/FontFile3); Type3 glyphs are always embedded */
  embedded: boolean;
}

/** All fonts used on the pages (incl. form XObjects one level deep), with type and embedding */
export async function readFonts(pdfBytes: Uint8Array): Promise<PdfFontInfo[]> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const result = new Map<string, PdfFontInfo>();
  const nameOf = (v: PDFName | undefined) => v?.decodeText().replace(/^\/?[A-Z]{6}\+/, '');
  const hasFontFile = (d: PDFDict | undefined) =>
    !!d && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => d.has(PDFName.of(k)));

  const visitResources = (resources: PDFDict | undefined, depth: number) => {
    if (!resources) return;
    const fonts = resources.lookupMaybe(PDFName.of('Font'), PDFDict);
    for (const [, ref] of fonts?.entries() ?? []) {
      const font = doc.context.lookupMaybe(ref, PDFDict);
      if (!font) continue;
      const subtype = font.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '?';
      let descriptor = font.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      let type = subtype;
      if (subtype === 'Type0') {
        const descendants = font.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray);
        const cid = descendants ? doc.context.lookupMaybe(descendants.get(0), PDFDict) : undefined;
        type = `Type0/${cid?.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() ?? '?'}`;
        descriptor = cid?.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict);
      }
      // Type3 fonts carry the name (if at all) in /Name or the descriptor
      const name =
        nameOf(font.lookupMaybe(PDFName.of('BaseFont'), PDFName)) ??
        nameOf(descriptor?.lookupMaybe(PDFName.of('FontName'), PDFName)) ??
        nameOf(font.lookupMaybe(PDFName.of('Name'), PDFName)) ??
        '';
      const info = { name, type, embedded: subtype === 'Type3' || hasFontFile(descriptor) };
      result.set(`${name}|${type}|${info.embedded}`, info);
    }
    if (depth > 0) {
      const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
      for (const [, ref] of xobjects?.entries() ?? []) {
        const xo = doc.context.lookup(ref);
        if (xo instanceof PDFRawStream || xo instanceof PDFStream) {
          visitResources(xo.dict.lookupMaybe(PDFName.of('Resources'), PDFDict), depth - 1);
        }
      }
    }
  };
  for (const page of doc.getPages()) visitResources(page.node.Resources(), 2);
  return [...result.values()];
}

/** Names of all fonts used on the pages (BaseFont, subset prefix removed) */
export async function readFontNames(pdfBytes: Uint8Array): Promise<string[]> {
  return [...new Set((await readFonts(pdfBytes)).map((f) => f.name).filter(Boolean))];
}
