import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { buildSfnt, parseSfnt, parseWoff, postScriptSafe, readFontName, renameFont } from './sfnt.js';

const require = createRequire(import.meta.url);
const latoWoff = path.join(path.dirname(require.resolve('@fontsource/lato/400.css')), 'files', 'lato-latin-400-normal.woff');

function checksum(data: Buffer): number {
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

describe('sfnt', () => {
  it('unpacks WOFF and reads the names', async () => {
    const font = parseWoff(await fs.readFile(latoWoff));
    expect(font.flavor).toBe(0x00010000);
    expect(font.tables.has('glyf')).toBe(true);
    expect(readFontName(font, 1)).toBe('Lato');
    expect(readFontName(font, 6)).toBe('Lato-Regular');
  });

  it('rejects files that are not WOFF', () => {
    expect(() => parseWoff(Buffer.from('wOF2' + '\0'.repeat(60), 'latin1'))).toThrow(/WOFF/);
  });

  it('renames full and PostScript name and writes a valid sfnt', async () => {
    const font = renameFont(parseWoff(await fs.readFile(latoWoff)), 'MemoryInk lato-latin-400-normal', 'Lato-Regular-latin');
    const out = buildSfnt(font);
    // whole-file checksum with checkSumAdjustment is the magic number
    expect(checksum(out)).toBe(0xb1b0afba);
    const back = parseSfnt(out);
    expect(readFontName(back, 4)).toBe('MemoryInk lato-latin-400-normal');
    expect(readFontName(back, 6)).toBe('Lato-Regular-latin');
    expect(readFontName(back, 1)).toBe('Lato'); // family unchanged
    expect([...back.tables.keys()].sort()).toEqual([...font.tables.keys()].sort());
    expect(back.tables.get('glyf')!.equals(font.tables.get('glyf')!)).toBe(true);
    // table records are 4-byte aligned and checksummed
    for (let i = 0; i < out.readUInt16BE(4); i++) {
      const r = 12 + i * 16;
      expect(out.readUInt32BE(r + 8) % 4).toBe(0);
      if (out.toString('latin1', r, r + 4) !== 'head') {
        const data = out.subarray(out.readUInt32BE(r + 8), out.readUInt32BE(r + 8) + out.readUInt32BE(r + 12));
        expect(out.readUInt32BE(r + 4)).toBe(checksum(data));
      }
    }
  });

  it('makes PostScript names safe', () => {
    expect(postScriptSafe('Open Sans-Italic (latin)/x')).toBe('OpenSans-Italiclatinx');
    expect(postScriptSafe('a'.repeat(80))).toHaveLength(63);
  });
});

describe('prepareLocalFonts', () => {
  it.skipIf(process.platform !== 'linux')('writes renamed TrueType subsets and a fonts.conf', async () => {
    const { prepareLocalFonts, localFontName } = await import('./fonts.js');
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'memoryink-fonts-test-'));
    try {
      const conf = await prepareLocalFonts(base);
      expect(conf).toBeTruthy();
      const dir = path.dirname(conf!);
      const xml = await fs.readFile(conf!, 'utf-8');
      expect(xml).toContain(`<dir>${dir}</dir>`);
      expect(xml).toMatch(/<include ignore_missing="yes">[^<]+<\/include>/);
      const ttf = parseSfnt(await fs.readFile(path.join(dir, 'lato-latin-ext-700-italic.ttf')));
      expect(readFontName(ttf, 4)).toBe(localFontName('lato-latin-ext-700-italic'));
      expect(readFontName(ttf, 6)).toBe('Lato-BoldItalic-latin-ext');
      const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.ttf'));
      expect(files.some((f) => f.startsWith('playfair-display-latin-400'))).toBe(true);
      expect(files.some((f) => f.startsWith('open-sans-latin-700-italic'))).toBe(true);
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
