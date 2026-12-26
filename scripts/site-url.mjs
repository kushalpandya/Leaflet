// SPDX-License-Identifier: AGPL-3.0-only
// Makes the link preview tags in index.html absolute when the build knows the site's address.

/**
 * Rewrites the relative `og:image` and `twitter:image` URLs against `site` and adds `og:url`.
 * Many link preview crawlers ignore relative image URLs. Without `site`, the HTML is unchanged.
 * @param {string} html
 * @param {string | undefined} site Absolute URL of the deployed app, such as `https://leaflet.example`.
 * @returns {string}
 */
export function absoluteMeta(html, site) {
  if (!site) return html;
  const url = new URL(site);
  url.search = '';
  url.hash = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const base = url.href;
  const out = html.replace(
    /(<meta\s+(?:property|name)="(?:og:image|twitter:image)"\s+content=")([^"]*)(")/g,
    (_, start, url, end) => `${start}${new URL(url, base).href}${end}`,
  );
  return out.replace(
    /(\s*)(<meta\s+property="og:type"[^>]*>)/,
    (_, space, tag) => `${space}${tag}${space}<meta property="og:url" content="${base}" />`,
  );
}

/**
 * A Vite plugin that applies `absoluteMeta` with the `LEAFLET_SITE_URL` environment variable at build time.
 * @returns {import('vite').Plugin}
 */
export function siteUrl() {
  return {
    name: 'leaflet-site-url',
    transformIndexHtml(html) {
      return absoluteMeta(html, process.env.LEAFLET_SITE_URL);
    },
  };
}
