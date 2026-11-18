import { describe, it, expect, vi } from 'vitest';
import {
  importRemoteImages,
  projectNameForImport,
  fileNameForMime,
  guessImageMimeType,
  isImageName,
  failedSummary,
  type RemoteImageSource,
} from './remote-import';

const jpeg = (body = 'x') => new Response(new Blob([body], { type: 'image/jpeg' }), { status: 200 });

function source(name: string, load: RemoteImageSource['load'], mimeType?: string): RemoteImageSource {
  return { name, load, mimeType };
}

describe('importRemoteImages', () => {
  it('downloads in batches, keeps the order within a batch and reports progress', async () => {
    const batches: string[][] = [];
    const progress: number[] = [];
    const sources = Array.from({ length: 5 }, (_, i) =>
      source(`b${i}.jpg`, async () => {
        // later images finish first — the order must still follow the sources
        await new Promise((r) => setTimeout(r, (5 - i) * 2));
        return jpeg(`img${i}`);
      }),
    );
    const result = await importRemoteImages(
      sources,
      async (files) => {
        batches.push(files.map((f) => f.name));
      },
      { batchSize: 2, concurrency: 2, onProgress: (p) => progress.push(p.done) },
    );
    expect(result).toEqual({ imported: 5, failed: [], aborted: false });
    expect(batches).toEqual([['b0.jpg', 'b1.jpg'], ['b2.jpg', 'b3.jpg'], ['b4.jpg']]);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(5);
  });

  it('skips failed downloads, empty files and non-images and names them', async () => {
    const added: File[] = [];
    const result = await importRemoteImages(
      [
        source('ok.jpg', async () => jpeg()),
        source('404.jpg', async () => new Response('nope', { status: 404 })),
        source('throws.jpg', async () => {
          throw new Error('network');
        }),
        source('empty.jpg', async () => new Response(new Blob([], { type: 'image/jpeg' }))),
        source('notes.txt', async () => new Response(new Blob(['hi'], { type: 'text/plain' }))),
      ],
      async (files) => {
        added.push(...files);
      },
    );
    expect(added.map((f) => f.name)).toEqual(['ok.jpg']);
    expect(result.imported).toBe(1);
    expect(result.failed.sort()).toEqual(['404.jpg', 'empty.jpg', 'notes.txt', 'throws.jpg']);
  });

  it('takes the MIME type from the response, else the declared one, else the extension', async () => {
    const added: File[] = [];
    await importRemoteImages(
      [
        // HEIC asset delivered as JPEG rendition → extension follows the content
        source('IMG_1.HEIC', async () => jpeg(), 'image/heic'),
        source('scan.png', async () => new Blob(['p'])),
        source('raw', async () => new Blob(['w']), 'image/webp'),
      ],
      async (files) => {
        added.push(...files);
      },
    );
    expect(added.map((f) => [f.name, f.type])).toEqual([
      ['IMG_1.jpg', 'image/jpeg'],
      ['scan.png', 'image/png'],
      ['raw.webp', 'image/webp'],
    ]);
  });

  it('stops when aborted and does not hand over the running batch', async () => {
    const controller = new AbortController();
    const addFiles = vi.fn(async () => {});
    const sources = Array.from({ length: 6 }, (_, i) =>
      source(`a${i}.jpg`, async () => {
        if (i === 3) controller.abort();
        return jpeg();
      }),
    );
    const result = await importRemoteImages(sources, addFiles, { batchSize: 3, concurrency: 1, signal: controller.signal });
    expect(result.aborted).toBe(true);
    expect(result.imported).toBe(3);
    expect(addFiles).toHaveBeenCalledTimes(1);
  });
});

describe('helpers', () => {
  it('names a new project after the album unless the user typed a name', () => {
    expect(projectNameForImport('Mein Fotobuch', 'Norwegen 2026')).toBe('Norwegen 2026');
    expect(projectNameForImport('  ', 'Norwegen 2026')).toBe('Norwegen 2026');
    expect(projectNameForImport('Omas 80.', 'Norwegen 2026')).toBe('Omas 80.');
    expect(projectNameForImport('Mein Fotobuch')).toBe('Mein Fotobuch');
    expect(projectNameForImport('', ' ')).toBe('Mein Fotobuch');
  });

  it('recognises images and adjusts extensions', () => {
    expect(isImageName('a.JPG')).toBe(true);
    expect(isImageName('a.bin', 'image/png; charset=binary')).toBe(true);
    expect(isImageName('clip.mov', 'video/quicktime')).toBe(false);
    expect(guessImageMimeType('x.tif')).toBe('image/tiff');
    expect(guessImageMimeType('noext')).toBeUndefined();
    expect(fileNameForMime('a.jpeg', 'image/jpeg')).toBe('a.jpeg');
    expect(fileNameForMime('a.heic', 'image/jpeg')).toBe('a.jpg');
  });

  it('summarises failures in German', () => {
    expect(failedSummary([])).toBe('');
    expect(failedSummary(['a.jpg'])).toBe('1 Bild konnte nicht geladen werden: a.jpg.');
    expect(failedSummary(['a', 'b', 'c', 'd', 'e'])).toBe('5 Bilder konnten nicht geladen werden: a, b, c und 2 weitere.');
  });
});
