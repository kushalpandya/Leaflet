// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  drawableText,
  hasGlyphs,
  layoutText,
  normalizeText,
  stripInvisible,
  type TextStyle,
} from '../../src/text/layout';
import metrics from '../../src/text/metrics.json';

const s = (o: Partial<TextStyle> = {}): TextStyle => ({
  font: 'arimo',
  bold: false,
  italic: false,
  size: 10,
  align: 'left',
  underline: false,
  ...o,
});

/** Width in points of `text` in Arimo Regular at 10 pt, straight from the metrics. */
function widthOf(text: string, key = 'arimo-regular', size = 10): number {
  const font = (metrics as Record<string, { upm: number; runs: number[][] }>)[key];
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const run = font.runs.find((r) => cp >= r[0] && cp < r[0] + r.length - 1)!;
    units += run[1 + cp - run[0]];
  }
  return (units / font.upm) * size;
}

test('grows without wrapping when width is null', () => {
  const l = layoutText('Hello world', s(), null);
  expect(l.lines).toHaveLength(1);
  expect(l.width).toBeCloseTo(l.lines[0].width, 5);
  expect(l.lines[0].width).toBeCloseTo(widthOf('Hello world'), 5);
});

test('grows to the widest line', () => {
  const l = layoutText('a\nwide line', s(), null);
  expect(l.width).toBeCloseTo(widthOf('wide line'), 5);
});

test('wraps at spaces within the width', () => {
  const l = layoutText('aaa bbb ccc', s(), widthOf('aaa bbb') + 0.01);
  expect(l.lines.map((x) => x.text)).toEqual(['aaa bbb', 'ccc']);
  expect(l.width).toBeCloseTo(widthOf('aaa bbb') + 0.01, 5);
});

test('drops every space at a wrap but keeps leading spaces of a paragraph', () => {
  const l = layoutText('  aaa   bbb', s(), widthOf('  aaa') + 0.01);
  expect(l.lines.map((x) => x.text)).toEqual(['  aaa', 'bbb']);
});

test('breaks a word longer than the width', () => {
  const l = layoutText('x'.repeat(300), s(), 50);
  expect(l.lines.length).toBeGreaterThan(1);
  for (const line of l.lines) expect(line.width).toBeLessThanOrEqual(50 + 1e-6);
  expect(l.lines.map((x) => x.text).join('')).toBe('x'.repeat(300));
});

test('a long word starts on its own line before breaking', () => {
  const l = layoutText(`a ${'x'.repeat(40)}`, s(), 50);
  expect(l.lines[0].text).toBe('a');
});

test('keeps a character wider than the width on a line of its own', () => {
  const l = layoutText('WW', s({ size: 100 }), 10);
  expect(l.lines.map((x) => x.text)).toEqual(['W', 'W']);
});

test('keeps explicit new lines and empty lines', () => {
  expect(layoutText('a\n\nb', s(), null).lines.map((x) => x.text)).toEqual(['a', '', 'b']);
  expect(layoutText('a\r\nb', s(), null).lines.map((x) => x.text)).toEqual(['a', 'b']);
});

test('empty text is one empty line', () => {
  const l = layoutText('', s(), null);
  expect(l.lines).toEqual([{ text: '', start: 0, x: 0, width: 0, inkWidth: 0 }]);
  expect(l.width).toBe(0);
  expect(l.height).toBeCloseTo(12, 5);
});

test('aligns right and centre', () => {
  const width = 100;
  const right = layoutText('ab\nabcdef', s({ align: 'right' }), width);
  for (const line of right.lines) expect(line.x).toBeCloseTo(width - line.width, 5);
  const centre = layoutText('ab\nabcdef', s({ align: 'center' }), width);
  for (const line of centre.lines) expect(line.x).toBeCloseTo((width - line.width) / 2, 5);
  const grown = layoutText('ab\nabcdef', s({ align: 'right' }), null);
  expect(grown.lines[1].x).toBeCloseTo(0, 5);
  expect(grown.lines[0].x).toBeCloseTo(grown.width - grown.lines[0].width, 5);
  for (const line of layoutText('ab\nabcdef', s(), width).lines) expect(line.x).toBe(0);
});

test('line height is 1.2 times the size', () => {
  const l = layoutText('a\nb', s({ size: 20 }), null);
  expect(l.lineHeight).toBeCloseTo(24, 5);
  expect(l.height).toBeCloseTo(48, 5);
});

test('ascent puts the baseline where CSS does: half leading plus the font ascender', () => {
  // Arimo: hhea ascender 1854, descender -434, 2048 units per em.
  const size = 20;
  const asc = (1854 / 2048) * size;
  const desc = (434 / 2048) * size;
  const l = layoutText('a', s({ size }), null);
  expect(l.ascent).toBeCloseTo((1.2 * size - asc - desc) / 2 + asc, 5);
});

test('uses the bold and italic metrics', () => {
  const bold = layoutText('Hello', s({ bold: true, italic: true }), null);
  expect(bold.lines[0].width).toBeCloseTo(widthOf('Hello', 'arimo-bold-italic'), 5);
});

