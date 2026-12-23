/**
 * Export on this device: the same flow as on the server (runExport) with fonts via fetch, images
 * via canvas, CMYK and PDF/X with Ghostscript as WebAssembly, results as Blobs.
 */

import { renderPagesWithPdfkit, runExport, type ExportPlatform } from '@memoryink/pdf-exporter/browser';
import { CanvasImagePreparer, PreparedImageStore } from './canvas-images.js';
import { browserFontSource } from './font-source.js';
import { convertWithWasm, loadGhostscript, WASM_CMYK_PROFILE, WASM_GS_VERSION } from './ghostscript-wasm.js';
import type { LocalExportMessage, LocalExportRequest } from './messages.js';

const post = (message: LocalExportMessage) => self.postMessage(message);

async function run({ project, settings, templates, originals }: LocalExportRequest): Promise<void> {
  const blobs = new Map<string, Blob>();
  const prepared = new PreparedImageStore();
  const seen = new Set<string>();
  let preparer: CanvasImagePreparer | null = null;

  const platform: ExportPlatform = {
    imagePreparer(dpi, quality) {
      preparer = new CanvasImagePreparer(originals, prepared, dpi, quality, (id) => {
        seen.add(id);
        post({ type: 'images', done: seen.size });
      });
      return preparer;
    },
    // only images of the project, and only originals: anything else is reported as missing
    resolveImage: (p, id) => (originals.has(id) && p.images.some((img) => img.id === id) ? id : null),
    render(pages, title) {
      preparer?.close(); // all images are prepared before the first page is drawn
      return renderPagesWithPdfkit(pages, { title, fonts: browserFontSource, images: prepared });
    },
    async ghostscriptVersion() {
      // before the slow part: without Ghostscript the export stops here and does not fall back to RGB
      post({ type: 'load' });
      await loadGhostscript();
      return WASM_GS_VERSION;
    },
    cmykProfile: async () => WASM_CMYK_PROFILE,
    async convertAndWrite({ part: _, fileName, ...convert }) {
      blobs.set(fileName, await convertWithWasm(convert));
    },
    async write(fileName, data) {
      const type = fileName.endsWith('.json') ? 'application/json' : 'application/pdf';
      blobs.set(fileName, new Blob([data as BlobPart], { type }));
    },
  };

  const { files, pageCount, report } = await runExport(
    project,
    // templates of the app first, then those only stored with the project
    new Map([...(project.templates ?? []), ...templates].map((t) => [t.id, t])),
    settings,
    { onProgress: (step) => post({ type: 'step', step }) },
    platform,
  );
  post({ type: 'done', files, pageCount, report, blobs });
}

self.onmessage = (event: MessageEvent<LocalExportRequest>) => {
  run(event.data).catch((error: unknown) => {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  });
};
