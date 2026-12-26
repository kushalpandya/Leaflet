// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { MAX_PIXELS, clampScale, renderPage } from '../../src/engine/render';
import { docOf, hasDarkPixelIn, pixel } from './helpers';

test('renders page 1 at scale 1 as RGBA', () => {
  const r = renderPage(docOf('plain.pdf'), 0, 1);
  expect([r.width, r.height]).toEqual([595, 842]);
  expect(r.data.length).toBe(595 * 842 * 4);
  expect(pixel(r, 2, 2)).toEqual([255, 255, 255, 255]);
  // Text baseline is at y=720 in PDF space, so 122 px from the top at scale 1.
  expect(hasDarkPixelIn(r, { x: 72, y: 100, w: 300, h: 40 })).toBe(true);
  expect(hasDarkPixelIn(r, { x: 72, y: 300, w: 300, h: 40 })).toBe(false);
});

test('renders rotated page with swapped dimensions', () => {
  const r = renderPage(docOf('rotated.pdf'), 0, 1);
  expect([r.width, r.height]).toEqual([842, 595]);
});

test('clampScale keeps output under the pixel limit', () => {
  expect(clampScale({ width: 595, height: 842 }, 2)).toBe(2);
  const s = clampScale({ width: 14400, height: 14400 }, 2);
  expect(Math.ceil(14400 * s) ** 2).toBeLessThanOrEqual(MAX_PIXELS);
});

test('clampScale keeps rounded-out sizes of non-square pages under the pixel limit', () => {
  for (const [w, h] of [[595, 842], [612, 792], [842, 1191]]) {
    for (const scale of [5.78689, 6, 10]) {
      const s = clampScale({ width: w, height: h }, scale);
      expect(s).toBeLessThanOrEqual(scale);
      expect(Math.ceil(w * s) * Math.ceil(h * s)).toBeLessThanOrEqual(MAX_PIXELS);
    }
  }
});

test('clampScale accounts for a page origin that is not at zero', () => {
  const s = clampScale({ x: 0.5, y: 0.5, width: 595, height: 842 }, 10);
  const w = Math.ceil(595.5 * s) - Math.floor(0.5 * s);
  const h = Math.ceil(842.5 * s) - Math.floor(0.5 * s);
  expect(w * h).toBeLessThanOrEqual(MAX_PIXELS);
});

test('renderPage keeps a normal page at high zoom under the pixel limit', () => {
  const r = renderPage(docOf('plain.pdf'), 0, 10);
  expect(r.width * r.height).toBeLessThanOrEqual(MAX_PIXELS);
  expect(r.data.length).toBe(r.width * r.height * 4);
  expect(r.scale).toBeLessThan(10);
});

test('renderPage applies clampScale', () => {
  const r = renderPage(docOf('huge-page.pdf'), 0, 3);
  expect(r.width * r.height).toBeLessThanOrEqual(MAX_PIXELS);
  expect(r.scale).toBeLessThan(3);
});

test('renderPage honours a lower pixel limit', () => {
  const r = renderPage(docOf('plain.pdf'), 0, 4, 1_000_000);
  expect(r.width * r.height).toBeLessThanOrEqual(1_000_000);
  expect(r.width * r.height).toBeGreaterThan(900_000);
  expect(r.scale).toBeLessThan(4);
});

test('renderPage never goes above MAX_PIXELS even when asked to', () => {
  const r = renderPage(docOf('huge-page.pdf'), 0, 3, MAX_PIXELS * 4);
  expect(r.width * r.height).toBeLessThanOrEqual(MAX_PIXELS);
});
