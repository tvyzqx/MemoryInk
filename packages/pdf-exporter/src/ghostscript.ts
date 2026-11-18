import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { PdfXConformance } from '@memoryink/core';

const execFileAsync = promisify(execFile);

// ============================================
// CMYK conversion and PDF/X via Ghostscript
// ============================================
//
// Chromium can only write RGB PDFs. For CMYK / PDF/X output the rendered PDF
// is converted with Ghostscript's pdfwrite device:
//   * all colours → DeviceCMYK using the output ICC profile
//   * PDF 1.3 (transparency is flattened, as required by PDF/X-1a/X-3), or
//     PDF 1.6 with live transparency for PDF/X-4 (Ghostscript ≥ 10.05)
//   * OutputIntent with the embedded ICC profile
//   * GTS_PDFXVersion / GTS_PDFXConformance in the document info
//   * TrimBox / BleedBox are preserved from the input

export const GS_BINARY = process.env.GHOSTSCRIPT_PATH || 'gs';

/** Directories searched for CMYK ICC profiles (in this order) */
const ICC_SEARCH_DIRS = [
  process.env.MEMORYINK_ICC_DIR,
  '/usr/share/color/icc',
  '/usr/share/color/icc/ghostscript',
  '/usr/local/share/color/icc',
].filter((d): d is string => Boolean(d));

/** Well-known file names of the ECI / Fogra profiles */
const FOGRA39_NAMES = ['ISOcoated_v2_eci.icc', 'ISOcoated_v2_300_eci.icc', 'CoatedFOGRA39.icc'];
const FALLBACK_NAMES = ['default_cmyk.icc', 'ps_cmyk.icc'];

export interface CmykProfile {
  path: string;
  /** OutputConditionIdentifier for the OutputIntent */
  identifier: string;
  /** Human readable output condition */
  condition: string;
  /** true if a generic fallback profile is used */
  isFallback: boolean;
}

let gsAvailable: Promise<string | null> | null = null;

/** Returns the Ghostscript version, or null if Ghostscript is not installed */
export function ghostscriptVersion(): Promise<string | null> {
  if (!gsAvailable) {
    gsAvailable = execFileAsync(GS_BINARY, ['--version'], { timeout: 10_000 })
      .then(({ stdout }) => stdout.trim())
      .catch(() => null);
  }
  return gsAvailable;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Find the CMYK output profile.
 * Priority: MEMORYINK_CMYK_ICC env → Fogra39 profile in the search dirs → Ghostscript default.
 */
export async function resolveCmykProfile(
  requestedIdentifier = 'FOGRA39',
): Promise<CmykProfile | null> {
  const explicit = process.env.MEMORYINK_CMYK_ICC;
  if (explicit && (await exists(explicit))) {
    return {
      path: explicit,
      identifier: requestedIdentifier,
      condition: describeCondition(requestedIdentifier, path.basename(explicit)),
      isFallback: false,
    };
  }

  for (const dir of ICC_SEARCH_DIRS) {
    for (const name of FOGRA39_NAMES) {
      const p = path.join(dir, name);
      if (await exists(p)) {
        return {
          path: p,
          identifier: 'FOGRA39',
          condition: 'Offset commercial and specialty printing according to ISO 12647-2:2004, paper type 1 or 2 (FOGRA39L)',
          isFallback: false,
        };
      }
    }
  }

  for (const dir of ICC_SEARCH_DIRS) {
    for (const name of FALLBACK_NAMES) {
      const p = path.join(dir, name);
      if (await exists(p)) {
        return {
          path: p,
          identifier: 'Custom',
          condition: `Generic CMYK (${name})`,
          isFallback: true,
        };
      }
    }
  }
  return null;
}

function describeCondition(identifier: string, file: string): string {
  if (identifier.toUpperCase().includes('FOGRA39')) {
    return 'Offset commercial and specialty printing according to ISO 12647-2:2004, paper type 1 or 2 (FOGRA39L)';
  }
  return `${identifier} (${file})`;
}

/** Encode a string as PostScript hex string in UTF-16BE with BOM (valid PDF text string) */
export function psTextString(value: string): string {
  const buf = Buffer.from('﻿' + value, 'utf16le');
  // utf16le → swap to big endian
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const a = buf[i]!;
    buf[i] = buf[i + 1]!;
    buf[i + 1] = a;
  }
  return `<${buf.toString('hex').toUpperCase()}>`;
}

