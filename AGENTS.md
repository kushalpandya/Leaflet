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
index.html                      Shell, CSP meta tag, link preview tags, favicon and Home Screen icon links
design/social/og.svg            Link preview image source (rendered to public/og.png)
design/logo/                    Logo source SVGs (dark app icon, full-bleed dark, light, adaptive favicon)
public/_headers                 Security headers for Cloudflare Pages and Netlify
public/favicon.svg              Adaptive favicon (light and dark via prefers-color-scheme)
public/icons/                   PNG app icons rendered from design/logo/
scripts/check-spdx.mjs          Licence header check (npm run lint:spdx)
scripts/preview-headers.mjs     Vite plugin: vite preview sends the public/_headers policy
scripts/site-url.mjs            Vite plugin: absolute link preview URLs when LEAFLET_SITE_URL is set
scripts/source-url.mjs          sourceUrl: validates LEAFLET_SOURCE_URL for the Source code links
scripts/render-icons.sh         Renders public/icons/ from design/logo/ and public/og.png from design/social/og.svg
src/main.ts                     Mounts App
src/build-env.d.ts              Declares __LEAFLET_SOURCE_URL__, defined by vite.config.ts
src/App.svelte                  Layout: landing page, or editor bar and viewer; drag overlay, dialogs, notices, Open shortcut
src/app/copy.ts                 Every user-facing string (exact copy, one place)
src/app/theme.css               Logo palette as CSS custom properties (light and dark), page-wide rules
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
src/landing/Landing.svelte      The no-document state: header, hero, drop zone, chips, How it works, footer
src/landing/DropZone.svelte     The illustrated page as one Open PDF button, with drag feedback
src/landing/PageIllustration.svelte  Inline SVG page whose corner folds into the logo's leaf
src/landing/shortcut.ts         shortcutLabel, isOpenShortcut (pure): Cmd+O on Apple, Ctrl+O elsewhere
src/files/open.ts               File picker, drag and drop, isPdfFile, File System Access handle, launchQueue
src/files/save.ts               chooseSaveStrategy (pure), saveFile, unlockedName
src/ui/EditorBar.svelte         Open document's bar: close, file name, tools, zoom, Save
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
- Layout is responsive: with a document open, the editor bar is one row on top at widths of 768px and up; below that, a slim header (close, file name, Save) and a tool bar fixed to the bottom. Touch targets are at least 44x44 px.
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
npm run e2e          # Playwright; builds and serves on http://127.0.0.1:4173
```

The dev and preview servers listen on all interfaces (`host: true` in `vite.config.ts`), so phones on the same network can open `http://<computer's LAN IP>:<port>`. Over plain HTTP on a LAN address the browser treats the page as insecure, so the service worker (offline and install) and saving back to the original file are unavailable there. Use `127.0.0.1` on the computer, or an HTTPS preview deployment, for full device testing. Playwright's `vite preview` runs with `--bypass-lock` so it starts even while another preview server is running.

## Theme

