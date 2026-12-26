// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { DEFAULT_SOURCE_URL, sourceUrl } from '../../scripts/source-url.mjs';

test('defaults to the upstream repository', () => {
  expect(sourceUrl(undefined)).toBe('https://github.com/kushalpandya/Leaflet');
  expect(sourceUrl('')).toBe(DEFAULT_SOURCE_URL);
  expect(sourceUrl('   ')).toBe(DEFAULT_SOURCE_URL);
});

test('accepts http and https URLs, trimmed', () => {
  expect(sourceUrl(' https://git.example.com/me/leaflet ')).toBe('https://git.example.com/me/leaflet');
  expect(sourceUrl('http://code.example.org/leaflet/')).toBe('http://code.example.org/leaflet/');
});

test('rejects anything that is not an http or https URL', () => {
  for (const bad of ['github.com/me/leaflet', 'javascript:alert(1)', 'ftp://example.com/x', 'file:///tmp/x', 'https://']) {
    expect(() => sourceUrl(bad), bad).toThrow(/LEAFLET_SOURCE_URL/);
  }
});
