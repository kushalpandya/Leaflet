// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const root = new URL('../../', import.meta.url);

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; " +
  "img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Parses a Cloudflare Pages / Netlify `_headers` file into path blocks of header lines. */
function parseHeaders(text: string): Map<string, Map<string, string>> {
  const blocks = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = new Map();
      blocks.set(raw.trim(), current);
      continue;
    }
    if (!current) throw new Error(`Header outside a path block: ${raw}`);
    const colon = raw.indexOf(':');
    current.set(raw.slice(0, colon).trim(), raw.slice(colon + 1).trim());
  }
  return blocks;
}

test('_headers sets the strict security headers for every path', () => {
  const blocks = parseHeaders(readFileSync(new URL('public/_headers', root), 'utf8'));
  const all = blocks.get('/*');
  expect(all).toBeDefined();
  expect(Object.fromEntries(all!)).toEqual({
    'Content-Security-Policy': CSP,
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
});

test('index.html carries the same policy as a meta tag, minus frame-ancestors', () => {
  const html = readFileSync(new URL('index.html', root), 'utf8');
  const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/);
  expect(match).not.toBeNull();
  expect(match![1]).toBe(CSP.replace("; frame-ancestors 'none'", ''));
});
