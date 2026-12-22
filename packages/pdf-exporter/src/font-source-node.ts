import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import type { FontSource } from './font-faces.js';
import type { ImageSource } from './pdfkit-render.js';

// ============================================
// Font and image sources for the PDFKit renderer on the server
// ============================================

const require = createRequire(import.meta.url);

/** The @fontsource packages from node_modules */
export const nodeFontSource: FontSource = {
  async css(pkg, variant) {
    try {
      return await fs.readFile(require.resolve(`${pkg}/${variant}.css`), 'utf-8');
    } catch {
      return null;
    }
  },
  async file(pkg, file) {
    if (!/^[\w.-]+$/.test(file)) throw new Error(`Ungültiger Schriftdateiname: ${file}`);
    const dir = path.dirname(require.resolve(`${pkg}/400.css`));
    return new Uint8Array(await fs.readFile(path.join(dir, 'files', file)));
  },
};

/** Prepared images are local files (ImagePreparer) */
export const fileImageSource: ImageSource = {
  async load(src) {
    return new Uint8Array(await fs.readFile(src));
  },
};
