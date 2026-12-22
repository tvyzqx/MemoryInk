import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildPdfXDefinition, cmykArgs, describeCondition, type CmykProfile } from './ghostscript-args.js';

export * from './ghostscript-args.js';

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
  const gsVersion = opts.pdfxVersion && opts.gsVersion === undefined ? await ghostscriptVersion() : (opts.gsVersion ?? null);
  const defPath = path.join(opts.workDir, 'pdfx-def.ps');
  if (opts.pdfxVersion) {
    await fs.writeFile(
      defPath,
      buildPdfXDefinition({ version: opts.pdfxVersion, title: opts.title, profile: opts.profile }),
    );
  }
  const args = cmykArgs({
    inputPath: opts.inputPath,
    outputPath: opts.outputPath,
    definitionPath: defPath,
    profilePath: opts.profile.path,
    pdfxVersion: opts.pdfxVersion,
    jpegQuality: opts.jpegQuality,
    gsVersion,
  });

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
