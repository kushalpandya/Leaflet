// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { FONT_MENU, fontFileUrl, fontKey, type FontStyle } from '../../src/text/fonts';
import { advance } from '../../src/text/layout';
import { fontMetrics, readFont } from '../../scripts/font-metrics.mjs';
import metrics from '../../src/text/metrics.json';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));

const STYLES: FontStyle[] = [
  { bold: false, italic: false },
  { bold: true, italic: false },
  { bold: false, italic: true },
  { bold: true, italic: true },
];

/** The styles a family claims to have. */
const stylesOf = (hasItalic: boolean) => STYLES.filter((st) => hasItalic || !st.italic);

test('the menu is in the agreed order', () => {
  expect(FONT_MENU.map((f) => f.name)).toEqual([
    'Arimo',
    'Tinos',
    'Cousine',
    'Inter',
    'Roboto',
    'Open Sans',
    'Lora',
    'Merriweather',
    'Playfair Display',
    'Roboto Mono',
    'Caveat',
  ]);
  expect(FONT_MENU.filter((f) => !f.hasItalic).map((f) => f.id)).toEqual(['caveat']);
});

test('every family has a file for each style it claims, with metrics', () => {
  for (const f of FONT_MENU) {
    for (const st of stylesOf(f.hasItalic)) {
      const url = fontFileUrl(f.id, st);
      expect(url).toMatch(/^fonts\/[a-z-]+\/[a-z-]+\.ttf$/);
      expect(existsSync(PUBLIC + url), url).toBe(true);
      expect(metrics).toHaveProperty(fontKey(f.id, st));
    }
  }
});

test('the committed metrics match the font files', () => {
  for (const f of FONT_MENU) {
    for (const st of stylesOf(f.hasItalic)) {
      const bytes = new Uint8Array(readFileSync(PUBLIC + fontFileUrl(f.id, st)));
      expect((metrics as Record<string, unknown>)[fontKey(f.id, st)]).toEqual(fontMetrics(bytes));
    }
  }
});

test('a family without italic uses its upright files', () => {
  expect(fontFileUrl('caveat', { bold: true, italic: true })).toBe('fonts/caveat/bold.ttf');
  expect(fontKey('caveat', { bold: false, italic: true })).toBe('caveat-regular');
});

test('keys name the family and style', () => {
  expect(fontKey('inter', { bold: true, italic: true })).toBe('inter-bold-italic');
  expect(fontKey('arimo', { bold: false, italic: false })).toBe('arimo-regular');
  expect(fontFileUrl('open-sans', { bold: false, italic: true })).toBe('fonts/open-sans/italic.ttf');
});

test('every family has a licence file', () => {
  for (const f of FONT_MENU) {
    const path = `${PUBLIC}fonts/LICENSES/${f.id}.txt`;
    expect(existsSync(path), path).toBe(true);
    expect(readFileSync(path, 'utf8')).toMatch(/SIL Open Font License|Apache License/i);
  }
});

