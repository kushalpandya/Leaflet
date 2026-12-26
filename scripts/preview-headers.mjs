// SPDX-License-Identifier: AGPL-3.0-only
// Applies public/_headers to `vite preview`, so the production build is tested under the real policy.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Parses a Cloudflare Pages / Netlify `_headers` file into path patterns and their headers.
 * @param {string} text
 * @returns {Map<string, Map<string, string>>}
 */
export function parseHeaders(text) {
  /** @type {Map<string, Map<string, string>>} */
  const blocks = new Map();
  /** @type {Map<string, string> | null} */
  let current = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = new Map();
      blocks.set(raw.trim(), current);
      continue;
    }
    if (!current) throw new Error(`Header outside a path block: ${raw}`);
    const colon = raw.indexOf(':');
    if (colon < 0) throw new Error(`Header line without a colon: ${raw}`);
    current.set(raw.slice(0, colon).trim(), raw.slice(colon + 1).trim());
  }
  return blocks;
}

/**
 * True when a URL path matches a `_headers` pattern: exact, or a prefix ending in `*`.
 * @param {string} pattern
 * @param {string} path
 */
export function matchesPattern(pattern, path) {
  return pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern;
}

/**
 * A Vite plugin that sends the headers from `public/_headers` with every `vite preview` response.
 * The file is read when the preview server starts.
 * @returns {import('vite').Plugin}
 */
export function previewHeaders() {
  return {
    name: 'leaflet-preview-headers',
    configurePreviewServer(server) {
      const blocks = parseHeaders(readFileSync(join(server.config.root, 'public', '_headers'), 'utf8'));
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname;
        for (const [pattern, headers] of blocks) {
          if (!matchesPattern(pattern, path)) continue;
          for (const [name, value] of headers) res.setHeader(name, value);
        }
        next();
      });
    },
  };
}
