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
index.html                      Shell, CSP meta tag
public/_headers                 Cloudflare Pages headers
public/icons/                   App icons (192, 512, maskable 512, apple-touch 180)
scripts/check-spdx.mjs          Licence header check (npm run lint:spdx)
src/main.ts                     Mounts App
src/App.svelte                  Layout: toolbar, viewer or empty state, dialogs, notices
src/app/copy.ts                 Every user-facing string (exact copy, one place)
src/app/session.svelte.ts       Document session state machine (runes store)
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
src/files/open.ts               File picker, drag and drop, File System Access handle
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
