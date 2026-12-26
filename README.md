# Leaflet

Leaflet is a free PDF editor that runs entirely in your web browser. Open a PDF, view its pages, and save a copy, all without creating an account or installing anything.

## Your files stay on your device

Leaflet never uploads your files. Everything happens on your own computer, phone, or tablet. Once the page has loaded, Leaflet keeps working even without an internet connection.

## Using Leaflet

1. Open Leaflet in your browser.
2. Select **Open PDF** and choose a file.
3. When you're done, select **Save** to download your copy.

Leaflet works in recent versions of Chrome, Edge, Firefox, and Safari, and on iPhone and iPad with iOS 17 or later.

## Hosting your own copy

1. Build Leaflet once: install Node.js, then run `npm install` and `npm run build` in the project folder.
2. Upload the `dist` folder to any static web host. Leaflet works at the root of a domain or in a sub-folder.

The recommended security headers are in `public/_headers`. Cloudflare Pages and Netlify read that file as is. On other hosts, copy the same headers into the host's configuration. Without them Leaflet still works, with slightly weaker protection.

## Using Leaflet offline

The first time you open Leaflet, it saves itself on your device and shows "Ready to work offline". After that it opens without an internet connection. On iPhone and iPad, add Leaflet to your Home Screen (tap Share, then Add to Home Screen) so it keeps working offline. When a new version is ready, Leaflet shows "Update available"; select Reload to switch to it.

## Licence

Leaflet is open source under the GNU Affero General Public License, version 3. See [LICENSE](LICENSE) for the full text.
