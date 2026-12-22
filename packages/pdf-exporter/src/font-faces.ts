import { BUNDLED_FONTS, DEFAULT_FONT_FAMILY } from '@memoryink/core';

// ============================================
// Font faces for the PDFKit renderer
// ============================================
//
// Pure, no Node APIs — runs on the server and in the browser. The bundled fonts come from
// @fontsource packages: one CSS file per weight/style with one @font-face per subset (latin,
// latin-ext, cyrillic …), each with a unicode-range. Like a browser, the renderer takes for
// every character the face whose unicode-range contains it.

export type FontWeight = 400 | 700;
export type FontStyleName = 'normal' | 'italic';

/** One subset file of a font (e.g. Open Sans latin-ext 700 italic) */
export interface FontFace {
  /** Unique key, e.g. "open-sans-latin-ext-700-italic" */
  key: string;
  /** Inclusive code point ranges */
  ranges: [number, number][];
  /** File name of the woff2/woff file inside the package's files/ directory */
  file: string;
}

/** Where the bundled font files come from (file system on the server, fetch in the browser) */
export interface FontSource {
  /** CSS of a @fontsource package variant, e.g. ("@fontsource/lato", "700-italic") */
  css(pkg: string, variant: string): Promise<string | null>;
  /** Bytes of a font file named in that CSS */
  file(pkg: string, file: string): Promise<Uint8Array>;
}

/** Parse "U+0000-00FF,U+0131,U+0152-0153" */
export function parseUnicodeRange(value: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const part of value.split(',')) {
    const m = /^\s*U\+([0-9a-f?]+)(?:-([0-9a-f]+))?\s*$/i.exec(part);
    if (!m) continue;
    if (m[1]!.includes('?')) {
      ranges.push([parseInt(m[1]!.replace(/\?/g, '0'), 16), parseInt(m[1]!.replace(/\?/g, 'f'), 16)]);
    } else {
      const start = parseInt(m[1]!, 16);
      ranges.push([start, m[2] ? parseInt(m[2], 16) : start]);
    }
  }
  return ranges;
}

/**
 * @font-face rules of a @fontsource CSS file. The WOFF 1.0 file is used (zlib): fontkit's WOFF2
 * decoder fails on several bundled fonts (Montserrat, Roboto, Playfair Display bold italic).
 */
export function parseFontFaces(css: string): FontFace[] {
  const faces: FontFace[] = [];
  for (const block of css.match(/@font-face\s*{[^}]*}/g) ?? []) {
    const files = [...block.matchAll(/url\(\.\/files\/([^)]+?\.(woff2?|ttf|otf))\)/g)].map((m) => m[1]!);
    const file = files.find((f) => f.endsWith('.woff')) ?? files.find((f) => !f.endsWith('.woff2')) ?? files[0];
    if (!file) continue;
    const range = /unicode-range:\s*([^;]+);/.exec(block);
    faces.push({
      key: file.replace(/\.[^.]+$/, ''),
      ranges: range ? parseUnicodeRange(range[1]!) : [[0, 0x10ffff]],
      file,
    });
  }
  return faces;
}

export function faceCovers(face: FontFace, codePoint: number): boolean {
  return face.ranges.some(([a, b]) => codePoint >= a && codePoint <= b);
}

/** Variant name of a @fontsource CSS file */
export function variantName(weight: FontWeight, style: FontStyleName): string {
  return style === 'italic' ? `${weight}-italic` : String(weight);
}

/**
 * Bundled family for a CSS font-family list: the first bundled family in the list, else the
 * default font (the HTML renderer falls back to system fonts there — the PDF gets the default).
 */
export function resolveBundledFamily(fontFamily: string | undefined): string {
  const names = (fontFamily ?? '')
    .split(',')
    .map((f) => f.trim().replace(/^['"]|['"]$/g, '').toLowerCase());
  for (const name of names) {
    const font = BUNDLED_FONTS.find((f) => f.family.toLowerCase() === name);
    if (font) return font.family;
  }
  return DEFAULT_FONT_FAMILY;
}

export function packageOf(family: string): string {
  const font = BUNDLED_FONTS.find((f) => f.family === family) ?? BUNDLED_FONTS.find((f) => f.family === DEFAULT_FONT_FAMILY)!;
  return font.package;
}

/** Faces of the bundled fonts, loaded lazily and cached per family/weight/style */
export class FontFaceCatalog {
  private readonly faces = new Map<string, Promise<FontFace[]>>();
  private readonly files = new Map<string, Promise<Uint8Array>>();

  constructor(private readonly source: FontSource) {}

  /**
   * Faces for family/weight/style in CSS order; a missing variant (e.g. no italic) falls back to
   * the regular one — the browser would synthesise it, the PDF uses the regular face.
   */
  async facesFor(family: string, weight: FontWeight, style: FontStyleName): Promise<FontFace[]> {
    const pkg = packageOf(family);
    const tries: [FontWeight, FontStyleName][] = [
      [weight, style],
      [weight, 'normal'],
      [400, style],
      [400, 'normal'],
    ];
    for (const [w, s] of tries) {
      const faces = await this.load(pkg, variantName(w, s));
      if (faces.length > 0) return faces;
    }
    return [];
  }

  /** Font file bytes of a face of `family` */
  fileFor(family: string, face: FontFace): Promise<Uint8Array> {
    const pkg = packageOf(family);
    const id = `${pkg}/${face.file}`;
    let pending = this.files.get(id);
    if (!pending) {
      pending = this.source.file(pkg, face.file);
      this.files.set(id, pending);
      pending.catch(() => this.files.delete(id));
    }
    return pending;
  }

  private load(pkg: string, variant: string): Promise<FontFace[]> {
    const id = `${pkg}/${variant}`;
    let pending = this.faces.get(id);
    if (!pending) {
      pending = this.source.css(pkg, variant).then((css) => (css ? parseFontFaces(css) : []));
      this.faces.set(id, pending);
      pending.catch(() => this.faces.delete(id));
    }
    return pending;
  }
}