test('a font without italic uses its upright metrics', () => {
  const l = layoutText('Hello', s({ font: 'caveat', italic: true }), null);
  expect(l.font).toBe('caveat');
  expect(l.lines[0].width).toBeCloseTo(widthOf('Hello', 'caveat-regular'), 5);
});

test('falls back to a font with the characters, same kind first', () => {
  expect(layoutText('Ελληνικά', s({ font: 'lora' }), null).font).toBe('tinos');
  expect(layoutText('Ελληνικά', s({ font: 'lora' }), null).missing).toEqual([]);
  expect(layoutText('Ελληνικά', s({ font: 'caveat' }), null).font).toBe('arimo');
  expect(layoutText('日本', s(), null).missing).toEqual(['日', '本']);
  expect(layoutText('日本', s(), null).font).toBe('arimo');
});

test('characters no font has do not stop the fallback for the rest', () => {
  const l = layoutText('Ελλάδα 日 日', s({ font: 'lora' }), null);
  expect(l.font).toBe('tinos');
  expect(l.missing).toEqual(['日']);
  expect(l.lines[0].width).toBeGreaterThan(0);
});

test('keeps the font when it has every character', () => {
  expect(layoutText('Привет', s({ font: 'lora' }), null).font).toBe('lora');
});

test('hasGlyphs checks every character except new lines', () => {
  expect(hasGlyphs('lora', { bold: false, italic: false }, 'Привет\nworld')).toBe(true);
  expect(hasGlyphs('lora', { bold: false, italic: false }, 'Ελλάδα')).toBe(false);
  expect(hasGlyphs('inter', { bold: true, italic: true }, 'Ελλάδα €')).toBe(true);
  expect(hasGlyphs('arimo', { bold: false, italic: false }, '😀')).toBe(false);
});

test('lays out 5,000 characters without stalling', () => {
  const text = 'word '.repeat(1000);
  const start = performance.now();
  const l = layoutText(text, s(), 200);
  expect(l.lines.length).toBeGreaterThan(10);
  // Generous, so a slow CI machine doesn't fail it; a quadratic layout would take far longer.
  expect(performance.now() - start).toBeLessThan(1000);
});

test('leading spaces that do not fit with the word go on their own line', () => {
  const width = widthOf('word') + 0.01;
  const l = layoutText('    word', s(), width);
  expect(l.lines.map((x) => x.text)).toEqual(['    ', 'word']);
  expect(l.lines.map((x) => x.start)).toEqual([0, 4]);
});

test('each line records where it starts in the original text', () => {
  const text = 'aaa bbb\r\nccc\n\nddd';
  const l = layoutText(text, s(), widthOf('aaa') + 0.01);
  expect(l.lines.map((x) => [x.text, x.start])).toEqual([
    ['aaa', 0],
    ['bbb', 4],
    ['ccc', 9],
    ['', 13],
    ['ddd', 14],
  ]);
  for (const line of l.lines) expect(text.slice(line.start, line.start + line.text.length)).toBe(line.text);
  const broken = layoutText('x'.repeat(30), s(), 20);
  let at = 0;
  for (const line of broken.lines) {
    expect(line.start).toBe(at);
    at += line.text.length;
  }
});

test('breaks a long word between graphemes, never inside one', () => {
  const emoji = '😀'.repeat(40);
  const l = layoutText(emoji, s(), 30);
  expect(l.lines.length).toBeGreaterThan(1);
  expect(l.lines.map((x) => x.text).join('')).toBe(emoji);
  for (const line of l.lines) expect(line.text).toMatch(/^(😀)+$/u);

  const accented = 'e\u0301'.repeat(80);
  const a = layoutText(accented, s(), 30);
  expect(a.lines.length).toBeGreaterThan(1);
  expect(a.missing).toEqual([]);
  for (const line of a.lines) {
    expect(line.text.startsWith('\u0301')).toBe(false);
    expect(line.width).toBeLessThanOrEqual(30 + 1e-6);
  }
});

test('a tab is four spaces wide and a place to wrap', () => {
  expect(layoutText('a\tb', s(), null).width).toBeCloseTo(widthOf('a    b'), 5);
  expect(layoutText('a\tb', s(), null).missing).toEqual([]);
  expect(layoutText('aaa\tbbb', s(), widthOf('aaa') + 0.01).lines.map((x) => x.text)).toEqual(['aaa', 'bbb']);
  expect(drawableText('a\tb')).toBe('a    b');
});

test('invisible format characters have no width and are never missing', () => {
  const invisible = ['\u00ad', '\u200b', '\u200c', '\u200d', '\u200e', '\u200f', '\u2060', '\u2066', '\u206f', '\ufeff'];
  for (const ch of invisible) {
    const l = layoutText(`ab${ch}c`, s({ font: 'lora' }), null);
    expect(l.missing, ch).toEqual([]);
    expect(l.font, ch).toBe('lora');
    expect(l.width).toBeCloseTo(widthOf('abc', 'lora-regular'), 5);
    expect(l.lines[0].text).toBe(`ab${ch}c`);
  }
  expect(stripInvisible(`a${invisible.join('')}b`)).toBe('ab');
});

