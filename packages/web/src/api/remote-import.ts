/**
 * Import from photo services (immich, Google Photos, Dropbox, WebDAV): download the
 * originals and hand them over as `File`s, so they end up in IndexedDB like local files
 * (survive a reload, full resolution in the export, EXIF and hash for duplicates).
 *
 * Downloads run with a few parallel requests and are passed on in small batches, so a
 * large album never sits completely in memory.
 */

export interface RemoteImageSource {
  /** File name in the project (also used for the MIME guess) */
  name: string;
  /** Declared MIME type, if the service reports one */
  mimeType?: string;
  /** Loads the image data */
  load: (signal?: AbortSignal) => Promise<Response | Blob>;
}

export interface RemoteImportProgress {
  /** Downloaded (or failed) so far */
  done: number;
  total: number;
  failed: number;
}

export interface RemoteImportResult {
  imported: number;
  /** Names of the images that could not be loaded */
  failed: string[];
  /** Aborted by the caller */
  aborted: boolean;
}

export interface RemoteImportOptions {
  /** Parallel downloads (default 4) */
  concurrency?: number;
  /** Files per hand-over (default 8) */
  batchSize?: number;
  signal?: AbortSignal;
  onProgress?: (progress: RemoteImportProgress) => void;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
};

export function guessImageMimeType(filename: string): string | undefined {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return undefined;
  return MIME_BY_EXT[filename.slice(dot + 1).toLowerCase()];
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|tiff?|avif)$/i;

/** Whether a file (by MIME type or extension) is an image */
export function isImageName(name: string, contentType = ''): boolean {
  const mime = contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (mime.startsWith('image/')) return true;
  return IMAGE_EXT.test(name);
}

/** The name with the extension matching the MIME type (e.g. HEIC original delivered as JPEG) */
export function fileNameForMime(name: string, mime: string): string {
  const current = guessImageMimeType(name);
  if (!mime || current === mime) return name;
  const ext = Object.entries(MIME_BY_EXT).find(([, m]) => m === mime)?.[0];
  if (!ext) return name;
  const dot = name.lastIndexOf('.');
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`;
}

async function toFile(source: RemoteImageSource, signal?: AbortSignal): Promise<File> {
  const data = await source.load(signal);
  let blob: Blob;
  if (data instanceof Blob) {
    blob = data;
  } else {
    if (!data.ok) throw new Error(`HTTP ${data.status}`);
    blob = await data.blob();
  }
  const headerMime = blob.type.split(';')[0]?.trim() ?? '';
  const mime = headerMime.startsWith('image/')
    ? headerMime
    : (source.mimeType?.startsWith('image/') ? source.mimeType : undefined) ?? guessImageMimeType(source.name);
  if (!mime) throw new Error('kein Bild');
  if (blob.size === 0) throw new Error('leere Datei');
  return new File([blob], fileNameForMime(source.name, mime), { type: mime });
}

/**
 * Download all sources and pass them to `addFiles` in batches (in source order within a batch).
 * Failed downloads are skipped and reported; the import itself continues.
 */
export async function importRemoteImages(
  sources: RemoteImageSource[],
  addFiles: (files: File[]) => Promise<void>,
  options: RemoteImportOptions = {},
): Promise<RemoteImportResult> {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const batchSize = Math.max(1, options.batchSize ?? 8);
  const { signal, onProgress } = options;
  const failed: string[] = [];
  let imported = 0;
  let done = 0;

  const report = () => onProgress?.({ done, total: sources.length, failed: failed.length });
  report();

  for (let start = 0; start < sources.length; start += batchSize) {
    if (signal?.aborted) return { imported, failed, aborted: true };
    const batch = sources.slice(start, start + batchSize);
    const files: (File | null)[] = new Array(batch.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const index = next++;
        const source = batch[index]!;
        if (signal?.aborted) return;
        try {
          files[index] = await toFile(source, signal);
        } catch {
          if (signal?.aborted) return;
          failed.push(source.name);
        }
        done++;
        report();
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker));
    if (signal?.aborted) return { imported, failed, aborted: true };
    const ok = files.filter((f): f is File => f !== null);
    if (ok.length) {
      await addFiles(ok);
      imported += ok.length;
    }
  }
  return { imported, failed, aborted: false };
}

/** Default name of a new project in the import step */
export const DEFAULT_PROJECT_NAME = 'Mein Fotobuch';

/**
 * Name for a project created by importing an album/folder: the name typed by the user,
 * or — if it is still the default — the album/folder name.
 */
export function projectNameForImport(typed: string, collectionName?: string): string {
  const name = typed.trim();
  const collection = collectionName?.trim();
  if ((!name || name === DEFAULT_PROJECT_NAME) && collection) return collection;
  return name || DEFAULT_PROJECT_NAME;
}

/** Short German summary of the failed downloads */
export function failedSummary(failed: string[]): string {
  if (!failed.length) return '';
  const shown = failed.slice(0, 3).join(', ');
  const rest = failed.length > 3 ? ` und ${failed.length - 3} weitere` : '';
  return `${failed.length === 1 ? '1 Bild konnte' : `${failed.length} Bilder konnten`} nicht geladen werden: ${shown}${rest}.`;
}