test('Arimo has Helvetica widths', () => {
  const regular = { bold: false, italic: false };
  expect(advance('arimo', regular, 'A')).toBeCloseTo(667, 0);
  expect(advance('arimo', regular, 'a')).toBeCloseTo(556, 0);
  expect(advance('arimo', regular, '0')).toBeCloseTo(556, 0);
  expect(advance('arimo', regular, ' ')).toBeCloseTo(278, 0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('ensureFont loads each file once and resolves its family name', async () => {
  const made: { family: string; source: string }[] = [];
  const added: unknown[] = [];
  class FakeFontFace {
    constructor(
      public family: string,
      public source: string,
    ) {
      made.push({ family, source });
    }
    load() {
      return Promise.resolve(this);
    }
  }
  vi.stubGlobal('FontFace', FakeFontFace);
  vi.stubGlobal('document', { baseURI: 'https://leaflet.test/app/', fonts: { add: (f: unknown) => added.push(f) } });
  const { ensureFont } = await import('../../src/text/fontface');
  const style = { bold: true, italic: false };
  const [a, b] = await Promise.all([ensureFont('inter', style), ensureFont('inter', style)]);
  expect(a).toBe('leaflet-inter-bold');
  expect(b).toBe(a);
  expect(made.map(({ family, source }) => ({ family, source }))).toEqual([
    { family: 'leaflet-inter-bold', source: 'url("https://leaflet.test/app/fonts/inter/bold.ttf")' },
  ]);
  expect(added).toHaveLength(1);
});

test('ensureFont gives every platform the layout vertical metrics', async () => {
  let descriptors: FontFaceDescriptors | undefined;
  class FakeFontFace {
    constructor(_family: string, _source: string, d?: FontFaceDescriptors) {
      descriptors = d;
    }
    load() {
      return Promise.resolve(this);
    }
  }
  vi.stubGlobal('FontFace', FakeFontFace);
  vi.stubGlobal('document', { baseURI: 'https://leaflet.test/', fonts: { add: () => {} } });
  const { ensureFont } = await import('../../src/text/fontface');
  // Roboto: hhea 1900 and -500 at 2048 units per em, where Windows would otherwise use 2146 and 555.
  await ensureFont('roboto', { bold: false, italic: false });
  expect(descriptors).toEqual({
    ascentOverride: `${(1900 / 2048) * 100}%`,
    descentOverride: `${(500 / 2048) * 100}%`,
    lineGapOverride: '0%',
  });
});

/** A minimal font with only a format 12 cmap: A and B, and U+1F600 and U+1F601, map to glyphs 1 and 2. */
function syntheticFont(): Uint8Array {
  const tables: [string, number[]][] = [];
  const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
  const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 0xffff)];
  const head = new Array(54).fill(0);
  head.splice(18, 2, ...u16(1000));
  tables.push(['head', head]);
  const hhea = new Array(36).fill(0);
  hhea.splice(4, 2, ...u16(800));
  hhea.splice(6, 2, ...u16(0x10000 - 200));
  hhea.splice(34, 2, ...u16(3));
  tables.push(['hhea', hhea]);
  tables.push(['hmtx', [...u16(500), 0, 0, ...u16(600), 0, 0, ...u16(700), 0, 0]]);
  const os2 = new Array(78).fill(0);
  tables.push(['OS/2', os2]);
  // post version 3: underline 100 units below the baseline, 50 thick.
  const post = new Array(32).fill(0);
  post.splice(0, 4, ...u32(0x30000));
  post.splice(8, 2, ...u16(0x10000 - 100));
  post.splice(10, 2, ...u16(50));
  tables.push(['post', post]);
  const groups = [...u32(0x41), ...u32(0x42), ...u32(1), ...u32(0x1f600), ...u32(0x1f601), ...u32(1)];
  const f12 = [...u16(12), 0, 0, ...u32(16 + groups.length), ...u32(0), ...u32(2), ...groups];
  tables.push(['cmap', [...u16(0), ...u16(1), ...u16(3), ...u16(10), ...u32(12), ...f12]]);

  const header = 12 + tables.length * 16;
  const out: number[] = [...u32(0x10000), ...u16(tables.length), 0, 0, 0, 0, 0, 0];
  let offset = header;
  const bodies: number[] = [];
  for (const [tag, body] of tables) {
    out.push(...[...tag].map((c) => c.charCodeAt(0)), 0, 0, 0, 0, ...u32(offset), ...u32(body.length));
    bodies.push(...body);
    offset += body.length;
  }
  return new Uint8Array([...out, ...bodies]);
}

test('the metrics script reads format 12 cmaps', () => {
  const m = fontMetrics(syntheticFont());
  expect(m.upm).toBe(1000);
  expect(m.ascender).toBe(800);
  expect(m.descender).toBe(-200);
  expect(m.notdef).toBe(500);
  expect(m.underlinePosition).toBe(-100);
  expect(m.underlineThickness).toBe(50);
  // The emoji are outside the laid out ranges, so only A and B are listed.
  expect(m.runs).toEqual([[0x41, 600, 700]]);
});

test('readFont maps format 12 groups to glyphs', () => {
  const f = readFont(syntheticFont());
  expect(f.cmap.get(0x1f600)).toBe(1);
  expect(f.cmap.get(0x1f601)).toBe(2);
  expect(f.advance(2)).toBe(700);
});

test('ensureFont tries again after a failed load', async () => {
  let fail = true;
  class FakeFontFace {
    constructor(public family: string) {}
    load() {
      if (fail) return Promise.reject(new Error('offline'));
      return Promise.resolve(this);
    }
  }
  vi.stubGlobal('FontFace', FakeFontFace);
  vi.stubGlobal('document', { baseURI: 'https://leaflet.test/', fonts: { add: () => {} } });
  const { ensureFont } = await import('../../src/text/fontface');
  await expect(ensureFont('lora', { bold: false, italic: false })).rejects.toThrow('offline');
  fail = false;
  await expect(ensureFont('lora', { bold: false, italic: false })).resolves.toBe('leaflet-lora-regular');
});

test('the metrics include the underline position and thickness from post', () => {
  const m = (metrics as Record<string, { underlinePosition: number; underlineThickness: number }>)['arimo-regular'];
  const bytes = new Uint8Array(readFileSync(PUBLIC + 'fonts/arimo/regular.ttf'));
  const f = readFont(bytes);
  expect(f.underlinePosition).toBeLessThan(0);
  expect(f.underlineThickness).toBeGreaterThan(0);
  expect(m.underlinePosition).toBe(f.underlinePosition);
  expect(m.underlineThickness).toBe(f.underlineThickness);
});
