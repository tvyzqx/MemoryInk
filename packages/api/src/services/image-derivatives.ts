import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import sharp from 'sharp';
import type { BlobStore } from '../storage/blob-store.js';

// ============================================
// Derived images of sync blobs (stage 5): previews and HEIC conversion
// ============================================
// The prebuilt sharp binaries cannot decode HEVC-coded HEIC (decision 6). An external tool
// converts it once into a full-size JPEG in the cache; previews and the export use that file.

/** Allowed preview widths; other values are rounded up to the next step */
export const PREVIEW_WIDTHS = [256, 512, 1024, 2048] as const;
export const DEFAULT_PREVIEW_WIDTH = 1024;

const HEIC_MIME = new Set(['image/heic', 'image/heif']);
const CONVERT_TIMEOUT_MS = 60_000;

export function previewWidth(requested: unknown): number {
  const n = typeof requested === 'string' && requested !== '' ? Number(requested) : NaN;
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PREVIEW_WIDTH;
  return PREVIEW_WIDTHS.find((w) => w >= n) ?? PREVIEW_WIDTHS[PREVIEW_WIDTHS.length - 1]!;
}

export class UnsupportedImageError extends Error {
  constructor(
    readonly code: 'heic_unsupported' | 'unreadable',
    message: string,
  ) {
    super(message);
  }
}

// ------------------------------------------
// HEIC converter (external tool)
// ------------------------------------------

export const HEIC_TOOLS = ['heif-dec', 'heif-convert', 'magick', 'convert'] as const;
export type HeicTool = (typeof HEIC_TOOLS)[number];

export interface HeicConverter {
  /** Tool name (for logs) */
  name: string;
  /** Convert `src` (HEIC/HEIF) into a JPEG at `dest` */
  convert(src: string, dest: string): Promise<void>;
}

function run(file: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: CONVERT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr }));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Find an executable in PATH (or check an absolute path) */
async function findExecutable(name: string): Promise<string | null> {
  const candidates = path.isAbsolute(name)
    ? [name]
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name));
  for (const file of candidates) {
    try {
      await fsp.access(file, fs.constants.X_OK);
      if ((await fsp.stat(file)).isFile()) return file;
    } catch {
      // next
    }
  }
  return null;
}

/** Command line for a tool: input → JPEG output (quality 92, first/primary image, no metadata) */
export function heicArgs(tool: HeicTool, src: string, dest: string): string[] {
  switch (tool) {
    case 'heif-dec':
    case 'heif-convert':
      return ['-q', '92', src, dest];
    case 'magick':
    case 'convert':
      // libheif already applies the HEIF rotation; -strip drops EXIF (no double rotation, no GPS)
      return [`${src}[0]`, '-strip', '-quality', '92', `jpeg:${dest}`];
  }
}

function toolOf(nameOrPath: string): HeicTool | null {
  const base = path.basename(nameOrPath).replace(/\.exe$/i, '');
  return (HEIC_TOOLS as readonly string[]).includes(base) ? (base as HeicTool) : null;
}

/** Does this ImageMagick read HEIC? (`convert` is also a Windows system tool, and IM may lack libheif) */
async function imageMagickReadsHeic(file: string): Promise<boolean> {
  try {
    const { stdout } = await run(file, ['-list', 'format']);
    return /^\s*HEIC\*?\s+\S*\s+r/m.test(stdout);
  } catch {
    return false;
  }
}

async function makeConverter(file: string, tool: HeicTool, check: boolean): Promise<HeicConverter | null> {
  if (check && (tool === 'magick' || tool === 'convert') && !(await imageMagickReadsHeic(file))) return null;
  return {
    name: tool,
    async convert(src, dest) {
      await run(file, heicArgs(tool, src, dest));
      // heif-dec/heif-convert number the outputs when a file holds several top-level images
      if (!fs.existsSync(dest)) {
        const ext = path.extname(dest);
        const numbered = `${dest.slice(0, -ext.length)}-1${ext}`;
        if (fs.existsSync(numbered)) await fsp.rename(numbered, dest);
        else throw new Error(`${tool} hat keine Ausgabe erzeugt.`);
      }
    },
  };
}

/**
 * Resolve `HEIC_CONVERTER`: `auto` (default) tries the tools in order, `none` disables the
 * conversion, a tool name or an absolute path of one of the tools selects it.
 */
