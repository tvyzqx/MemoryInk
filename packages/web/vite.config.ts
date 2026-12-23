import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // registered in utils/app-update.ts, which also reloads open pages
      injectRegister: null,
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'MemoryInk – Fotobuch Ersteller',
        short_name: 'MemoryInk',
        description: 'Erstelle persönliche Fotobücher mit automatischem Layout und professionellem PDF-Export',
        theme_color: '#6366f1',
        background_color: '#0f0f23',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        icons: [
          {
            src: 'icons/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icons/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'icons/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        categories: ['photo', 'productivity', 'utilities'],
      },
      workbox: {
        // woff: fonts for the export on this device, it has to work without a connection (the editor uses woff2)
        globPatterns: ['**/*.{js,css,html,svg,ico,woff2,woff}'],
        navigateFallbackDenylist: [/^\/api/, /^\/exports/, /^\/licenses\//],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  worker: { format: 'es' },
  // ICC profile for CMYK on this device (export/ghostscript-wasm.ts)
  assetsInclude: ['**/*.icc'],
  server: {
    port: 3000,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
