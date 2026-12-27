// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { VitePWA } from 'vite-plugin-pwa';
import { previewHeaders } from './scripts/preview-headers.mjs';
import { siteUrl } from './scripts/site-url.mjs';
import { sourceUrl } from './scripts/source-url.mjs';
import copy from './src/app/copy';

/** The dark app icon's background, used for the browser and splash colours. */
const BRAND = '#2A1E17';

export default defineConfig({
  define: {
    // The Source code links. Anyone serving a changed copy sets LEAFLET_SOURCE_URL to its code (AGPL).
    __LEAFLET_SOURCE_URL__: JSON.stringify(sourceUrl(process.env.LEAFLET_SOURCE_URL)),
  },
  // Relative URLs, so the same build works at a domain root or in a sub-folder.
  base: './',
  plugins: [
    svelte(),
    // `vite preview` sends the production security headers, so end-to-end tests run under them.
    previewHeaders(),
    // With LEAFLET_SITE_URL set, link preview image URLs become absolute, as many crawlers need.
    siteUrl(),
    VitePWA({
      // A new version waits until the user chooses Reload, so an open document is never lost.
      registerType: 'prompt',
      manifest: {
        name: 'Leaflet',
        short_name: 'Leaflet',
        description: copy.metaDescription,
        display: 'standalone',
        start_url: '.',
        scope: '.',
        theme_color: BRAND,
        background_color: BRAND,
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Installed Chromium apps can be the system's handler for PDFs; files arrive through launchQueue.
        file_handlers: [{ action: '.', accept: { 'application/pdf': ['.pdf'] } }],
      },
      workbox: {
        // ttf: the bundled fonts in public/fonts, drawn on screen and embedded in saved PDFs.
        globPatterns: ['**/*.{js,css,html,wasm,svg,png,woff2,ttf}'],
        // The MuPDF engine is about 10 MB uncompressed.
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        // The link preview image is only for crawlers; the app never shows it.
        globIgnores: ['og.png'],
      },
    }),
  ],
  // Listen on all interfaces: 127.0.0.1 on this computer, and the LAN address for phones and tablets.
  server: {
    host: true,
  },
  preview: {
    host: true,
  },
  build: {
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});
