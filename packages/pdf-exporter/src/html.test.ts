import { describe, it, expect } from 'vitest';
import { computePageGeometry } from '@memoryink/core';
import { escapeHtml, renderDocument, renderPage, safeColor, safeFontFamily } from './html.js';
import {
  buildPdfXDefinition,
  effectivePdfXVersion,
  parseGsVersion,
  pdfXArgs,
  psTextString,
  supportsPdfXLevels,
} from './ghostscript.js';
import type { RenderPage } from './layout.js';

const page = (extra: Partial<RenderPage> = {}): RenderPage => ({
  geometry: computePageGeometry(210, 210, 3, true),
  background: '#ffeedd',
  elements: [],
  cropMarks: true,
  ...extra,
});

describe('escaping', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml('<script>"a" & \'b\'</script>')).toBe(
      '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;',
    );
  });

  it('only accepts simple colours', () => {
    expect(safeColor('#abc', '#000')).toBe('#abc');
    expect(safeColor('rgb(1, 2, 3)', '#000')).toBe('rgb(1, 2, 3)');
    expect(safeColor('red;background:url(x)', '#000')).toBe('#000');
    expect(safeColor(undefined, '#fff')).toBe('#fff');
  });

  it('sanitises font families', () => {
    expect(safeFontFamily('Playfair Display, serif')).toBe("'Playfair Display', serif, sans-serif");
    expect(safeFontFamily('x;}</style><script>')).toBe("'Open Sans', sans-serif");
  });
});

describe('renderPage', () => {
  it('keeps font families inside the style attribute', () => {
    const html = renderPage(
      page({
        elements: [
          {
            kind: 'text',
            rect: { x: 0, y: 0, width: 10, height: 10 },
            text: 'x',
            style: { fontFamily: 'Playfair Display' },
          },
        ],
      }),
    );
    const style = html.match(/<div style="([^"]*)"><span/)?.[1] ?? '';
    expect(style).toContain("font-family:'Playfair Display', sans-serif");
    expect(style).toContain('font-size:');
  });

  it('renders text escaped and keeps line breaks', () => {
    const html = renderPage(
      page({
        elements: [
          {
            kind: 'text',
            rect: { x: 20, y: 20, width: 100, height: 20 },
            text: 'Hallo <b>Welt</b>\nZeile 2',
            style: { fontSize: 18, align: 'center' },
          },
        ],
      }),
    );
    expect(html).toContain('Hallo &lt;b&gt;Welt&lt;/b&gt;\nZeile 2');
    expect(html).toContain('white-space:pre-wrap');
    expect(html).toContain('font-size:18pt');
  });

  it('references images as file URLs', () => {
    const html = renderPage(
      page({
        elements: [
          {
            kind: 'image',
            rect: { x: 0, y: 0, width: 50, height: 50 },
            src: '/tmp/bild mit leerzeichen.jpg',
            objectFit: 'fill',
          },
        ],
      }),
    );
    expect(html).toContain('src="file:///tmp/bild%20mit%20leerzeichen.jpg"');
  });

  it('draws crop marks only in the slug, outside the bleed', () => {
    const p = page();
    const html = renderPage(p);
    const coords = [...html.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)].map(
      (m) => m.slice(1).map(Number),
    );
    expect(coords).toHaveLength(8);
    const b = p.geometry.bleedBox;
    for (const [x1, y1, x2, y2] of coords) {
      for (const [x, y] of [
        [x1!, y1!],
        [x2!, y2!],
      ]) {
        const insideBleed = x! > b.x && x! < b.x + b.width && y! > b.y && y! < b.y + b.height;
        expect(insideBleed).toBe(false);
      }
    }
  });

  it('omits crop marks when disabled', () => {
    const html = renderPage({ ...page(), cropMarks: false, geometry: computePageGeometry(210, 210, 3, false) });
    expect(html).not.toContain('<line');
  });
});

describe('renderDocument', () => {
  it('sets the @page size to the media box', () => {
    const html = renderDocument([page()], 'Mein <Buch>');
    expect(html).toContain('@page { size: 236mm 236mm; margin: 0; }');
    expect(html).toContain('<title>Mein &lt;Buch&gt;</title>');
  });

  it('throws without pages', () => {
    expect(() => renderDocument([])).toThrow();
  });
});