/** PostScript literal string for ASCII-only values (paths) */
function psLiteral(value: string): string {
  return `(${value.replace(/[\\()]/g, (c) => '\\' + c)})`;
}

/**
 * First Ghostscript version with verified `-dPDFX=<n>` support (PDF/X-4 with
 * live transparency, PDF ≥ 1.6). Verified with 10.05.1 (Debian trixie);
 * 10.0.0 and 10.02.1 reject `-dPDFX=4`. 10.03/10.04 were not tested, so the
 * threshold is conservative. See README, "PDF/X-4".
 */
export const PDFX_LEVELS_MIN_GS: readonly [number, number] = [10, 5];
export const PDFX_LEVELS_MIN_GS_LABEL = '10.05';

/** Parse "10.05.1" → [10, 5, 1]; null for anything unparseable */
export function parseGsVersion(version: string | null | undefined): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec((version ?? '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

/** true if this Ghostscript understands `-dPDFX=<n>` incl. PDF/X-4 */
export function supportsPdfXLevels(gsVersion: string | null | undefined): boolean {
  const v = parseGsVersion(gsVersion);
  if (!v) return false;
  const [maj, min] = PDFX_LEVELS_MIN_GS;
  return v[0] > maj || (v[0] === maj && v[1] >= min);
}

export type WrittenPdfX = Exclude<PdfXConformance, 'none'>;

/**
 * The PDF/X version that is actually written for a requested conformance.
 * PDF/X-4 is only written by Ghostscript ≥ 10.05, older versions fall back to PDF/X-3.
 */
export function effectivePdfXVersion(
  requested: PdfXConformance,
  gsVersion?: string | null,
): WrittenPdfX | null {
  switch (requested) {
    case 'none':
      return null;
    case 'PDF/X-4:2010':
      return supportsPdfXLevels(gsVersion) ? 'PDF/X-4:2010' : 'PDF/X-3:2002';
    default:
      return requested;
  }
}

/** Value of GTS_PDFXVersion (ISO 15930-7 requires exactly "PDF/X-4" for X-4) */
export function gtsPdfXVersion(version: string): string {
  return version.startsWith('PDF/X-4') ? 'PDF/X-4' : version;
}

/**
 * Ghostscript arguments for the PDF/X mode.
 *  - PDF/X-4 (gs ≥ 10.05): `-dPDFX=4`, PDF 1.6, transparency stays live.
 *  - PDF/X-3 (gs ≥ 10.05): `-dPDFX=3` — same output as the old switch (PDF 1.3).
 *  - PDF/X-1a and older Ghostscript: the old boolean switch `-dPDFX` (PDF 1.3).
 *    `-dPDFX=1` is NOT used: gs 10.05.1 drops TrimBox/BleedBox with it.
 */
export function pdfXArgs(version: string, gsVersion: string | null | undefined): string[] {
  const levels = supportsPdfXLevels(gsVersion);
  if (version.startsWith('PDF/X-4')) {
    if (!levels) {
      throw new Error(`PDF/X-4 benötigt Ghostscript ≥ ${PDFX_LEVELS_MIN_GS_LABEL} (gefunden: ${gsVersion ?? 'keins'})`);
    }
    return ['-dPDFX=4', '-dCompatibilityLevel=1.6'];
  }
  if (version.startsWith('PDF/X-3') && levels) {
    return ['-dPDFX=3', '-dCompatibilityLevel=1.3'];
  }
  return ['-dPDFX', '-dCompatibilityLevel=1.3'];
}

export function buildPdfXDefinition(opts: {
  version: string;
  title: string;
  profile: CmykProfile;
}): string {
  const lines = [
    '%!',
    '% Generated by MemoryInk — PDF/X definition for Ghostscript pdfwrite',
    `[ /Title ${psTextString(opts.title)}`,
    '  /Trapped /False',
    `  /GTS_PDFXVersion (${gtsPdfXVersion(opts.version)})`,
  ];
  if (opts.version.startsWith('PDF/X-1a')) {
    lines.push(`  /GTS_PDFXConformance (${opts.version})`);
  }
  lines.push(
    '/DOCINFO pdfmark',
    `/ICCProfile ${psLiteral(opts.profile.path)} def`,
    '[/_objdef {icc_PDFX} /type /stream /OBJ pdfmark',
    '[{icc_PDFX} << /N 4 >> /PUT pdfmark',
    '[{icc_PDFX} ICCProfile (r) file /PUT pdfmark',
    '[/_objdef {OutputIntent_PDFX} /type /dict /OBJ pdfmark',
    '[{OutputIntent_PDFX} <<',
    '  /Type /OutputIntent',
    '  /S /GTS_PDFX',
    `  /OutputConditionIdentifier ${psTextString(opts.profile.identifier)}`,
    `  /OutputCondition ${psTextString(opts.profile.condition)}`,
    `  /Info ${psTextString(opts.profile.condition)}`,
    '  /RegistryName (http://www.color.org)',
    '  /DestOutputProfile {icc_PDFX}',
    '>> /PUT pdfmark',
    '[{Catalog} << /OutputIntents [ {OutputIntent_PDFX} ] >> /PUT pdfmark',
    '',
  );
  return lines.join('\n');
}

export interface ConvertOptions {
  inputPath: string;
  outputPath: string;
  title: string;
  profile: CmykProfile;
  /** null → plain CMYK PDF without PDF/X */
  pdfxVersion: string | null;
  jpegQuality: number;
  workDir: string;
  timeoutMs?: number;
  /** Ghostscript version (default: detected via `gs --version`) */
  gsVersion?: string | null;
}

/** Convert an RGB PDF to CMYK (optionally PDF/X) */
export async function convertToCmyk(opts: ConvertOptions): Promise<void> {
  const args = [
    '-dSAFER',
    `--permit-file-read=${opts.profile.path}`,
    '-dBATCH',
    '-dNOPAUSE',
    '-dQUIET',
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.3',
    '-sColorConversionStrategy=CMYK',
    '-sProcessColorModel=DeviceCMYK',
    `-sOutputICCProfile=${opts.profile.path}`,
    '-dRenderIntent=1',
    '-dPDFSETTINGS=/prepress',
    '-dAutoRotatePages=/None',
    '-dEmbedAllFonts=true',
    '-dSubsetFonts=true',
    // images are already sized for the target resolution
    '-dDownsampleColorImages=false',
    '-dDownsampleGrayImages=false',
    '-dAutoFilterColorImages=false',
    '-dColorImageFilter=/DCTEncode',
    `-dJPEGQ=${Math.min(100, Math.max(50, Math.round(opts.jpegQuality)))}`,
    `-sOutputFile=${opts.outputPath}`,
  ];

  if (opts.pdfxVersion) {
    const defPath = path.join(opts.workDir, 'pdfx-def.ps');
    await fs.writeFile(
      defPath,
      buildPdfXDefinition({ version: opts.pdfxVersion, title: opts.title, profile: opts.profile }),
    );
    const gsVersion = opts.gsVersion !== undefined ? opts.gsVersion : await ghostscriptVersion();
    const at = args.indexOf('-dCompatibilityLevel=1.3');
    args.splice(at, 1, ...pdfXArgs(opts.pdfxVersion, gsVersion));
    args.push(defPath);
  }
  args.push(opts.inputPath);

  try {
    await execFileAsync(GS_BINARY, args, {
      timeout: opts.timeoutMs ?? 10 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message: string };
    const detail = (e.stderr || e.stdout || e.message).toString().trim().split('\n').slice(-5).join(' | ');
    throw new Error(`Ghostscript-Konvertierung fehlgeschlagen: ${detail}`);
  }
}
