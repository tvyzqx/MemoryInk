import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import { convertToCmyk, GS_BINARY } from './ghostscript.js';

// Documents why PDF/X-4 currently falls back to PDF/X-3 (see README, "PDF/X-4"):
// Ghostscript's -dPDFX switch always writes PDF 1.3 and flattens transparency,
// while PDF/X-4 requires live transparency (PDF ≥ 1.6).

const ICC = '/usr/share/color/icc/ghostscript/default_cmyk.icc';
const gsAvailable = (() => {
  try {
    execFileSync(GS_BINARY, ['--version']);
    return fs.existsSync(ICC);
  } catch {
    return false;
  }
})();

describe.skipIf(!gsAvailable)('Ghostscript PDF/X conversion (integration)', () => {
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-gs-test-'));
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    page.drawRectangle({ x: 20, y: 20, width: 200, height: 200, color: rgb(0.9, 0.1, 0.1) });
    page.drawRectangle({ x: 80, y: 80, width: 200, height: 200, color: rgb(0.1, 0.2, 0.9), opacity: 0.5 });
    fs.writeFileSync(path.join(dir, 'in.pdf'), await doc.save());
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes PDF/X-3 as PDF 1.3 with output intent and flattened transparency', async () => {
    const out = path.join(dir, 'x3.pdf');
    await convertToCmyk({
      inputPath: path.join(dir, 'in.pdf'),
      outputPath: out,
      title: 'Test',
      profile: { path: ICC, identifier: 'Custom', condition: 'Generic CMYK', isFallback: true },
      pdfxVersion: 'PDF/X-3:2002',
      jpegQuality: 90,
      workDir: dir,
    });
    const bytes = fs.readFileSync(out);
    const text = bytes.toString('latin1');
    expect(text.startsWith('%PDF-1.3')).toBe(true);
    expect(text).toMatch(/GTS_PDFXVersion\s*\(PDF\/X-3:2002\)/);
    expect(text).toContain('/GTS_PDFX');
    // live transparency (constant alpha) is gone — fine for X-1a/X-3, not allowed to be lost for X-4
    expect(text).not.toMatch(/\/ca\s+0?\.5/);
  });
});
