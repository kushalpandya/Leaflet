// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { matchesPattern, parseHeaders } from '../../scripts/preview-headers.mjs';

const root = new URL('../../', import.meta.url);

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; " +
  "img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; " +
  "frame-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

test('_headers sets the strict security headers for every path', () => {
  const blocks = parseHeaders(readFileSync(new URL('public/_headers', root), 'utf8'));
  const all = blocks.get('/*');
  expect(all).toBeDefined();
  expect(Object.fromEntries(all!)).toEqual({
    'Content-Security-Policy': CSP,
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
});

test('index.html carries the same policy as a meta tag, minus frame-ancestors', () => {
  const html = readFileSync(new URL('index.html', root), 'utf8');
  const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/);
  expect(match).not.toBeNull();
  expect(match![1]).toBe(CSP.replace("; frame-ancestors 'self'", ''));
});

test('_headers patterns match exactly or by prefix', () => {
  expect(matchesPattern('/*', '/')).toBe(true);
  expect(matchesPattern('/*', '/assets/worker.js')).toBe(true);
  expect(matchesPattern('/sw.js', '/sw.js')).toBe(true);
  expect(matchesPattern('/sw.js', '/sw.json')).toBe(false);
});