`src/app/theme.css` holds the logo palette, dark roast, caramel and sage, as custom properties on `:root`, with dark values under `prefers-color-scheme: dark`. Components use only these variables. Roast browns (`#2A1E17` family) carry text and ink, caramel (`--accent`, `#9A5A26` light, `#D4955A` dark) carries buttons, outlines and icons, and sage (`--leaf`, `#7E9A62` light, `#9DB57F` dark) is the only green, for the leaf. `--page` is paper (white in light, `#F4ECDF` in dark), so text drawn on it uses `--on-page` and `--on-page-muted`, which stay dark in both schemes. `--shadow` is an RGB triple for `rgb(var(--shadow) / alpha)`. `--logo-tile`, `--logo-paper`, `--logo-lines` and `--logo-leaf` (`#9DB57F`, the icon's sage) draw the app icon the same in both schemes. `App.svelte` sets `--float-space` to the height of the floating PWA messages so the landing page pads its bottom by that much.

Every text and background pair meets WCAG AA (4.5:1 body text, 3:1 large text and UI outlines), checked with the WCAG relative luminance formula; no value needed adjusting. Lowest pairs: light `--on-accent` on `--accent` 5.43:1, `--muted` on `--bg-deep` 6.23:1, `--danger` on `--bg-deep` 5.13:1; dark `--danger` on `--surface` 5.88:1, `--on-page-muted` on `--page` 6.77:1, `--on-accent` on `--accent` 7.20:1. Caramel as an outline: 4.27:1 on light `--bg-deep`, 5.27:1 on dark `--surface`.

With a document `ready`, `App.svelte` renders `src/ui/EditorBar.svelte` (one `role="toolbar"` labelled `Document toolbar`; on narrow screens its `.tools` row is fixed to the bottom and `.app.viewing` pads by `--editor-bottom-bar` so the viewer stays clear of it) above the viewer. Only built tools appear in the bar: no dead buttons. Its close button calls `session.close()`, which closes the document in the engine, drops any results still in flight and returns to the landing page. A file dragged over an open document shows a full-window overlay and replaces the document on drop. The properties panel (stage 2) goes in an `aside` right of the viewer.

The landing page (`src/landing/`) is the app's no-document state: `App.svelte` renders it whenever the session isn't `ready`, with the drop zone busy while `loading` and the password dialog over it while `password`. `window.__leafletForceInputPicker = true` is test-only: it makes `pickFile` use the file input, which Playwright's `filechooser` event can see, instead of `showOpenFilePicker`.

## Offline and updates

- `vite-plugin-pwa` generates a Workbox service worker that precaches every built file (`js`, `css`, `html`, `wasm`, `svg`, `png`, `woff2`), including the roughly 10 MB MuPDF engine, so `maximumFileSizeToCacheInBytes` is 16 MB. It skips `og.png`, which only link preview crawlers fetch.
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

The logo sources live in `design/logo/`. `leaflet-dark.svg` is the app icon everywhere, the same in both schemes: dark roast tile `#2A1E17`, warm paper `#F8F3E9`, sage leaf `#9DB57F`, lines `#C9B9A6` and a caramel `#D4955A` caret. `leaflet-light.svg` keeps the paper gradient with a white page, leaf `#7E9A62` and roast marks. The favicon follows the scheme (light colours, or the roast tile with the `#9DB57F` leaf). `vite.config.ts` `BRAND` (manifest theme and background colour) is `#2A1E17`; `index.html` has `theme-color` `#F8F3E9` for light and `#2A1E17` for dark. `leaflet-dark-full-bleed.svg` is the same artwork on a plain square (no `rx`), used where the platform masks or rounds the icon itself (`apple-touch-icon.png`, `maskable-512.png`); the artwork sits within the maskable 80% safe zone. `public/favicon.svg` is a copy of `leaflet-favicon.svg`. The PNGs in `public/icons/` are committed and were generated with `sh scripts/render-icons.sh` (macOS: headless Google Chrome renders each SVG at 1024 px on a transparent background, then ImageMagick's `magick` scales it down). Rerun it after changing a logo SVG; no npm dependency is involved.

## Deploys

Cloudflare Pages project built from the GitHub `main` branch. Build command `npm run build`, output directory `dist`. `public/_headers` is copied into `dist` and applied by Pages. Pull requests get preview deployments.

Set the `LEAFLET_SITE_URL` environment variable in the Pages project to the production address (for example `https://leaflet.example`). The `siteUrl` plugin in `scripts/site-url.mjs` then rewrites the `og:image` and `twitter:image` tags in `index.html` to absolute URLs and adds `og:url`, since many link preview crawlers ignore relative image URLs. Unset, the tags stay relative and the build is otherwise identical.

`LEAFLET_SOURCE_URL` sets where the landing page's Source code and Host your own copy links point (default `https://github.com/kushalpandya/Leaflet`). The AGPL requires that people using a changed copy can get its source, so anyone deploying modified code sets it to their published repository. `vite.config.ts` reads it through `sourceUrl` in `scripts/source-url.mjs`, which fails the build unless it is an http or https URL, and exposes it as `__LEAFLET_SOURCE_URL__` (declared in `src/build-env.d.ts`). The self-host link is that URL plus `#hosting-your-own-copy`.

## Link previews

`index.html` carries the title, description, Open Graph and Twitter card tags. Their title and description text duplicates `copy.metaTitle` and `copy.metaDescription`, since `index.html` is static; `tests/unit/meta.test.ts` keeps them equal and checks `public/og.png` is 1200x630 and under 200 KB. The preview image source is `design/social/og.svg` (warm paper gradient, the app icon, wordmark, hero line and sub-line in system fonts). `sh scripts/render-icons.sh` renders it with headless Chrome at 1200x630, baking in the Mac's system font, and reduces it to a 256 colour palette (full colour is about 235 KB). Rerun it after changing the SVG or the hero copy.