export async function resolveHeicConverter(setting = process.env.HEIC_CONVERTER ?? 'auto'): Promise<HeicConverter | null> {
  const value = setting.trim() || 'auto';
  if (value === 'none') return null;
  if (value === 'auto') {
    for (const tool of HEIC_TOOLS) {
      const file = await findExecutable(tool);
      if (!file) continue;
      const converter = await makeConverter(file, tool, true);
      if (converter) return converter;
    }
    return null;
  }
  const tool = toolOf(value);
  if (!tool) throw new Error(`HEIC_CONVERTER: unbekanntes Werkzeug „${value}“ (erlaubt: auto, none, ${HEIC_TOOLS.join(', ')}).`);
  const file = await findExecutable(value);
  if (!file) throw new Error(`HEIC_CONVERTER: „${value}“ wurde nicht gefunden.`);
  return makeConverter(file, tool, false);
}

// ------------------------------------------
// Cache of derived files
// ------------------------------------------

export interface ImageDerivativesOptions {
  blobStore: BlobStore;
  /** Cache directory for previews and converted HEIC files */
  cacheDir: string;
  /** null: no HEIC conversion available */
  heicConverter: HeicConverter | null;
}

/** Mark a cache file as used now (mtime, for the size limit of the cache); errors are irrelevant */
function touch(file: string): void {
  const now = new Date();
  fsp.utimes(file, now, now).catch(() => {});
}

export class ImageDerivatives {
  private readonly inFlight = new Map<string, Promise<string>>();
  private readonly cacheDir: string;

  constructor(private readonly opts: ImageDerivativesOptions) {
    this.cacheDir = path.resolve(opts.cacheDir);
  }

  get cacheDirectory(): string {
    return this.cacheDir;
  }

  get heicConverterName(): string | null {
    return this.opts.heicConverter?.name ?? null;
  }

  private cachePath(sha256: string, suffix: string): string {
    return path.join(this.cacheDir, sha256.slice(0, 2), `${sha256}${suffix}`);
  }

  /** Create `target` once: concurrent callers share the work; written via temp file + rename */
  private produce(target: string, make: (temp: string) => Promise<void>): Promise<string> {
    const running = this.inFlight.get(target);
    if (running) return running;
    const job = (async () => {
      if (fs.existsSync(target)) return target;
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.part${path.extname(target)}`;
      try {
        await make(temp);
        await fsp.rename(temp, target);
      } finally {
        await fsp.rm(temp, { force: true });
      }
      return target;
    })().finally(() => this.inFlight.delete(target));
    this.inFlight.set(target, job);
    return job;
  }

  /**
   * A file sharp can read for this blob: the original, or for HEIC that sharp cannot decode a
   * converted full-size JPEG from the cache. null if the blob is missing in the store.
   */
  async decodablePath(sha256: string, mimeType: string): Promise<string | null> {
    const original = await this.opts.blobStore.localPath(sha256);
    if (!original) return null;
    if (!HEIC_MIME.has(mimeType)) return original;

    const converted = this.cachePath(sha256, '.full.jpg');
    if (fs.existsSync(converted)) {
      touch(converted);
      return converted;
    }
    try {
      // HEIF that sharp decodes (AV1-coded); metadata() alone also succeeds for HEVC, so decode
      await sharp(original).resize(1, 1).raw().toBuffer();
      return original;
    } catch {
      // HEVC: needs the external converter
    }
    const converter = this.opts.heicConverter;
    if (!converter) {
      throw new UnsupportedImageError('heic_unsupported', 'HEIC-Bilder kann dieser Server nicht umwandeln (HEIC_CONVERTER).');
    }
    return this.produce(converted, async (temp) => {
      try {
        await converter.convert(original, temp);
      } catch (err) {
        throw new UnsupportedImageError('unreadable', `HEIC-Umwandlung fehlgeschlagen: ${(err as Error).message}`);
      }
    });
  }

  /** Path of a cached preview (WebP, longest side ≤ width, no metadata), created on demand */
  async preview(sha256: string, mimeType: string, width: number): Promise<string | null> {
    const target = this.cachePath(sha256, `-w${width}.webp`);
    if (fs.existsSync(target)) {
      touch(target); // the cleanup job removes the least recently used first
      return target;
    }
    const source = await this.decodablePath(sha256, mimeType);
    if (!source) return null;
    return this.produce(target, async (temp) => {
      try {
        await sharp(source)
          .rotate() // EXIF orientation
          .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 80 })
          .toFile(temp);
      } catch (err) {
        throw new UnsupportedImageError('unreadable', `Vorschau nicht möglich: ${(err as Error).message}`);
      }
    });
  }
}
