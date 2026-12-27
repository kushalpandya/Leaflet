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
public/fonts/<family>/<style>.ttf  Bundled fonts (regular, bold, italic, bold-italic), precached
public/fonts/LICENSES/<family>.txt  Each family's licence (OFL 1.1)
scripts/check-spdx.mjs          Licence header check (npm run lint:spdx)
scripts/font-metrics.mjs        Writes src/text/metrics.json from the font files (rerun when fonts change)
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
src/app/router.ts               startRouter: shows the document the address names, on load and on Back/Forward
src/engine/types.ts             Shared types between worker and UI (DocInfo, PageSize, PageObject)
src/engine/document.ts          open, unlock, describe, save, saveWithObjects (pure, Node-tested)
src/engine/draw.ts              drawObjects: added text into page content; stackBalance, postScriptName
src/engine/objects.ts           fontsFor, layoutOf: what a save needs, without MuPDF (the client imports it)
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
src/recents/address.ts          parseAddress, formatAddress, newDocId (pure): `#doc=<id>&page=<n>`
src/recents/policy.ts           MAX_RECENTS, pickEvictions, fitsAfter (pure): which stored documents make way
src/recents/hash.ts             sha256, matchesStored: is a file still what was stored
src/recents/store.ts            Recent documents in OPFS and IndexedDB; best effort, never throws
src/recents/time.ts             relativeTime (pure): "5 minutes ago", "yesterday", then a date
src/recents/thumbnail.ts        makeThumbnail: page 1 at 160 px on its longer side, WebP (PNG fallback)
src/landing/RecentList.svelte   Continue where you left off: the recent documents under the drop zone
src/text/fonts.ts               FONT_MENU, fontKey, fontFileUrl: the bundled fonts and their files
src/text/metrics.json           Generated advance widths and vertical metrics per font file
src/text/layout.ts              layoutText, drawableText, stripInvisible, normalizeText, hasGlyphs (pure): lines for screen and PDF
src/text/fontface.ts            ensureFont: loads a font file into the page with FontFace, once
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
- Every MuPDF object created during an operation (`Page`, `Pixmap`, `StructuredText`, temporary documents) is `destroy()`ed before the operation returns. The only long-lived objects are the open `PDFDocument` and the worker's cache of `Font`s (see "Drawing on save").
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

With a document `ready`, `App.svelte` renders `src/ui/EditorBar.svelte` (one `role="toolbar"` labelled `Document toolbar`; on narrow screens its `.tools` row is fixed to the bottom and `.app.viewing` pads by `--editor-bottom-bar` so the viewer stays clear of it) above the viewer. Only built tools appear in the bar: no dead buttons. Its logo (narrow screens: back chevron) button, labelled `Back to start`, calls `session.leave()`, which synchronously returns to the landing page (dropping results still in flight), moves the address to the landing page and closes the document in the engine without waiting; the document stays in recent documents. `App.svelte` then focuses the drop zone after `tick()`. A file dragged over an open document shows a full-window overlay and replaces the document on drop. The properties panel (stage 2) goes in an `aside` right of the viewer.

The landing page (`src/landing/`) is the app's no-document state: `App.svelte` renders it whenever the session isn't `ready`, with the drop zone busy while `loading` and the password dialog over it while `password`. `window.__leafletForceInputPicker = true` is test-only: it makes `pickFile` use the file input, which Playwright's `filechooser` event can see, instead of `showOpenFilePicker`.

## Recent documents

Every open document has an address and a stored copy, so reload, Back/Forward and Safari unloading a background tab bring it back.

