// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import copy from '../../src/app/copy';
import { absoluteMeta } from '../../scripts/site-url.mjs';

const root = new URL('../../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');

/** The content of the meta tag whose name or property is `key`. */
function meta(source: string, key: string): string | undefined {
  const tags = source.match(/<meta\s[^>]*>/g) ?? [];
  for (const tag of tags) {
    const id = tag.match(/\s(?:name|property)="([^"]*)"/)?.[1];
    if (id === key) return tag.match(/\scontent="([^"]*)"/)?.[1];
  }
  return undefined;
}

test('title and descriptions match the copy', () => {
  expect(html.match(/<title>([^<]*)<\/title>/)?.[1]).toBe(copy.metaTitle);
  expect(meta(html, 'description')).toBe(copy.metaDescription);
  expect(meta(html, 'og:title')).toBe(copy.metaTitle);
  expect(meta(html, 'og:description')).toBe(copy.metaDescription);
  expect(meta(html, 'twitter:title')).toBe(copy.metaTitle);
  expect(meta(html, 'twitter:description')).toBe(copy.metaDescription);
});

test('link preview tags describe a large image', () => {
  expect(meta(html, 'og:type')).toBe('website');
  expect(meta(html, 'og:image')).toMatch(/og\.png$/);
  expect(meta(html, 'twitter:image')).toMatch(/og\.png$/);
  expect(meta(html, 'og:image:width')).toBe('1200');
  expect(meta(html, 'og:image:height')).toBe('630');
  expect(meta(html, 'og:image:alt')).toBeTruthy();
  expect(meta(html, 'twitter:image:alt')).toBe(meta(html, 'og:image:alt'));
  expect(meta(html, 'twitter:card')).toBe('summary_large_image');
});

test('public/og.png is a 1200x630 PNG under 200 KB', () => {
  const png = readFileSync(new URL('public/og.png', root));
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  expect(png.subarray(12, 16).toString('latin1')).toBe('IHDR');
  expect(png.readUInt32BE(16)).toBe(1200);
  expect(png.readUInt32BE(20)).toBe(630);
  expect(png.length).toBeLessThan(200 * 1024);
});

test('absoluteMeta leaves the tags relative without a site URL', () => {
  expect(absoluteMeta(html, undefined)).toBe(html);
  expect(absoluteMeta(html, '')).toBe(html);
});

test.each([
  ['https://leaflet.example', 'https://leaflet.example/'],
  ['https://leaflet.example/', 'https://leaflet.example/'],
  ['https://example.org/tools/leaflet', 'https://example.org/tools/leaflet/'],
  ['https://example.org/tools/leaflet/', 'https://example.org/tools/leaflet/'],
  ['https://example.org/tools/leaflet?ref=x#top', 'https://example.org/tools/leaflet/'],
])('absoluteMeta with %s makes image URLs absolute and adds og:url', (site, base) => {
  const out = absoluteMeta(html, site);
  expect(meta(out, 'og:image')).toBe(`${base}og.png`);
  expect(meta(out, 'twitter:image')).toBe(`${base}og.png`);
  expect(meta(out, 'og:url')).toBe(base);
});
