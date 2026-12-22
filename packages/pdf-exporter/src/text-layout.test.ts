import { describe, it, expect } from 'vitest';
import { layoutText, tokenize, type TextMeasurer } from './text-layout.js';
import { parseCssColor, cssColorOr } from './css-color.js';
import { faceCovers, parseFontFaces, parseUnicodeRange, resolveBundledFamily } from './font-faces.js';

/** Monospaced test font: every character is 1 wide; "latin" up to U+024F, "greek" for Greek */
const mono: TextMeasurer = {
  faceFor: (cp) => (cp <= 0x24f ? 'latin' : cp >= 0x370 && cp <= 0x3ff ? 'greek' : null),
  width: (text) => Array.from(text).length,
};
const lineTexts = (text: string, width: number) =>
  layoutText(text, width, mono).lines.map((l) => l.runs.map((r) => r.text).join(''));

describe('layoutText (CSS pre-wrap + break-word)', () => {
  it('breaks at spaces; trailing spaces hang and do not count for the width', () => {
    const layout = layoutText('aaa bbb ccc', 7, mono);
    expect(layout.lines.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['aaa bbb ', 'ccc']);
    expect(layout.lines.map((l) => l.width)).toEqual([7, 3]);
  });

  it('counts spaces at the end of a paragraph for the alignment (as far as they fit)', () => {
    expect(layoutText('Titel ', 20, mono).lines.map((l) => l.width)).toEqual([6]);
    expect(layoutText('Titel   \nzwei', 7, mono).lines.map((l) => l.width)).toEqual([7, 4]);
  });

  it('keeps line feeds, empty lines and leading spaces', () => {
    expect(lineTexts('eins\n\n  zwei\r\ndrei', 20)).toEqual(['eins', '', '  zwei', 'drei']);
  });

  it('breaks a word longer than the line between characters (overflow-wrap: break-word)', () => {
    expect(lineTexts('ab Donaudampfschiff', 6)).toEqual(['ab ', 'Donaud', 'ampfsc', 'hiff']);
  });

  it('breaks after a hyphen or slash between letters, not before digits', () => {
    expect(tokenize('Mutter-Kind-Zeit 2020-2021 und/oder').map((t) => t.text)).toEqual([
      'Mutter-',
      'Kind-',
      'Zeit',
      ' ',
      '2020-2021',
      ' ',
      'und/',
      'oder',
    ]);
    expect(lineTexts('Mutter-Kind', 8)).toEqual(['Mutter-', 'Kind']);
  });

  it('splits runs by face and reports characters no face has', () => {
    const layout = layoutText('Hallo Ωmega ☃', 40, mono);
    expect(layout.lines[0]!.runs.map((r) => [r.text, r.face])).toEqual([
      ['Hallo ', 'latin'],
      ['Ω', 'greek'],
      ['mega ☃', 'latin'],
    ]);
    expect(layout.missing).toEqual(['☃']);
  });

  it('flags a single character wider than the box', () => {
    expect(layoutText('W', 0.5, mono).tooWide).toBe(true);
    expect(layoutText('W', 1, mono).tooWide).toBe(false);
  });
});

describe('parseCssColor', () => {
  it('reads hex, rgb(a), hsl and named colours', () => {
    expect(parseCssColor('#1a5fb4')).toEqual({ r: 26, g: 95, b: 180, alpha: 1 });
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, alpha: 1 });
    expect(parseCssColor('#00000080')!.alpha).toBeCloseTo(0.5, 2);
    expect(parseCssColor('rgba(255, 0, 0, 0.25)')).toEqual({ r: 255, g: 0, b: 0, alpha: 0.25 });
    expect(parseCssColor('rgb(100%, 50%, 0%)')).toEqual({ r: 255, g: 128, b: 0, alpha: 1 });
    expect(parseCssColor('hsl(120, 100%, 25%)')).toEqual({ r: 0, g: 128, b: 0, alpha: 1 });
    expect(parseCssColor('RebeccaPurple')).toEqual({ r: 102, g: 51, b: 153, alpha: 1 });
  });

  it('falls back for anything else (like safeColor)', () => {
    expect(parseCssColor('url(x)')).toBeNull();
    expect(parseCssColor('#12')).toBeNull();
    expect(cssColorOr('blau', '#000000')).toEqual({ r: 0, g: 0, b: 0, alpha: 1 });
  });
});

describe('font faces', () => {
  const css = `
/* open-sans-latin-ext-400-normal */
@font-face {
  font-family: 'Open Sans';
  src: url(./files/open-sans-latin-ext-400-normal.woff2) format('woff2'), url(./files/open-sans-latin-ext-400-normal.woff) format('woff');
  unicode-range: U+0100-02BA,U+1E00-1E9F,U+20A0-20AB;
}
/* open-sans-latin-400-normal */
@font-face {
  font-family: 'Open Sans';
  src: url(./files/open-sans-latin-400-normal.woff2) format('woff2'), url(./files/open-sans-latin-400-normal.woff) format('woff');
  unicode-range: U+0000-00FF,U+0131,U+2000-206F;
}`;

  it('reads the subsets with their unicode ranges and uses the WOFF 1.0 files', () => {
    const faces = parseFontFaces(css);
    expect(faces.map((f) => [f.key, f.file])).toEqual([
      ['open-sans-latin-ext-400-normal', 'open-sans-latin-ext-400-normal.woff'],
      ['open-sans-latin-400-normal', 'open-sans-latin-400-normal.woff'],
    ]);
    expect(faceCovers(faces[0]!, 'Ł'.codePointAt(0)!)).toBe(true);
    expect(faceCovers(faces[1]!, 'ü'.codePointAt(0)!)).toBe(true);
    expect(faceCovers(faces[1]!, 'Ł'.codePointAt(0)!)).toBe(false);
  });

  it('parses unicode ranges incl. wildcards', () => {
    expect(parseUnicodeRange('U+0000-00FF, U+0131,U+4??')).toEqual([
      [0, 0xff],
      [0x131, 0x131],
      [0x400, 0x4ff],
    ]);
  });

  it('maps a CSS font-family list to a bundled family (else the default font)', () => {
    expect(resolveBundledFamily("'Playfair Display', serif")).toBe('Playfair Display');
    expect(resolveBundledFamily('Georgia, lato')).toBe('Lato');
    expect(resolveBundledFamily('Comic Sans MS')).toBe('Open Sans');
    expect(resolveBundledFamily(undefined)).toBe('Open Sans');
  });
});
