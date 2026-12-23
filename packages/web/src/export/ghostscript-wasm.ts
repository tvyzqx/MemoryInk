/**
 * Ghostscript as WebAssembly for CMYK and PDF/X on this device: the same version line, arguments
 * and ICC profile as on the server. Runs in the export worker (a conversion blocks its thread).
 *
 * Program and profile (about 12 MB to download) are only fetched for the first CMYK export and
 * stay in the browser cache, so the next export needs no connection.
 */

import { buildPdfXDefinition, cmykArgs, describeCondition, type CmykProfile, type ConvertRequest } from '@memoryink/pdf-exporter/browser';
import wasmUrl from '@okathira/ghostpdl-wasm/gs.wasm?url';
import iccUrl from './icc/ISOcoated_v2_eci.icc?url';

/** Version in the pinned package (checked by e2e/28-export-on-device.spec.ts) */
export const WASM_GS_VERSION = '10.06.0';

/** The profile the server uses too; the path is the one inside Ghostscript's file system */
export const WASM_CMYK_PROFILE: CmykProfile = {
  path: '/ISOcoated_v2_eci.icc',
  identifier: 'FOGRA39',
  condition: describeCondition('FOGRA39', 'ISOcoated_v2_eci.icc'),
  isFallback: false,
};

const CACHE = 'export-print';
const isWasm = (d: Uint8Array) => d[0] === 0 && d[1] === 0x61 && d[2] === 0x73 && d[3] === 0x6d;
const isIcc = (d: Uint8Array) => String.fromCharCode(...d.subarray(36, 40)) === 'acsp';

/** From the cache, otherwise from the server. File names carry a hash: a cached file never changes. */
async function cachedFile(url: string, valid: (data: Uint8Array) => boolean): Promise<Uint8Array<ArrayBuffer>> {
  // no Cache API without HTTPS or in some private modes
  const cache = await globalThis.caches?.open(CACHE).catch(() => undefined);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  // After an update the old files are gone and the server answers with index.html
  if (!valid(data)) throw new Error('unerwarteter Inhalt');
  // optional: without space on the device it is downloaded again next time
  await cache?.put(url, new Response(data)).catch(() => undefined);
  return data;
}

/** Remove the files of earlier versions of the app */
async function dropOldFiles(): Promise<void> {
  const cache = await globalThis.caches?.open(CACHE);
  const keep = new Set([wasmUrl, iccUrl].map((u) => new URL(u, self.location.href).href));
  for (const request of (await cache?.keys()) ?? []) if (!keep.has(request.url)) await cache!.delete(request);
}

interface Tools {
  program: WebAssembly.Module;
  profile: Uint8Array<ArrayBuffer>;
}
let tools: Promise<Tools> | null = null;

/** Fetch and compile Ghostscript; must be done before the first conversion */
export function loadGhostscript(): Promise<Tools> {
  tools ??= (async () => {
    try {
      const [wasm, profile] = await Promise.all([cachedFile(wasmUrl, isWasm), cachedFile(iccUrl, isIcc)]);
      const program = await WebAssembly.compile(wasm);
      await dropOldFiles().catch(() => undefined);
      return { program, profile };
    } catch {
      throw new Error(
        'Ghostscript für CMYK und PDF/X konnte nicht geladen werden. Beim ersten Mal ist eine Verbindung nötig: bitte prüfen, die Seite neu laden und erneut exportieren.',
      );
    }
  })();
  return tools;
}

// ============================================
// Files without copies
// ============================================
//
// Emscripten's file system holds whole files in memory and copies them while they grow: a book
// of 44 MB took 700 MB at its peak, too much for a phone. So Ghostscript reads the input straight
// from our array, and its output goes into Blobs block by block (285 MB for the same book).

const INPUT = '/in.pdf';
const OUTPUT = '/out.pdf';
const DEFINITION = '/pdfx-def.ps';
const BLOCK = 8 * 1024 * 1024;

/** The parts of Emscripten's module and file system used here */
interface FsStream {
  node: Record<string, unknown>;
  path?: string;
  position: number;
}
interface Fs {
  open(path: string, flags: string): FsStream;
  close(stream: FsStream): void;
  unlink(path: string): void;
  writeFile(path: string, data: Uint8Array | string): void;
  read(stream: FsStream, buffer: Uint8Array, offset: number, length: number, position?: number): number;
  write(stream: FsStream, buffer: Uint8Array, offset: number, length: number, position?: number, canOwn?: boolean): number;
}
interface GhostscriptModule {
  FS: Fs;
  callMain(args: string[]): number;
}

