import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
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
//
// Web fonts end up as Type3 fonts in Chromium's PDFs (some preflights warn).
// Fonts that Chromium finds through fontconfig are embedded as TrueType
// (CIDFontType2/FontFile2) instead, so every subset file is also written as a
// .ttf with a unique name (prepareLocalFonts) and referenced first with
// local(); the data URL stays as fallback (e.g. on macOS, no fontconfig).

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
      const local = localFontName(file.replace(/\.woff2$/, ''));
      css = css
        .split(`url(./files/${file})`)
        .join(`local('${local}'), url(data:font/woff2;base64,${data.toString('base64')})`);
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

// ============================================
// Local (fontconfig) copies of the bundled fonts
// ============================================

/** Unique full name of a subset file, e.g. "MemoryInk lato-latin-400-normal" */
export function localFontName(base: string): string {
  return `MemoryInk ${base}`;
}

/** Subset part of a @fontsource file name: lato-latin-ext-400-normal → latin-ext */
function subsetOf(base: string, pkgName: string): string {
  return base.slice(pkgName.length + 1).replace(/-\d+-(normal|italic)$/, '');
}

interface FontFile {
  pkg: string;
  base: string;
  woff: string;
}

async function bundledFontFiles(): Promise<FontFile[]> {
  const files: FontFile[] = [];
  for (const font of BUNDLED_FONTS) {
    for (const variant of BUNDLED_FONT_VARIANTS) {
      let cssPath: string;
      try {
        cssPath = require.resolve(`${font.package}/${variant}.css`);
      } catch {
        continue;
      }
      const css = await fs.readFile(cssPath, 'utf-8');
      for (const m of css.matchAll(/url\(\.\/files\/([^)]+)\.woff2\)/g)) {
        files.push({ pkg: font.package, base: m[1]!, woff: path.join(path.dirname(cssPath), 'files', `${m[1]}.woff`) });
      }
    }
  }
  return files;
}

function packageVersion(pkg: string): string {
  try {
    return (require(`${pkg}/package.json`) as { version?: string }).version ?? '?';
  } catch {
    return '?';
  }
}

/** Several processes may prepare the same directory — write atomically */
async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, file);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let localFonts: Promise<string | null> | null = null;

/**
 * Write all bundled font subsets as TrueType files with unique names plus a
 * fonts.conf that adds them to the system fonts. Returns the path of the
 * fonts.conf (for FONTCONFIG_FILE when launching Chromium) or null where
 * fontconfig is not used (Windows, macOS) or the files cannot be written.
 */
export function prepareLocalFonts(baseDir = os.tmpdir()): Promise<string | null> {
  if (process.platform !== 'linux') return Promise.resolve(null);
  if (!localFonts) {
    localFonts = (async () => {
      const { parseWoff, renameFont, buildSfnt, readFontName, postScriptSafe } = await import('./sfnt.js');
      const files = await bundledFontFiles();
      const key = createHash('sha1')
        .update(BUNDLED_FONTS.map((f) => `${f.package}@${packageVersion(f.package)}`).join(','))
        .update(files.map((f) => f.base).join(','))
        .digest('hex')
        .slice(0, 10);
      const dir = path.join(baseDir, `memoryink-fonts-${key}`);
      await fs.mkdir(path.join(dir, 'cache'), { recursive: true });
      for (const file of files) {
        const target = path.join(dir, `${file.base}.ttf`);
        try {
          await fs.access(target);
          continue;
        } catch {
          /* convert */
        }
        const font = parseWoff(await fs.readFile(file.woff));
        const ps = readFontName(font, 6) ?? file.base;
        const subset = subsetOf(file.base, file.pkg.replace(/^@fontsource\//, ''));
        await writeAtomic(
          target,
          buildSfnt(renameFont(font, localFontName(file.base), postScriptSafe(`${ps}-${subset}`))),
        );
      }
      const system = process.env.FONTCONFIG_FILE || '/etc/fonts/fonts.conf';
      const conf = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">${xml(system)}</include>
  <dir>${xml(dir)}</dir>
  <cachedir>${xml(path.join(dir, 'cache'))}</cachedir>
</fontconfig>
`;
      const confPath = path.join(dir, 'fonts.conf');
      await writeAtomic(confPath, conf);
      return confPath;
    })().catch((err) => {
      console.warn('Schriften für die TrueType-Einbettung konnten nicht vorbereitet werden:', err);
      return null;
    });
  }
  return localFonts;
}