test('text is compared and measured in NFC', () => {
  expect(normalizeText('e\u0301')).toBe('é');
  const l = layoutText('e\u0301', s(), null);
  expect(l.missing).toEqual([]);
  expect(l.width).toBeCloseTo(widthOf('é'), 5);
  expect(drawableText('e\u0301\u200b')).toBe('é');
});

test('every line measures what drawableText gives', () => {
  const l = layoutText('Ca\u0300fe\u0301\tou\u200bvert, déjà vu', s(), 60);
  for (const line of l.lines) {
    expect(line.width).toBeCloseTo(widthOf(drawableText(line.text)), 5);
  }
});

/** The `post` table's underline position and thickness and the head's units per em, read straight from a font file. */
function postOf(file: string): { underlinePosition: number; underlineThickness: number; upm: number } {
  const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL(`../../public/fonts/${file}`, import.meta.url))));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables: Record<string, number> = {};
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    tables[String.fromCharCode(...bytes.subarray(at, at + 4))] = view.getUint32(at + 8);
  }
  return {
    underlinePosition: view.getInt16(tables.post + 8),
    underlineThickness: view.getInt16(tables.post + 10),
    upm: view.getUint16(tables.head + 18),
  };
}

test('underline rectangle comes from the font post table', () => {
  const post = postOf('arimo/regular.ttf');
  const l = layoutText('Hi', s({ size: 20, underline: true }), null);
  const scale = 20 / post.upm;
  expect(l.underline).not.toBeNull();
  expect(l.underline!.offset).toBeCloseTo((-post.underlinePosition - post.underlineThickness / 2) * scale, 6);
  expect(l.underline!.thickness).toBeCloseTo(post.underlineThickness * scale, 6);
  expect(l.underline!.thickness).toBeGreaterThan(0);
  // Bold has its own post values.
  const bold = postOf('arimo/bold.ttf');
  const b = layoutText('Hi', s({ size: 20, underline: true, bold: true }), null);
  expect(b.underline!.thickness).toBeCloseTo(bold.underlineThickness * (20 / bold.upm), 6);
  expect(layoutText('Hi', s({ size: 20 }), null).underline).toBeNull();
});

test('thin underlines are at least 0.04 em, centred on the font position', () => {
  for (const [font, file] of [
    ['open-sans', 'open-sans/regular.ttf'],
    ['playfair-display', 'playfair-display/regular.ttf'],
  ] as const) {
    const post = postOf(file);
    const l = layoutText('Hi', s({ font, size: 12, underline: true }), null);
    expect(l.underline!.thickness, font).toBeCloseTo(0.04 * 12, 6);
    // The stroke's centre stays where post puts it.
    expect(l.underline!.offset + l.underline!.thickness / 2, font).toBeCloseTo((-post.underlinePosition / post.upm) * 12, 6);
  }
  // Arimo's own stroke (150/2048 em) is thicker than the minimum: unchanged.
  const arimo = postOf('arimo/regular.ttf');
  const a = layoutText('Hi', s({ size: 12, underline: true }), null);
  expect(a.underline!.thickness).toBeCloseTo((arimo.underlineThickness / arimo.upm) * 12, 6);
});

test('aligned lines with trailing spaces: the underline runs from line.x to the ink', () => {
  for (const align of ['center', 'right'] as const) {
    const l = layoutText('ab  \nwider line', s({ align, underline: true }), null);
    const [first] = l.lines;
    expect(first.inkWidth, align).toBeCloseTo(widthOf('ab'), 5);
    expect(first.width, align).toBeCloseTo(widthOf('ab  '), 5);
    // Placed by its full advance (trailing spaces included), so the ink starts at line.x.
    const shift = l.width - first.width;
    expect(first.x, align).toBeCloseTo(align === 'center' ? shift / 2 : shift, 5);
    expect(first.x + first.inkWidth, align).toBeLessThan(first.x + first.width - 1);
  }
});

test('the underline follows the fallback font', () => {
  const post = postOf('tinos/regular.ttf');
  const l = layoutText('Ελληνικά', s({ font: 'lora', underline: true }), null);
  expect(l.font).toBe('tinos');
  expect(l.underline!.thickness).toBeCloseTo(post.underlineThickness * (10 / post.upm), 6);
});

test('inkWidth leaves out trailing white space', () => {
  const l = layoutText('ab  ', s(), null);
  expect(l.lines[0].inkWidth).toBeCloseTo(widthOf('ab'), 5);
  expect(l.lines[0].width).toBeCloseTo(widthOf('ab  '), 5);
  expect(layoutText('', s(), null).lines[0].inkWidth).toBe(0);
  // Leading white space is drawn (as indentation): it counts.
  expect(layoutText('  ab', s(), null).lines[0].inkWidth).toBeCloseTo(widthOf('  ab'), 5);
  expect(layoutText('\t', s(), null).lines[0].inkWidth).toBe(0);
});
