import { PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';

// ============================================
// Neutral colours → DeviceGray (before the CMYK conversion)
// ============================================
//
// Chromium writes every colour as DeviceRGB, black text as `0 0 0 rg`. Converted to CMYK with
// an ICC profile, neutral RGB becomes a four-colour mix (black: about 70/67/67/88 %, ~300 %
// ink) — printers flag that: small black text in four inks blurs with the slightest
// misregistration. DeviceGray, however, is mapped to the black ink only by Ghostscript
// (DeviceGrayToK). So neutral fill/stroke colours of text and vector graphics (r = g = b) are
// rewritten to gray before the conversion. Images are not touched.

/** `r g b rg|RG` with three identical components → `v g|G` */
const NEUTRAL_RGB = /(^|[\s\]>)])((?:\d*\.)?\d+)\s+\2\s+\2\s+(rg|RG)(?=[\s[<(/]|$)/g;
/** PDFKit's form: `/DeviceRGB cs r g b scn` (stroke: CS/SCN) with three identical components */
const NEUTRAL_RGB_SCN = /(^|[\s\]>)])\/DeviceRGB\s+(cs|CS)\s+((?:\d*\.)?\d+)\s+\3\s+\3\s+(scn|SCN)(?=[\s[<(/]|$)/g;

/** Bytes ↔ string one to one (TextDecoder('latin1') would be windows-1252) */
function latin1Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

function latin1Encode(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

export function grayNeutralOperators(content: string): { content: string; count: number } {
  let count = 0;
  const out = content
    .replace(NEUTRAL_RGB, (_m, pre: string, v: string, op: string) => {
      count++;
      return `${pre}${v} ${op === 'rg' ? 'g' : 'G'}`;
    })
    .replace(NEUTRAL_RGB_SCN, (m, pre: string, cs: string, v: string, scn: string) => {
      // only matching pairs (cs…scn / CS…SCN): fill and stroke colour spaces are separate
      if ((cs === 'cs') !== (scn === 'scn')) return m;
      count++;
      return `${pre}${v} ${cs === 'cs' ? 'g' : 'G'}`;
    });
  return { content: out, count };
}

/**
 * Rewrite neutral DeviceRGB colours in all page content streams and form XObjects to DeviceGray.
 * Returns the changed PDF and the number of rewritten operators.
 */
export async function grayNeutralColors(pdfBytes: Uint8Array): Promise<{ pdf: Uint8Array; count: number }> {
  const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  const targets = new Set<PDFRef>();

  for (const page of doc.getPages()) {
    const contents = page.node.get(PDFName.of('Contents'));
    if (contents instanceof PDFRef) targets.add(contents);
    else if (contents && 'asArray' in contents) {
      for (const item of (contents as { asArray(): unknown[] }).asArray()) if (item instanceof PDFRef) targets.add(item);
    }
  }
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) targets.add(ref);
  }

  let total = 0;
  for (const ref of targets) {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    let text: string;
    try {
      text = latin1Decode(decodePDFRawStream(stream).decode());
    } catch {
      continue; // unknown filter: leave as it is
    }
    const { content, count } = grayNeutralOperators(text);
    if (count === 0) continue;
    total += count;
    const dict = stream.dict.clone(doc.context);
    dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    dict.delete(PDFName.of('DecodeParms'));
    const deflated = doc.context.flateStream(latin1Encode(content));
    doc.context.assign(ref, PDFRawStream.of(dict, deflated.contents));
  }

  if (total === 0) return { pdf: pdfBytes, count: 0 };
  return { pdf: await doc.save({ useObjectStreams: false }), count: total };
}
