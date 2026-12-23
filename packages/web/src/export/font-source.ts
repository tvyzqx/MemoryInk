/**
 * The bundled fonts for the export in the browser: the same @fontsource files the server embeds.
 * The CSS (subsets and their unicode ranges) is part of the worker, the WOFF files are only
 * fetched when a text needs them — from the cache of the installed app, so also offline.
 */

import type { FontSource } from '@memoryink/pdf-exporter/browser';

const css = import.meta.glob<string>(
  [
    '/node_modules/@fontsource/*/400.css',
    '/node_modules/@fontsource/*/400-italic.css',
    '/node_modules/@fontsource/*/700.css',
    '/node_modules/@fontsource/*/700-italic.css',
  ],
  { query: '?raw', import: 'default', eager: true },
);

const files = import.meta.glob<string>(
  ['/node_modules/@fontsource/*/files/*-400-*.woff', '/node_modules/@fontsource/*/files/*-700-*.woff'],
  { query: '?url&no-inline', import: 'default', eager: true },
);

const WOFF_SIGNATURE = 0x774f4646; // „wOFF“

export const browserFontSource: FontSource = {
  async css(pkg, variant) {
    return css[`/node_modules/${pkg}/${variant}.css`] ?? null;
  },
  async file(pkg, file) {
    const url = files[`/node_modules/${pkg}/files/${file}`];
    if (!url) throw new Error(`Schriftdatei fehlt: ${file}`);
    let data: ArrayBuffer;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.arrayBuffer();
      // After an update the old files are gone and the server answers with index.html
      if (data.byteLength < 4 || new DataView(data).getUint32(0) !== WOFF_SIGNATURE) throw new Error('keine Schriftdatei');
    } catch {
      throw new Error('Eine Schrift konnte nicht geladen werden. Bitte die Verbindung prüfen, die Seite neu laden und erneut exportieren.');
    }
    return new Uint8Array(data);
  },
};
