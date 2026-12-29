<p align="center">
  <img src="design/logo/leaflet-dark.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Leaflet</h1>

<p align="center">
  A free PDF editor that runs in your browser. Your files never leave your device.
</p>

<p align="center">
  <a href="https://kushalpandya.github.io/Leaflet/"><strong>Open Leaflet</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#hosting-your-own-copy">Host your own</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#licence">Licence</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="900" alt="Leaflet editing a PDF, with added text, a signature, a highlight and a comment">
  <br>
  <sub>Editing a PDF in Leaflet, shown in the light and dark themes.</sub>
</p>

Leaflet lets you fill in, sign, mark up and change PDFs without uploading
them anywhere and without an account. Open a file, make your changes and
save it back to your device. It works on computers, phones and tablets, and
keeps working offline once it has loaded.

## Features

### Add to a page

- **Text:** type anywhere on the page, in a choice of fonts, sizes, styles
  and colours. On a form with lines to write on, your text settles onto the
  line.
- **Signatures:** draw one with a finger, mouse or Apple Pencil, or take a
  photo of your signature on paper and Leaflet removes the background. Your
  last three signatures are remembered, ready for the next document.
- **Pictures:** add a photo or image. Location and camera details are left
  out.
- **Shapes and drawing:** lines, arrows, rectangles, ellipses and triangles,
  a pen, and a highlighter that lets the text show through.
- **Comments:** speech bubbles that point at what they're about.
- **Copy and paste:** copy text, signatures, pictures and shapes you added
  and paste them on another page or into another document, or paste a
  screenshot straight onto a page.

### Change what's there

- **Edit text:** click a line of the PDF's own text and retype it. Leaflet
  uses the document's own font when it can, and keeps amounts lined up.
- **Highlight, underline and strike out** the words on a page.
- **Fill in forms:** type into fields, tick boxes and pick from lists. Save
  the form still fillable, or a flattened copy with the answers locked in.
- **Redact for real:** what's under a Redact or Whiteout box is removed from
  the saved file, not just covered up. Leaflet asks before every save that
  removes something.

### Pick up where you left off

- Your last five documents are remembered in this browser, with any
  changes you haven't saved yet, so a reload or a closed tab loses nothing.
- PDFs saved by Leaflet open with your additions still editable, in any
  browser.
- **Undo** and **Redo** for every change, and keyboard shortcuts for the
  common tools.
- **Reset to original** takes the document back to how it was last saved,
  after asking. Changed your mind? Undo brings everything back.

## Your files stay on your device

Leaflet never uploads your files. Everything happens in your browser, on
your own computer, phone or tablet, and nothing is sent anywhere, not even
to us. Recent documents and remembered signatures are kept in this browser
only, until you remove them. On a shared computer, select **Clear all** on
the start page when you're finished.

Passwords are never kept: a PDF with a password asks for it again after a
reload.

## Saving

On a computer, **Save** first shows the finished PDF in your browser's own
PDF viewer, so you can check it (or print it) before anything is written.
Select **Download** to keep it.

- In Chrome or Edge on a computer, Leaflet saves back to the file you
  opened (your browser asks the first time).
- On iPhone and iPad, the share sheet opens, so you can choose Save to
  Files.
- Everywhere else, your browser downloads the PDF.

A PDF that had a password, was signed or restricted, or had to be repaired
is always saved as a new copy, so the original stays as it was.

Leaflet works in recent versions of Chrome, Edge, Firefox and Safari, and on
iPhone and iPad with iOS 17 or later. To use it offline on iPhone or iPad,
add it to your Home Screen.

## Hosting your own copy

1. Install Node.js, then run `npm install` and `npm run build` in the
   project folder.
2. Upload the `dist` folder to any static web host, at the root of a domain
   or in a sub-folder.

- **Security headers:** the recommended ones are in `public/_headers`, which
  Cloudflare Pages and Netlify read as is. On other hosts, copy them into
  the host's settings.
- **Link previews:** set `LEAFLET_SITE_URL` to your copy's address when you
  build, so shared links show a preview image.
- **Changed code:** if you change Leaflet, set `LEAFLET_SOURCE_URL` to where
  your changed code is published. The licence asks for this.

## Architecture

Leaflet is a static web app with no server of its own. The page shows your
document and the things you add; a PDF engine running in the background in
your browser reads, draws and saves the PDF. What you add stays editable
because Leaflet records it inside the saved file.

| Part | Built with |
| --- | --- |
| App | Svelte 5, TypeScript, Vite |
| PDF engine | MuPDF (WebAssembly), in a Web Worker |
| Offline and install | Service worker and web app manifest (vite-plugin-pwa, Workbox) |
| Storage on your device | IndexedDB and the Origin Private File System |
| Fonts | Eleven open fonts bundled with the app (see below) |
| Tests | Vitest and Playwright (Chromium, Firefox, WebKit, iPhone, iPad) |

Contributors and coding agents: the technical details live in
[AGENTS.md](AGENTS.md).

## Licence

[AGPL-3.0](LICENSE)

### Fonts

Leaflet comes with these fonts, all under the SIL Open Font License 1.1:
Arimo, Tinos and Cousine (Steve Matteson and Google), Inter (Rasmus
Andersson), Roboto and Roboto Mono (Christian Robertson and Google), Open
Sans (Steve Matteson), Lora (Cyreal), Merriweather (Sorkin Type), Playfair
Display (Claus Eggers Sørensen) and Caveat (Impallari Type). Their licences
are in [public/fonts/LICENSES](public/fonts/LICENSES). Lora, Merriweather and
Playfair Display are included unchanged; the others are trimmed to the
characters Leaflet uses.