describe('ghostscript helpers', () => {
  it('encodes titles as UTF-16BE hex strings', () => {
    expect(psTextString('Ä')).toBe('<FEFF00C4>');
  });

  it('falls back from PDF/X-4 to PDF/X-3 without a capable Ghostscript', () => {
    expect(effectivePdfXVersion('PDF/X-4:2010')).toBe('PDF/X-3:2002');
    expect(effectivePdfXVersion('PDF/X-4:2010', null)).toBe('PDF/X-3:2002');
    expect(effectivePdfXVersion('PDF/X-4:2010', '10.02.1')).toBe('PDF/X-3:2002');
    expect(effectivePdfXVersion('PDF/X-4:2010', '10.0.0')).toBe('PDF/X-3:2002');
    expect(effectivePdfXVersion('PDF/X-1a:2001')).toBe('PDF/X-1a:2001');
    expect(effectivePdfXVersion('none')).toBeNull();
  });

  it('writes PDF/X-4 from Ghostscript 10.05 on', () => {
    expect(effectivePdfXVersion('PDF/X-4:2010', '10.05.1')).toBe('PDF/X-4:2010');
    expect(effectivePdfXVersion('PDF/X-4:2010', '10.06.0')).toBe('PDF/X-4:2010');
    expect(effectivePdfXVersion('PDF/X-4:2010', '11.00')).toBe('PDF/X-4:2010');
    expect(effectivePdfXVersion('PDF/X-3:2002', '10.05.1')).toBe('PDF/X-3:2002');
  });

  it('parses Ghostscript versions', () => {
    expect(parseGsVersion('10.05.1\n')).toEqual([10, 5, 1]);
    expect(parseGsVersion('9.56')).toEqual([9, 56, 0]);
    expect(parseGsVersion('garbage')).toBeNull();
    expect(parseGsVersion(null)).toBeNull();
    expect(supportsPdfXLevels('9.56.1')).toBe(false);
    expect(supportsPdfXLevels('10.04.0')).toBe(false);
    expect(supportsPdfXLevels('10.05.0')).toBe(true);
  });

  it('chooses the PDF/X switch by Ghostscript version', () => {
    // old Ghostscript: boolean switch for everything that is written
    expect(pdfXArgs('PDF/X-3:2002', '10.02.1')).toEqual(['-dPDFX', '-dCompatibilityLevel=1.3']);
    expect(pdfXArgs('PDF/X-1a:2001', '10.0.0')).toEqual(['-dPDFX', '-dCompatibilityLevel=1.3']);
    expect(() => pdfXArgs('PDF/X-4:2010', '10.02.1')).toThrow(/10\.05/);
    // new Ghostscript: integer levels for X-3/X-4, X-1a keeps the switch (-dPDFX=1 loses TrimBox)
    expect(pdfXArgs('PDF/X-4:2010', '10.05.1')).toEqual(['-dPDFX=4', '-dCompatibilityLevel=1.6']);
    expect(pdfXArgs('PDF/X-3:2002', '10.05.1')).toEqual(['-dPDFX=3', '-dCompatibilityLevel=1.3']);
    expect(pdfXArgs('PDF/X-1a:2003', '10.05.1')).toEqual(['-dPDFX', '-dCompatibilityLevel=1.3']);
  });

  it('writes GTS_PDFXVersion "PDF/X-4" for PDF/X-4', () => {
    const def = buildPdfXDefinition({
      version: 'PDF/X-4:2010',
      title: 'T',
      profile: { path: '/icc/a.icc', identifier: 'FOGRA39', condition: 'Fogra', isFallback: false },
    });
    expect(def).toContain('/GTS_PDFXVersion (PDF/X-4)');
    expect(def).not.toContain('GTS_PDFXConformance');
  });

  it('builds a PDF/X definition with output intent', () => {
    const def = buildPdfXDefinition({
      version: 'PDF/X-1a:2001',
      title: 'Test (1)',
      profile: { path: '/icc/(x).icc', identifier: 'FOGRA39', condition: 'Fogra', isFallback: false },
    });
    expect(def).toContain('/GTS_PDFXVersion (PDF/X-1a:2001)');
    expect(def).toContain('/GTS_PDFXConformance (PDF/X-1a:2001)');
    expect(def).toContain('/ICCProfile (/icc/\\(x\\).icc) def');
    expect(def).toContain('/S /GTS_PDFX');
    expect(def).not.toContain('Test (1)');
  });

  it('omits GTS_PDFXConformance for PDF/X-3', () => {
    const def = buildPdfXDefinition({
      version: 'PDF/X-3:2002',
      title: 't',
      profile: { path: '/x.icc', identifier: 'Custom', condition: 'c', isFallback: true },
    });
    expect(def).not.toContain('GTS_PDFXConformance');
  });
});

describe('fonts', async () => {
  const { usedBundledFamilies, bundledFontCss } = await import('./fonts.js');

  it('detects used bundled families (default: Open Sans)', () => {
    expect([...usedBundledFamilies(['"Playfair Display", serif', undefined, 'Comic Sans'])].sort()).toEqual([
      'Open Sans',
      'Playfair Display',
    ]);
  });

  it('inlines woff2 files as data URLs', async () => {
    const css = await bundledFontCss(['Lato']);
    expect(css).toContain("font-family: 'Lato'");
    expect(css).toContain('data:font/woff2;base64,');
    expect(css).not.toContain('./files/');
    // local TrueType copy first (fontconfig → no Type3 fonts in the PDF), data URL as fallback
    expect(css).toContain("src: local('MemoryInk lato-latin-400-normal'), url(data:font/woff2;base64,");
    expect(css).toMatch(/font-weight: 700/);
    expect(css).toMatch(/font-style: italic/);
  });
});
