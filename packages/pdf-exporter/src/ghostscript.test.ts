import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { convertToCmyk, GS_BINARY, supportsPdfXLevels } from './ghostscript.js';
import { readPageBoxes } from './boxes.js';

// Ghostscript PDF/X behaviour (see README, "PDF/X-4"):
//  * every version: the boolean -dPDFX switch writes PDF 1.3 and flattens transparency (X-1a/X-3)
//  * gs ≥ 10.05: -dPDFX=4 writes PDF 1.6 with live transparency (X-4)
// Runs against whatever GHOSTSCRIPT_PATH points to, e.g. the unpacked trixie gs 10.05.1.

const ICC_CANDIDATES = [
  process.env.MEMORYINK_TEST_CMYK_ICC,
  '/usr/share/color/icc/ghostscript/default_cmyk.icc',
].filter((p): p is string => Boolean(p));
const ICC = ICC_CANDIDATES.find((p) => fs.existsSync(p)) ?? '';
const gsVersion = (() => {
  try {
    return execFileSync(GS_BINARY, ['--version']).toString().trim();
  } catch {
    return null;
  }
})();
const gsAvailable = gsVersion !== null && ICC !== '';
const hasX4 = supportsPdfXLevels(gsVersion);

const profile = { path: ICC, identifier: 'Custom', condition: 'Generic CMYK', isFallback: true };

/** Uncompressed text of the file plus all Flate streams (for object streams in PDF 1.5+) */
async function pdfText(file: string): Promise<string> {
  const zlib = await import('node:zlib');
  const bytes = fs.readFileSync(file);
  const raw = bytes.toString('latin1');
  const parts = [raw];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      parts.push(zlib.inflateSync(bytes.subarray(start, end)).toString('latin1'));
    } catch {
      /* not flate */
    }
  }
  return parts.join('\n');
}

describe.skipIf(!gsAvailable)(`Ghostscript ${gsVersion ?? '-'} PDF/X conversion (integration)`, () => {
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-gs-test-'));
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    page.drawRectangle({ x: 20, y: 20, width: 200, height: 200, color: rgb(0.9, 0.1, 0.1) });
    page.drawRectangle({ x: 80, y: 80, width: 200, height: 200, color: rgb(0.1, 0.2, 0.9), opacity: 0.5 });
    page.setBleedBox(0, 0, 300, 300);
    page.setTrimBox(9, 9, 282, 282);
    fs.writeFileSync(path.join(dir, 'in.pdf'), await doc.save());
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function convert(version: string, name: string) {
    const out = path.join(dir, `${name}.pdf`);
    await convertToCmyk({
      inputPath: path.join(dir, 'in.pdf'),
      outputPath: out,
      title: 'Test',
      profile,
      pdfxVersion: version,
      jpegQuality: 90,
      workDir: dir,
    });
    return out;
  }

  it.each(['PDF/X-3:2002', 'PDF/X-1a:2001'])(
    'writes %s as PDF 1.3 with output intent, page boxes and flattened transparency',
    async (version) => {
      const out = await convert(version, version.slice(6, 8).replace(':', ''));
      const bytes = fs.readFileSync(out);
      const text = bytes.toString('latin1');
      expect(text.startsWith('%PDF-1.3')).toBe(true);
      expect(text).toMatch(new RegExp(`GTS_PDFXVersion\\s*\\(${version.replace(/[/.]/g, '\\$&')}\\)`));
      expect(text).toContain('/GTS_PDFX');
      // live transparency (constant alpha) is gone — fine for X-1a/X-3
      expect(text).not.toMatch(/\/ca\s+0?\.5/);
      const [b] = await readPageBoxes(bytes);
      expect(b!.trim).toBeTruthy();
      expect(b!.trim!.x).toBeCloseTo(3.175, 1); // 9 pt in mm
      expect(b!.bleed).toBeTruthy();
    },
    60_000,
  );

  it.skipIf(!hasX4)('writes PDF/X-4 as PDF 1.6 with live transparency and output intent', async () => {
    const out = await convert('PDF/X-4:2010', 'x4');
    const bytes = fs.readFileSync(out);
    expect(bytes.toString('latin1', 0, 8)).toMatch(/^%PDF-1\.[6-7]/);
    const text = await pdfText(out);
    expect(text).toMatch(/\/ca\s+0?\.5/); // transparency is kept
    expect(text).toContain('/OutputIntents');
    expect(text).toMatch(/\/S\s*\/GTS_PDFX/);
    expect(text).toMatch(/GTS_PDFXVersion\s*\(PDF\/X-4\)/);
    expect(text).toMatch(/pdfxid:GTS_PDFXVersion=['"]PDF\/X-4['"]|<pdfxid:GTS_PDFXVersion>PDF\/X-4</);
    expect(text).not.toContain('/DeviceRGB');
    const [b] = await readPageBoxes(bytes);
    expect(b!.trim!.x).toBeCloseTo(3.175, 1); // 9 pt in mm
    expect(b!.bleed).toBeTruthy();
  }, 60_000);

  it.skipIf(hasX4)('refuses PDF/X-4 on Ghostscript < 10.05', async () => {
    await expect(convert('PDF/X-4:2010', 'x4-old')).rejects.toThrow(/10\.05/);
  }, 60_000);
});
