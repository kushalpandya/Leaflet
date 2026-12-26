# AGENTS.md

Technical source of truth for contributors and coding agents working on Leaflet, a local-first, open-source browser PDF editor.

## Stack

- Svelte 5 (runes) single-page app, built with Vite 8, TypeScript 5.9 in strict mode.
- PDF engine: `mupdf` (WebAssembly), pinned to exactly `1.28.6`, running in a module Web Worker.
- Offline support: `vite-plugin-pwa` (Workbox service worker).
- Tests: Vitest (unit, Node) and Playwright (end to end; Chromium, Firefox, WebKit, iPhone 15, iPad Pro 11).
- Build target `es2022` (MuPDF's module uses top-level await). `package.json` is `"type": "module"`.

## Folder map

```
LICENSE                         AGPL-3.0 full text
README.md                       Human docs: what Leaflet is, using it, self-hosting
AGENTS.md                       Technical source of truth for contributors and agents
package.json / tsconfig.json / vite.config.ts / svelte.config.js / playwright.config.ts
index.html                      Shell, CSP meta tag, favicon and Home Screen icon links
design/logo/                    Logo source SVGs (dark app icon, full-bleed dark, light, adaptive favicon)
public/_headers                 Security headers for Cloudflare Pages and Netlify
public/favicon.svg              Adaptive favicon (light and dark via prefers-color-scheme)
public/icons/                   PNG app icons rendered from design/logo/
scripts/check-spdx.mjs          Licence header check (npm run lint:spdx)
scripts/preview-headers.mjs     Vite plugin: vite preview sends the public/_headers policy
scripts/render-icons.sh         Renders public/icons/ from design/logo/
src/main.ts                     Mounts App
src/App.svelte                  Layout: toolbar, viewer or empty state, dialogs, notices
src/app/copy.ts                 Every user-facing string (exact copy, one place)
src/app/session.svelte.ts       Document session state machine (runes store)
src/app/install.ts              shouldShowInstallHint (pure): the iOS Add to Home Screen hint
src/engine/types.ts             Shared types between worker and UI
src/engine/document.ts          open, unlock, describe, save (pure, Node-tested)
src/engine/render.ts            renderPage, clampScale (pure, Node-tested)
src/engine/protocol.ts          Request/response message shapes
src/engine/dispatch.ts          createDispatcher: one request in, one response out (Node-tested)
src/engine/worker.ts            Module worker entry: queues messages in order, loads dispatch.ts lazily
src/engine/client.ts            EngineClient: promise RPC over a Worker
src/viewer/layout.ts            layoutPages, visiblePages (pure)
src/viewer/lru.ts               Small LRU cache (pure)
src/viewer/Viewer.svelte        Scroll container, zoom, virtualization
src/viewer/PageCanvas.svelte    One page: placeholder sized box, canvas when rendered
src/files/open.ts               File picker, drag and drop, File System Access handle, launchQueue
src/files/save.ts               chooseSaveStrategy (pure), saveFile, unlockedName
src/ui/Toolbar.svelte           Open, Save, zoom controls, Source code link
src/ui/PasswordDialog.svelte
src/ui/Notice.svelte            Dismissible banner for notices
src/ui/PwaStatus.svelte         Offline-ready indicator, update prompt, iOS install hint
tests/fixtures/make.ts          Generates all fixture PDFs with MuPDF
tests/unit/*.test.ts            Vitest (Node)
tests/e2e/*.spec.ts             Playwright
```

Some of these files don't exist yet; they arrive as the foundation work lands.

## Rules

- Licence is AGPL-3.0-only. Every source file (`.ts`, `.svelte`, `.js`, `.mjs`, `.css`, `.html`) starts with an SPDX line: `// SPDX-License-Identifier: AGPL-3.0-only`, or `<!-- ... -->` / `/* ... */` where the syntax requires. `npm run lint:spdx` enforces this.
- No em dashes or en dashes as punctuation anywhere: UI copy, comments, docs, commit messages. Hyphens in compounds and ranges are fine.
- All user-facing strings live in `src/app/copy.ts`. Don't inline UI text in components.
- No AI attribution in commits. Commits are few and logical, with a short imperative subject in sentence case and a body explaining why.
- `docs/superpowers/` is git-ignored. Never commit it.
- `mupdf` stays pinned to exactly `1.28.6`.
- After the app loads, the only network requests allowed are same-origin fetches of Leaflet's own files. No third-party requests of any kind.
- Saving is always a full rewrite with `garbage=compact,compress,encrypt=none`. Never `incremental`. (`decrypt` is deprecated in this MuPDF version; use `encrypt=none`.)
- Every MuPDF object created during an operation (`Page`, `Pixmap`, `StructuredText`, temporary documents) is `destroy()`ed before the operation returns. The only long-lived object is the open `PDFDocument`.
- Supported browsers: last two major versions of Chrome, Edge, Firefox, Safari; iOS/iPadOS 17+.
- Layout is responsive: toolbar on top at widths of 768px and up, a bottom bar below that. Touch targets are at least 44x44 px.
- `README.md` is for people using Leaflet: plain second person, task first, no package or function names. Technical detail belongs here.

## Running checks

```sh
npm install
npx playwright install chromium firefox webkit   # first time only

npm run dev          # local dev server
npm run build        # production build into dist/
npm run preview      # serve the production build

npm run check        # svelte-check, fails on warnings
npm run lint:spdx    # licence headers
npm test             # Vitest unit tests (Node)
npm run e2e          # Playwright; builds and serves on port 4173
```

## Offline and updates

- `vite-plugin-pwa` generates a Workbox service worker that precaches every built file (`js`, `css`, `html`, `wasm`, `svg`, `png`, `woff2`), including the roughly 10 MB MuPDF engine, so `maximumFileSizeToCacheInBytes` is 16 MB.
- `registerType: 'prompt'`: a new version waits. `src/ui/PwaStatus.svelte` shows "Update available" with a Reload button, disabled while `session.dirty` is true so an update never discards edits. It also shows "Ready to work offline" for 4 seconds after the first precache, and on iOS Safari outside the Home Screen app a dismissible install hint, remembered in `localStorage` under `leaflet.installHintDismissed`.
- Vite `base: './'`, so one build works at a domain root or in a sub-folder.
- The manifest declares `file_handlers` for `application/pdf`. Installed Chromium apps receive the file through `window.launchQueue`, which `onLaunchFile` in `src/files/open.ts` passes to `session.openFile`.
- Playwright only supports service workers in Chromium, so `tests/e2e/offline.spec.ts` runs there only.

## Security headers

- `public/_headers` holds the policy for every path: CSP, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff`. `tests/unit/headers.test.ts` pins the exact values.
- `index.html` repeats the CSP as a meta tag (minus `frame-ancestors`, which meta tags can't carry), so hosts that ignore `_headers` still get it. Keep the two in sync; the unit test checks this.
- `'wasm-unsafe-eval'` is required to compile MuPDF's WebAssembly. `'unsafe-inline'` in `style-src` covers Svelte's inline style attributes.
- No `Cross-Origin-Embedder-Policy`. The `mupdf` 1.28.6 npm build is single-threaded, so cross-origin isolation (needed only for `SharedArrayBuffer`) buys nothing, and COEP can break blob and image loading. Revisit only if a threaded MuPDF build is adopted.
- `scripts/preview-headers.mjs` is a Vite plugin that parses `public/_headers` and sends its headers with every `vite preview` response, so the whole Playwright suite (page, engine worker and service worker) runs under the production policy. The dev server doesn't send them.
- `tests/e2e/network.spec.ts` opens, unlocks and saves a PDF on every project and fails on any request to another origin (listening on the browser context, so service worker fetches count) or any CSP violation. It also checks the preview server sent the CSP header.

## App icons

The logo sources live in `design/logo/`. `leaflet-dark.svg` is the app icon everywhere; `leaflet-dark-full-bleed.svg` is the same artwork on a plain square (no `rx`), used where the platform masks or rounds the icon itself (`apple-touch-icon.png`, `maskable-512.png`); the artwork sits within the maskable 80% safe zone. `public/favicon.svg` is a copy of `leaflet-favicon.svg`. The PNGs in `public/icons/` are committed and were generated with `sh scripts/render-icons.sh` (macOS: headless Google Chrome renders each SVG at 1024 px on a transparent background, then ImageMagick's `magick` scales it down). Rerun it after changing a logo SVG; no npm dependency is involved.

## Deploys

Cloudflare Pages project built from the GitHub `main` branch. Build command `npm run build`, output directory `dist`. `public/_headers` is copied into `dist` and applied by Pages. Pull requests get preview deployments.