/** The size field of a file node: its name is minified, so look for it with a probe file */
function sizeField(fs: Fs): string {
  const size = 12_347;
  fs.writeFile('/probe', new Uint8Array(size));
  const stream = fs.open('/probe', 'r');
  const fields = Object.keys(stream.node).filter((k) => stream.node[k] === size);
  fs.close(stream);
  fs.unlink('/probe');
  if (fields.length !== 1) throw new Error('Unerwartete Ghostscript-Version (Dateisystem)');
  return fields[0]!;
}

/** Serve INPUT from `input` and collect OUTPUT; returns the finished output */
function attachFiles(fs: Fs, input: Uint8Array): () => Blob {
  const size = sizeField(fs);
  fs.writeFile(INPUT, new Uint8Array(1));
  const opened = fs.open(INPUT, 'r');
  const inputNode = opened.node;
  inputNode[size] = input.length;
  fs.close(opened);

  const read = fs.read.bind(fs);
  const write = fs.write.bind(fs);
  const parts: Blob[] = [];
  const block = new Uint8Array(BLOCK);
  let used = 0;
  let written = 0;

  fs.read = (stream, buffer, offset, length, position) => {
    if (stream.node !== inputNode) return read(stream, buffer, offset, length, position);
    const at = position ?? stream.position;
    const n = Math.max(0, Math.min(length, input.length - at));
    buffer.set(input.subarray(at, at + n), offset);
    if (position === undefined) stream.position += n;
    return n;
  };
  fs.write = (stream, buffer, offset, length, position, canOwn) => {
    if (stream.path !== OUTPUT) return write(stream, buffer, offset, length, position, canOwn);
    // pdfwrite only appends; anything else would damage the file unnoticed
    if ((position ?? stream.position) !== written) throw new Error('Ghostscript schreibt nicht fortlaufend');
    for (let done = 0; done < length; ) {
      const n = Math.min(length - done, BLOCK - used);
      block.set(buffer.subarray(offset + done, offset + done + n), used);
      used += n;
      done += n;
      if (used === BLOCK) {
        parts.push(new Blob([block]));
        used = 0;
      }
    }
    written += length;
    stream.node[size] = written;
    if (position === undefined) stream.position += length;
    return length;
  };
  return () => new Blob([...parts, block.subarray(0, used)], { type: 'application/pdf' });
}

// ============================================
// Conversion
// ============================================

/** A fresh instance: Ghostscript cannot be started twice in the same one */
async function instantiate(program: WebAssembly.Module, log: string[]): Promise<GhostscriptModule> {
  const { default: create } = await import('@okathira/ghostpdl-wasm');
  return new Promise((resolve, reject) => {
    create({
      print: (line: string) => log.push(line),
      printErr: (line: string) => log.push(line),
      instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        WebAssembly.instantiate(program, imports).then((instance) => done(instance, program), reject);
        return {};
      },
    }).then((module: GhostscriptModule) => resolve(module), reject);
  });
}

/** Convert an RGB PDF to CMYK (optionally PDF/X) — convertToCmyk() of the server */
export async function convertWithWasm(request: Omit<ConvertRequest, 'part' | 'fileName'>): Promise<Blob> {
  const { program, profile } = await loadGhostscript();
  const log: string[] = [];
  const gs = await instantiate(program, log);
  gs.FS.writeFile(request.profile.path, profile);
  if (request.pdfxVersion) {
    gs.FS.writeFile(DEFINITION, buildPdfXDefinition({ version: request.pdfxVersion, title: request.title, profile: request.profile }));
  }
  const output = attachFiles(gs.FS, request.pdf);
  const args = cmykArgs({
    inputPath: INPUT,
    outputPath: OUTPUT,
    definitionPath: DEFINITION,
    profilePath: request.profile.path,
    pdfxVersion: request.pdfxVersion,
    jpegQuality: request.jpegQuality,
    gsVersion: WASM_GS_VERSION,
  });
  let code: number;
  try {
    code = gs.callMain(args);
  } catch (error) {
    log.push(error instanceof Error ? error.message : String(error));
    code = -1;
  }
  const result = output();
  if (code !== 0 || result.size === 0) {
    throw new Error(`Ghostscript-Konvertierung fehlgeschlagen: ${log.slice(-5).join(' | ') || `Code ${code}`}`);
  }
  return result;
}
