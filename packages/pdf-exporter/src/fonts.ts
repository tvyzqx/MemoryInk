import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { BUNDLED_FONTS, BUNDLED_FONT_VARIANTS, DEFAULT_FONT_FAMILY } from '@memoryink/core';
import type { RenderPage } from './layout.js';

// ============================================
// Bundled fonts → @font-face CSS for Chromium
// ============================================
//
// Chromium refuses to load web fonts from file:// URLs (CORS), so the woff2
// files of the @fontsource packages are inlined as data: URLs. Only families
// that are actually used in a document are included.

const require = createRequire(import.meta.url);
const familyCss = new Map<string, Promise<string>>();

async function loadFamilyCss(pkg: string): Promise<string> {
  const parts: string[] = [];
  for (const variant of BUNDLED_FONT_VARIANTS) {
    let cssPath: string;
    try {
      cssPath = require.resolve(`${pkg}/${variant}.css`);
    } catch {
      continue; // variant not provided by this font
    }
    const dir = path.dirname(cssPath);
    let css = await fs.readFile(cssPath, 'utf-8');
    // drop the woff fallback — Chromium only needs woff2
    css = css.replace(/,\s*url\([^)]+\.woff\)\s*format\('woff'\)/g, '');
    css = css.replace(/font-display:\s*swap;/g, 'font-display: block;');

    const files = [...new Set([...css.matchAll(/url\(\.\/files\/([^)]+\.woff2)\)/g)].map((m) => m[1]!))];
    for (const file of files) {
      const data = await fs.readFile(path.join(dir, 'files', file));
      css = css.split(`url(./files/${file})`).join(`url(data:font/woff2;base64,${data.toString('base64')})`);
    }
    parts.push(css);
  }
  return parts.join('\n');
}

/** Bundled font families referenced by the given CSS font-family values */
export function usedBundledFamilies(fontFamilies: Iterable<string | undefined>): Set<string> {
  const used = new Set<string>();
  for (const value of fontFamilies) {
    const names = (value ?? DEFAULT_FONT_FAMILY)
      .split(',')
      .map((f) => f.trim().replace(/^['"]|['"]$/g, '').toLowerCase());
    for (const font of BUNDLED_FONTS) {
      if (names.includes(font.family.toLowerCase())) used.add(font.family);
    }
  }
  return used;
}

/** @font-face rules (inlined) for the given bundled families */
export async function bundledFontCss(families: Iterable<string>): Promise<string> {
  const css: string[] = [];
  for (const family of families) {
    const font = BUNDLED_FONTS.find((f) => f.family === family);
    if (!font) continue;
    let pending = familyCss.get(font.package);
    if (!pending) {
      pending = loadFamilyCss(font.package);
      familyCss.set(font.package, pending);
      pending.catch(() => familyCss.delete(font.package));
    }
    css.push(await pending);
  }
  return css.join('\n');
}

/** Font CSS for all text on the given pages */
export function fontCssForPages(pages: RenderPage[]): Promise<string> {
  const families = pages.flatMap((p) => [
    ...p.elements.filter((e) => e.kind === 'text').map((e) => (e.kind === 'text' ? e.style.fontFamily : undefined)),
    // the proof footer uses the default font
    ...(p.proof ? [undefined] : []),
  ]);
  return bundledFontCss(usedBundledFamilies(families));
}