- **Addresses** live in the URL fragment: `#doc=<id>&page=<n>` (page 1-based). A fragment is never sent to any server and needs no host rewrite rules, so offline use, sub-folder hosting and plain static hosting keep working. Ids are 10 random characters from `abcdefghijkmnpqrstuvwxyz23456789` (`crypto.getRandomValues`), never derived from the file name or content, so a link reveals nothing. Opening a file pushes a history entry (or replaces it when the address already names the same document); scrolling and zooming update it with `replaceState`, throttled to once per 500 ms and flushed on `pagehide` and on `visibilitychange` to hidden (iOS can discard a hidden tab without `pagehide`). `src/app/router.ts` follows the address on load and on `popstate`: an id that isn't the shown document calls `session.openRecent`, no address calls `session.leave({ push: false })`, except while a newly chosen file is loading (that popstate is the late Back from Back to start; a real Back pressed in that moment is ignored too, deliberately, and the chosen file shows). A document entry pushed from the landing page carries history state `{ leaflet: 'from-landing' }`, so `leave()` and cancelling the password dialog go Back to that entry (Forward then returns to the document) instead of pushing or replacing.
- **Storage split** (`src/recents/store.ts`): the original bytes go in the Origin Private File System, directory `recents/`, one file per id. Where it can't write (Safari before 26 has no `createWritable`, so this is the usual iPhone path; also Playwright's WebKit), they go in IndexedDB store `files`: the Blob or File itself first (Safari keeps it on disk without reading it into memory), and an ArrayBuffer only where Blobs are refused (Playwright's WebKit). Reading handles both. IndexedDB database `leaflet`, version 1: store `recents` (key `id`, index `sha256`) holds `RecentMeta` plus the `FileSystemFileHandle` where there is one, `thumbnails` holds `{ type, data: ArrayBuffer }`. `RecentMeta` has `v: 1`; stage 2 adds the edit record under a new version. `page` in the stored entry is 1-based, as in the address; `zoom` is null unless the user chose one, so a fitted document refits at a new width. A lost connection (`close`, `versionchange`) is reopened next time. On startup `sweepOrphans` deletes stored bytes and thumbnails with no `recents` row, checking the row again right before each delete (and skipping ids mid-write) so a document stored during the sweep stays.
- **At most 5** (`MAX_RECENTS`). `putRecent` resolves `'stored' | 'full' | 'failed'`. It runs `pickEvictions` first: oldest `openedAt` out until there are at most 5 and, when `navigator.storage.estimate()` is known, `usage + 2 * incoming <= 0.8 * quota` (twice, because writing a file briefly takes a temporary copy). If even an empty store wouldn't fit it, it is `'full'` and nothing is evicted. It writes the new document first and removes the evicted ones only after, so a failed write loses nothing. The usage estimate can lag, so if the write runs out of space (`QuotaExceededError`) with evictions planned, they are removed and the write is tried once more; `'full'` only if that fails too. Any other failure is `'failed'` and evicts nothing. The order lives in `writeThenEvict` (`src/recents/policy.ts`), unit-tested with fake steps.
- **Across tabs, and failed writes**: the startup sweep and `putRecent` (plan, write, row, evictions) run under the Web Lock `leaflet-recents` (`exclusive` in `store.ts`), so one tab's sweep never deletes another tab's bytes mid-write and two tabs adding at once still keep at most 5; without `navigator.locks` they just run. Writing bytes never loses the old copy: a failed private file system write only discards its temporary copy, and when the bytes go to IndexedDB instead, the old private file system copy is removed only after that put succeeds (if it can't be removed, the new IndexedDB copy is undone and the write fails). So a failed `replaceBytes` leaves the old bytes and the row together.
- **Best effort**: every store function catches; reads resolve `null` or `[]`, writes resolve `false` or `'failed'`. A failure to store never blocks opening, viewing or saving. Only `'full'` shows the `noticeNotRemembered` notice; storage that is off or broken shows nothing. Either way the address is replaced with the landing address (keeping the entry's history state, so Back to start still goes Back), so a reload shows the landing page instead of claiming the document vanished. `navigator.storage.persist()` is never called (it can prompt). Writes for one document are queued in order in the session; `openRecent` waits for that document's queue and `openFile` waits for every queued write that stores new bytes (a new document, or a save) before looking for the same bytes, so a document opened or saved a moment ago is found once it is written.
- **Same bytes, same entry**: `openFile` hashes the bytes (SHA-256, `src/recents/hash.ts`, started before the bytes are transferred to the worker) and reuses an entry with the same hash: same id, its last page and zoom. Without `crypto.subtle` (insecure LAN origins) the hash is `''` and nothing is deduplicated.
- **Passwords** are never written to storage. Locked PDFs are stored still encrypted, with `pageCount: null` and no thumbnail. A password that worked is kept in memory per tab (`Map` keyed by recent id), so Back/Forward unlock silently; a reload or new tab asks again. Cancelling the password dialog removes the entry if this open created it. Removing an entry from the list, or Clear all, forgets its password too.
- **Thumbnails**: once a document that isn't locked is `ready` and its entry has none, the session renders page 1 with its longer side 160 px (`makeThumbnail`, `src/recents/thumbnail.ts`; the render is requested straight away, so it is that document's page even if another opens next), encodes it as WebP at 0.8 (browsers that can't encode WebP give PNG; `OffscreenCanvas.convertToBlob` where it exists, a canvas `toBlob` otherwise) and queues `putThumbnail` then `updateRecent(id, { hasThumbnail: true, pageCount })` behind the document's other writes, skipping both if the entry is gone (`hasRecent`). A document that needed a password never gets one, even once unlocked. `sweepOrphans` also deletes `thumbnails` rows with no `recents` row. Stage 2: a save that changes page 1 must clear `hasThumbnail` (and delete the stored thumbnail) so the next open renders a fresh one; otherwise thumbnails go stale after edits.
- **The list** (`src/landing/RecentList.svelte`) sits directly below the drop zone: a `section` labelled by its `Continue where you left off` heading, shown only when there are entries, most recently opened first. Each entry is one button (thumbnail, a lock for locked documents or a blank sheet while there is no thumbnail yet, name with ellipsis, `Opened <relativeTime>`, page count or `Password protected`) and a separate 44 px remove button named `Remove <name>`; `Clear all` sits in the heading row. Below 640px it is one card with a row per document; from 640px, 11rem paper cards in a grid of fixed columns (`count-<n>` class: at most 3 columns from 640px, 4 from 830px, 5 from 1024px, never more than there are entries; the breakpoints leave room for gutters and a scrollbar), with the section as wide as the grid so the heading row lines up with the cards. Under `(hover: hover) and (pointer: fine)` the remove button shows on hover or focus and has `pointer-events: none` while hidden; e2e tests hover the card before clicking it. While the landing page is `busy` (a file opening) every button in the list is disabled. It lists on mount and again after `session.settled()` (every queued write done), so a page or thumbnail written just after leaving a document shows. Thumbnails are object URLs, revoked when an entry goes and on unmount. Times refresh every minute. Removing goes through `session.removeRecent` / `session.clearRecents`, queued behind pending writes so a thumbnail can't land after its entry is deleted; focus moves to the next entry, the previous one, or the drop zone when the list empties. Choosing an entry calls `session.openFromList(id, page)`, which pushes its address like opening a file (with the from-landing history state) and then `openRecent`.
- **Saving** updates the entry to what was saved: its bytes and hash, and for a new copy its name (an unlocked copy also gets `locked: false` and its `pageCount`). Only a save that wrote the file in place (`strategy === 'overwrite'`) keeps the handle and updates the in-memory handle check; a download or share (a copy, or write access refused) clears the entry's handle, since the file behind it no longer matches the stored bytes. A file handle restored from storage may point at a file another app changed since: after write permission, Save reads it back and compares size and SHA-256 with the entry (`matchesStored`); if they differ, it saves a new copy (`copyName`, as for signed or repaired files) and drops the stored handle instead of overwriting.

Stage 2 must:

- Branch `onupgradeneeded` on `event.oldVersion` when it raises `DB_VERSION`, creating only what is new.
- Handle a tab still running version 1 after another tab upgrades: its connection closes and it stops storing; once edits exist it needs a prompt to reload.
- Persist or guard unsaved edits on every way out of a document: `leave()`, the router's Back/Forward, and Back to start.
- Decide whether reopening the untouched original file resumes an edited entry: `findBySha` matches the stored bytes, which change on save.
- Give `RecentMeta` a migration path: `v: 1` is a literal type, so a new version needs a union and an upgrade of stored rows.
- Clear thumbnails in `replaceBytes` (`hasThumbnail: false` and delete the stored image), so a save that changes page 1 doesn't leave a stale picture.
- (2b) In tagged PDFs (a `/StructTreeRoot` in the catalog), mark Leaflet's drawing as `/Artifact` or tag it into the structure tree; 2a draws it as untagged marked content (`/Leaflet`), which tagged-PDF checkers flag.

## Fonts and text layout

- **Menu** (`FONT_MENU` in `src/text/fonts.ts`, this order, which is also the fallback order): Arimo, Tinos, Cousine, Inter, Roboto, Open Sans, Lora, Merriweather, Playfair Display, Roboto Mono, Caveat. Each has `kind` (`sans`, `serif`, `mono`, `display`, `hand`) and `hasItalic` (false only for Caveat). Arimo, Tinos and Cousine are metric-compatible with Helvetica (Arial), Times and Courier and declare no Reserved Font Name, so they can be subset; MuPDF's built-in fonts can't be handed to the browser, so the same files serve the overlay and the PDF.
- **Files**: `public/fonts/<family>/<style>.ttf` with style `regular`, `bold`, `italic` or `bold-italic`; a style a family lacks maps to its upright file (`fontFileUrl`, `fontKey`, such as `inter-bold-italic`). Static instances only (MuPDF embeds only a variable font's default instance). Sources: Arimo, Tinos and Cousine (googlefonts/Arimo, googlefonts/tinos, googlefonts/cousine `fonts/ttf`, main; relicensed by Google from Apache 2.0 to OFL 1.1, so the licence files are OFL), Inter 4.1 (rsms/inter release, `extras/ttf`), Roboto 3.016 (roboto-3-classic release, `unhinted/static`), and the upstream repos' `fonts/ttf` for Open Sans, Roboto Mono, Lora (cyrealtype/Lora-Cyrillic), Merriweather (SorkinType), Playfair Display (aaronbell/Playfair-Display) and Caveat. All OFL 1.1; licences in `public/fonts/LICENSES/<family>.txt`, credits in `README.md`.
- **Reserved Font Names**: Lora, Merriweather and Playfair Display declare them, and the OFL counts subsetting as modification, after which the name may not be shown to users. So those files are shipped unchanged. (Liberation, the first choice for the classic trio, also has one; Arimo, Tinos and Cousine replaced it so the trio could be subset.) The others are subset with HarfBuzz's `hb-subset` as `hb-subset --unicodes="U+0020-007E,U+00A0-024F,U+0300-036F,U+0370-03FF,U+0400-04FF,U+2000-206F,U+20A0-20CF,U+2116,U+2122" --name-IDs='*' --no-hinting --drop-tables+=cvt,fpgm,prep,hdmx,VDMX,LTSH,gasp`: the same ranges as `RANGES` in the metrics script, every name record (copyright, licence, designer, URLs) kept, layout tables kept, hinting removed. Hinting only snaps outlines to the pixel grid on low-resolution screens (mostly Windows at 100%); high-DPI screens, macOS and iOS ignore it, and PDFs never use it, while it made up about a third of the trio's size. Advance widths don't change (the metrics regenerated identically), and a line at 12 px in Chromium on macOS rendered pixel-identical before and after. Use the same command when subsetting again. Sizes in bytes: merriweather 1,109,796, playfair-display 927,112, lora 837,492, roboto 593,440, inter 581,868, tinos 474,376, arimo 442,484, caveat 438,456, cousine 329,816, open-sans 258,420, roboto-mono 252,132; total 6,245,392 (about 6.2 MB). `vite.config.ts` precaches `ttf`.
- **Metrics**: `node scripts/font-metrics.mjs` (no dependencies; reads `head`, `hhea`, `hmtx`, `cmap`, `OS/2`) writes `src/text/metrics.json`: per font key, units per em, hhea, typo and win vertical metrics, the missing glyph's width and the advance width (font units, exact) of every covered code point within the ranges above (`RANGES` in the script), as runs `[first, width, ...]`. Characters outside the ranges count as missing in every font, so all families behave the same for unsupported scripts. `tests/unit/fonts.test.ts` fails if the committed metrics don't match the files; rerun the script after changing fonts.
- **One layout function**: `layoutText(text, style, width)` in `src/text/layout.ts` decides line breaks and positions for both the on-screen overlay and the saved PDF, so they can't disagree. `width` null grows the box (one line per paragraph); otherwise greedy wrapping at spaces and tabs (white space at a wrap belongs to no line, trailing white space stays if it fits, leading white space of a paragraph stays with the first word if both fit, else gets a line of its own), and a word wider than the box starts a new line and breaks between graphemes (`Intl.Segmenter`). Each `LaidLine` keeps the original text untouched, `text === original.slice(start, start + text.length)` (`start` is a UTF-16 index), so editing can map lines back to the text; renderers draw `drawableText(line.text)`, whose width is `line.width`.
- **Characters before measuring** (`drawableText` = `stripInvisible`, then `normalizeText`, then tabs): zero width format characters (U+00AD soft hyphen, U+200B-U+200F, U+2060-U+206F, U+FEFF) are dropped: they take no room, never choose a font, are never `missing`, and the engine must not draw them (`stripInvisible`). Text is NFC (`normalizeText`; the model should also normalise at input), so `e` plus U+0301 measures and draws as `é`. A tab is four spaces wide (no tab stops) and a place to wrap. Font choice, `missing` and `hasGlyphs` all look at the drawable text. Line height is 1.2 times the size; `ascent` is where CSS puts the baseline in a line box that tall (half leading plus the hhea ascender). Fallback: characters no font has are reported in `missing` and set aside; if the style's font lacks any of the rest, the first menu font of the same kind with all of them, else the first of any kind.
- **Kerning and ligatures are off** on screen (`font-kerning: none; font-variant-ligatures: none; font-feature-settings: "kern" 0, "liga" 0`) and in the PDF, so a line's width is the sum of its advance widths. `font-variant-ligatures: none` also turns off contextual alternates (Caveat and Inter use them).
- **Loading**: `ensureFont(id, style)` (`src/text/fontface.ts`) loads a file once with `FontFace` under the family `leaflet-<fontKey>`, one family per style so the browser never synthesises bold or italic; a failed load is retried on the next call. URLs are relative to the page (`document.baseURI`), so the worker must resolve them against the page too, not its own script URL.
- **Same vertical metrics everywhere**: `ensureFont` passes `ascentOverride` and `descentOverride` (hhea ascender and descender over units per em, as percentages, from `verticalMetrics`) and `lineGapOverride: '0%'`, so browsers use the metrics `Layout.ascent` assumes. This matters for Roboto, whose hhea (1900/-500) and win (2146/555) values differ without `USE_TYPO_METRICS`, which Windows would otherwise use; every other family already agrees. Safari supports the overrides only from 27.3, but Safari's CoreText reads hhea anyway.
- **Missing glyphs** (characters in `missing`) are drawn as the font's missing glyph at its `notdef` width; showing them on screen as a placeholder that matches is left to the overlay (Tasks 3 and 4).

## Drawing on save

- **View space**: page objects (`PageObject`, for now `TextObject`) are positioned in page view space: points from the top-left of the page as shown (after `/Rotate`), y down, the space the viewer and the overlay use. `describe` gives each page `rotate` (0, 90, 180, 270) and `box`, the shown page box (crop box) in PDF user space. `drawObjects` (`src/engine/draw.ts`) maps view space to user space with the inverse of MuPDF's `page.getTransform()`, so rotated pages and boxes not starting at 0,0 come out upright where the box was placed.
- **Save pipeline**: the dispatcher keeps the document's original bytes: as opened, or, once unlocked, the decrypted document saved to bytes at unlock (memory only, never stored). Unlocking therefore writes the whole document once, which takes time and a second copy's memory on large files; if that write fails, unlock still succeeds (the document opens and renders) and Save fails with `This document can't be saved: ...`. Every `save` (`{ op: 'save', objects }`) opens a fresh copy from those bytes, draws the objects, saves with the usual options and destroys the copy. Repeated saves never draw on top of earlier drawing, and the open document used for rendering is never changed. `copy.subsetFonts()` is never called: it would also subset the document's own fonts, gutting form field fonts that live only in `/AcroForm /DR`. Peak worker memory while saving is roughly 3 to 4 times the file size (the open document, the original bytes, the fresh copy and the saved output).
- **Content**: a page with objects gets `/Contents` rewritten as an array: a new stream of `q`s, the original streams untouched, then a new stream starting `\nQ` that draws everything inside its own `q ... Q` (text state reset first). `stackBalance` tokenizes the original content (skipping strings, hex strings, names, comments and inline image data; `<<` and `>>` are dictionary delimiters, never a hex string) to count unmatched `Q`s (`excess`) and unrestored `q`s (`open`): the first stream is `1 + excess` `q`s and the last starts with `open + 1` `Q`s, so the drawing always starts from the page's initial graphics state (no leftover `cm`, colour or clip). MuPDF (so Leaflet's own view) already treats an unmatched `Q` as a reset to the page's initial state; the prepended `q`s make other viewers match what Leaflet showed. Viewers that ignore extra `Q`s (PDFium, pdf.js, likely Acrobat) will show such malformed pages differently after a save. `reset-Q.pdf` pins this: rendered by MuPDF, the page is pixel-identical before and after a save outside the added box. Unreadable content counts as balanced. The page gets its own `/Resources` and `/Font` dictionaries (shallow copies of the inherited ones), so shared resources are never changed; fonts are named `Leaflet<n>`, avoiding names in use.
- **Marked content**: each object is `/Leaflet <</Id (<id>)>> BDC ... EMC` around its `BT ... ET`. The id is a literal string (backslash and parentheses escaped) when it is printable ASCII, else UTF-16BE hex with a byte order mark. 2b adds the hidden record that goes with it.
- **Text**: one `layoutText(text, style, width)` per box, the same call the overlay makes. Each line is drawn as `drawableText(line.text)` (invisible characters dropped, NFC, tabs as four spaces), never `line.text` or `stripInvisible` alone, so tabs and decomposed accents draw exactly what was measured; lines that draw nothing are skipped. The font is `layout.font` (after fallback) in the box's style, added with `doc.addFont` (Type0, Identity-H, glyph ids as codes, ToUnicode from the font so text extracts), once per font per save. Fonts are subset in a scratch document: each font is added there with one page showing exactly the glyph ids used (plus glyph 0), `subsetFonts()` runs on the scratch document, and the subset font dictionaries are grafted into the copy (`newGraftMap`), keeping MuPDF's `ABCDEF+` subset tag. The dispatcher creates each `Font` under its PostScript name (name ID 6, `postScriptName`), so `BaseFont` reads like `ABCDEF+Arimo-Regular`, not the cache key. Characters the metrics lack (`hasGlyphs` false) are drawn as glyph 0, the missing glyph. Colour is `#RRGGBB` as an `rg` fill (black if unreadable). Each line gets its own `Tm` at `x + line.x` and the baseline `y + i * lineHeight + ascent`. MuPDF writes `/W` widths truncated to whole 1/1000 em, so each line is one `TJ` whose numeric adjustments pull glyphs back onto the layout's exact advances whenever the drift reaches 0.005 pt.
- **Fonts request**: the worker never fetches. `EngineClient.save(objects)` works out the font files the objects need (`fontsFor`, after fallback), fetches the ones not sent to this worker yet (URLs from `fontFileUrl`, resolved against `document.baseURI`, same-origin), hands them over with `{ op: 'fonts', files }` (bytes transferred), then saves. Loads are kept per key as promises, so a save waits for every font it needs, including loads another save started. The dispatcher keeps a `Font` per `fontKey` for its lifetime; a save needing a font it doesn't have fails. A failed fetch makes that save fail and is retried on the next.
- `src/text/layout.ts` imports `metrics.json` with `with { type: 'json' }`, so Node can load the engine directly (Playwright's `save.spec.ts` imports `document.ts`).

## Offline and updates

- `vite-plugin-pwa` generates a Workbox service worker that precaches every built file (`js`, `css`, `html`, `wasm`, `svg`, `png`, `woff2`, `ttf`), including the roughly 10 MB MuPDF engine and the 6.2 MB of fonts (about 17 MB in all), so `maximumFileSizeToCacheInBytes` is 16 MB. It skips `og.png`, which only link preview crawlers fetch.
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
