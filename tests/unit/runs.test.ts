// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, describe, expect, it } from 'vitest';
import { Font, PDFDocument } from 'mupdf';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openPdf } from '../../src/engine/document';
import {
  TextFonts,
  deviceHex,
  fontFor,
  glyphOutlines,
  groupGlyphs,
  inferAnchors,
  capFonts,
  mapEntries,
  modeColor,
  pageRuns,
  prepareRuns,
  readProgram,
  newType3Cache,
  readType3Part,
  runText,
  separatorOf,
  spacingOf,
  standInFor,
  type3PartFor,
  type AnchorItem,
  type Type3Cache,
  type RunGlyph,
} from '../../src/engine/runs';
import type { PageRuns, TextRun } from '../../src/engine/types';
import { CHARPROC_MAX } from '../../src/engine/type3';
import { direct, numberOf } from '../../src/engine/pdfobj';
import { docOf } from './helpers';

/** A glyph 12 pt wide advance 0.5 em at `x`, in font `f`, with defaults for everything else. */
function g(x: number, over: Partial<RunGlyph> = {}): RunGlyph {
  return { font: 'f', x, baseline: 100, size: 12, advance: 0.5, gid: 1, text: 'a', color: '#000000', upright: true, ...over };
}

/** `n` glyphs of 6 pt (0.5 em at 12 pt) laid end to end from x 0. */
function line(n: number, over: Partial<RunGlyph> = {}): RunGlyph[] {
  return Array.from({ length: n }, (_, i) => g(i * 6, over));
}

describe('groupGlyphs', () => {
  it('makes one run of glyphs that share font, size, colour and baseline', () => {
    const runs = groupGlyphs(line(5));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toHaveLength(5);
  });

  it('splits at another font, size, colour or baseline', () => {
    expect(groupGlyphs([...line(2), g(12, { font: 'other' })])).toHaveLength(2);
    expect(groupGlyphs([...line(2), g(12, { size: 13 })])).toHaveLength(2);
    expect(groupGlyphs([...line(2), g(12, { color: '#FF0000' })])).toHaveLength(2);
    expect(groupGlyphs([...line(2), g(12, { baseline: 103 })])).toHaveLength(2);
    // Floating point noise in the baseline is the same baseline.
    expect(groupGlyphs([...line(2), g(12, { baseline: 100.001 })])).toHaveLength(1);
  });

  it('splits at a gap wider than 1 em, not at one that is exactly 1 em', () => {
    // The first glyph ends at x 6; 1 em is 12 pt.
    expect(groupGlyphs([g(0), g(18)])).toHaveLength(1);
    expect(groupGlyphs([g(0), g(18.01)])).toHaveLength(2);
  });

  it('splits at a backwards step of more than 0.25 em', () => {
    // 0.25 em is 3 pt; the first glyph ends at x 6.
    expect(groupGlyphs([g(0), g(3)])).toHaveLength(1);
    expect(groupGlyphs([g(0), g(2.9)])).toHaveLength(2);
  });

  it('keeps a tight kerning pair such as To in one run', () => {
    // Chrome's PDF of Apple's system font pulls o under T by 0.11 em.
    const T = g(88.27, { size: 9.66, advance: 0.6335, text: 'T' });
    const o = g(93.34, { size: 9.66, advance: 0.5911, text: 'o' });
    expect(groupGlyphs([T, o])).toHaveLength(1);
  });

  it('cuts leading and trailing space glyphs from a run', () => {
    const [run] = groupGlyphs([g(0, { text: ' ' }), g(6, { text: 'a' }), g(12, { text: ' ' }), g(18, { text: 'b' }), g(24, { text: ' ' })]);
    expect(run.map((x) => x.text)).toEqual(['a', ' ', 'b']);
    expect(run[0].x).toBe(6);
  });

  it('drops runs of only white space and keeps a run with white space inside', () => {
    expect(groupGlyphs([g(0, { text: ' ' }), g(6, { text: ' ' })])).toHaveLength(0);
    expect(groupGlyphs([g(0), g(6, { text: ' ' }), g(12, { text: 'b' })])).toHaveLength(1);
  });

  it('breaks at, and leaves out, glyphs that are not upright', () => {
    const runs = groupGlyphs([g(0), g(6, { upright: false }), g(12)]);
    expect(runs.map((r) => r.length)).toEqual([1, 1]);
  });

  it('splits a run of more than 2,000 glyphs', () => {
    const runs = groupGlyphs(line(2500));
    expect(runs.map((r) => r.length)).toEqual([2000, 500]);
  });

  it('gives at most the run limit', () => {
    const lots = Array.from({ length: 30 }, (_, i) => g(0, { baseline: 10 * i }));
    expect(groupGlyphs(lots, 10)).toHaveLength(10);
  });
});

describe('runText', () => {
  it('joins the glyphs characters, a ligature giving all of its', () => {
    const { text, xs } = runText([g(0, { text: 'o' }), g(6, { text: 'ffi' }), g(12, { text: 'c' }), g(18, { text: 'e' })]);
    expect(text).toBe('office');
    expect(xs).toEqual([0, 6, 6, 6, 12, 18]);
  });

  it('inserts a space where a gap of 0.15 em has no space glyph', () => {
    // 0.15 em is 1.8 pt: the first glyph ends at x 6.
    expect(runText([g(0, { text: 'a' }), g(7.7, { text: 'b' })]).text).toBe('ab');
    expect(runText([g(0, { text: 'a' }), g(7.8, { text: 'b' })]).text).toBe('a b');
  });

  it('does not add a space next to one that is there', () => {
    expect(runText([g(0, { text: 'a' }), g(10, { text: ' ' }), g(16, { text: 'b' })]).text).toBe('a b');
  });
});

describe('spacingOf', () => {
  it('takes the space from the run`s space glyphs, then its gaps, then the font, then 250', () => {
    const withSpace = [g(0), g(6, { text: ' ', advance: 0.3 }), g(10), g(16, { text: ' ', advance: 0.4 }), g(20), g(26, { text: ' ', advance: 0.3 }), g(30)];
    expect(spacingOf(withSpace, 555).space).toBe(300);
    // Gaps of 3 pt (0.25 em) and 4.2 pt (0.35 em) with no space glyph: the median is their mean.
    expect(spacingOf([g(0), g(9), g(19.2)], null).space).toBeCloseTo(300, 0);
    expect(spacingOf([g(0), g(6)], 555).space).toBe(555);
    expect(spacingOf([g(0), g(6)], null).space).toBe(250);
  });

  it('measures tracking as the median of actual over nominal advance, clamped, 0 for fewer than two pairs', () => {
    // Nominal 6 pt; the glyphs sit 6.6 pt apart: 50/1000 em of tracking.
    expect(spacingOf([g(0), g(6.6), g(13.2), g(19.8)], null).tracking).toBe(50);
    expect(spacingOf([g(0), g(6.6)], null).tracking).toBe(0);
    // Up to 0.1 em of difference still counts (1.2 pt here), more is a gap or a kerning jump.
    expect(spacingOf([g(0), g(7.2), g(14.4)], null).tracking).toBe(100);
    expect(spacingOf([g(0), g(4.8), g(9.6)], null).tracking).toBe(-100);
    expect(spacingOf([g(0), g(7.3), g(14.6)], null).tracking).toBe(0);
  });

  it('reads less than one unit of difference as none (PDF widths are whole units)', () => {
    // Nominal 6 pt; the glyphs sit 5.99 pt apart: -0.83 units.
    expect(spacingOf([g(0), g(5.99), g(11.98), g(17.97)], null).tracking).toBe(0);
    expect(spacingOf([g(0), g(5.96), g(11.92), g(17.88)], null).tracking).toBe(-3);
  });

  it('leaves word gaps and kerning jumps out of the tracking', () => {
    // `I am` set as (I) -280 (am): the gap pair is 280/1000 em off, the touching pair is exact (it was a tracking of 140).
    expect(spacingOf([g(0), g(9.36), g(15.36)], null).tracking).toBe(0);
    // Two glyphs a word apart and one touching pair: only one pair is left, so none.
    expect(spacingOf([g(0), g(9), g(15)], null).tracking).toBe(0);
    expect(spacingOf([g(0), g(9), g(15), g(21)], null).tracking).toBe(0);
  });

  it('leaves pairs that touch a space glyph out of the tracking', () => {
    const spaced = [g(0), g(6, { text: ' ' }), g(12), g(18)];
    // Only the pair (12, 18) is between two glyphs that aren't spaces and touch.
    expect(spacingOf(spaced, null).tracking).toBe(0);
  });
});

describe('separatorOf', () => {
  it('finds the last separator of a trailing number', () => {
    expect(separatorOf('1,250.00', [0, 1, 2, 3, 4, 5, 6, 7])).toEqual({ point: '.', x: 5 });
    expect(separatorOf('Total 3,5', [0, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ point: ',', x: 7 });
    expect(separatorOf('12.75  ', [0, 1, 2, 3, 4, 5, 6])).toEqual({ point: '.', x: 2 });
  });

  it('needs one to four digits after it', () => {
    // A thousands separator reads as one (the neighbours decide whether it is).
    expect(separatorOf('1,250', [0, 1, 2, 3, 4])).toEqual({ point: ',', x: 1 });
    expect(separatorOf('7.', [0, 1])).toBeNull();
    expect(separatorOf('1.23456', [0, 1, 2, 3, 4, 5, 6])).toBeNull();
    expect(separatorOf('abc', [0, 1, 2])).toBeNull();
  });
});

function item(over: Partial<AnchorItem> = {}): AnchorItem {
  return { text: 'word', x: 100, width: 40, baseline: 100, size: 12, point: null, pointX: null, ...over };
}

describe('inferAnchors', () => {
  const page = 600;

  it('is left with no neighbour away from the centre, and for matching left edges', () => {
    expect(inferAnchors([item()], page)[0].anchor).toBe('left');
    const column = [item({ baseline: 100 }), item({ baseline: 114, width: 70 })];
    expect(inferAnchors(column, page).map((a) => a.anchor)).toEqual(['left', 'left']);
  });

  it('is right when a neighbour has the same right edge and none the same left', () => {
    const column = [item({ x: 100, width: 40, baseline: 100 }), item({ x: 70, width: 70, baseline: 114 })];
    expect(inferAnchors(column, page).map((a) => a.anchor)).toEqual(['right', 'right']);
  });

  it('is centre when a neighbour has the same centre and no edge matches, or with none and on the page centre', () => {
    const stacked = [item({ x: 100, width: 40, baseline: 100 }), item({ x: 80, width: 80, baseline: 114 })];
    expect(inferAnchors(stacked, page).map((a) => a.anchor)).toEqual(['center', 'center']);
    expect(inferAnchors([item({ x: 280.5, width: 40 })], page)[0].anchor).toBe('center');
    expect(inferAnchors([item({ x: 282, width: 40 })], page)[0].anchor).toBe('left');
  });

  it('is decimal when separators line up and the edges do not', () => {
    const pair = [
      item({ text: '3.5', x: 95, width: 15, baseline: 100, point: '.', pointX: 100 }),
      item({ text: '14.25', x: 88, width: 27, baseline: 114, point: '.', pointX: 100 }),
    ];
    const result = inferAnchors(pair, page);
    expect(result.map((a) => a.anchor)).toEqual(['decimal', 'decimal']);
    expect(result.map((a) => a.point)).toEqual(['.', '.']);
  });

  it('keeps right when the separators line up only because the right edges do', () => {
    const amounts = [
      item({ text: '980.50', x: 100, width: 40, baseline: 100, point: '.', pointX: 128 }),
      item({ text: '12.75', x: 108, width: 32, baseline: 114, point: '.', pointX: 128 }),
    ];
    const result = inferAnchors(amounts, page);
    expect(result.map((a) => a.anchor)).toEqual(['right', 'right']);
    expect(result.map((a) => a.point)).toEqual([null, null]);
  });

  it('keeps left when the separators line up only because the left edges do', () => {
    const equal = [
      item({ text: '3.5', x: 100, width: 20, baseline: 100, point: '.', pointX: 107 }),
      item({ text: '3.25', x: 100, width: 26, baseline: 114, point: '.', pointX: 107 }),
    ];
    expect(inferAnchors(equal, page).map((a) => a.anchor)).toEqual(['left', 'left']);
  });

  it('ignores runs that are too far, a different size, beside it or past its extent', () => {
    // A right edge match, but 40 pt away (more than 3 em of 12 pt), at a size 50% larger, on the same line, or off to the side.
    const base = item({ x: 100, width: 40, baseline: 100 });
    for (const other of [
      item({ x: 70, width: 70, baseline: 140 }),
      item({ x: 70, width: 70, baseline: 114, size: 18 }),
      item({ x: 70, width: 70, baseline: 100.5 }),
      item({ x: 300, width: 70, baseline: 114 }),
    ]) {
      expect(inferAnchors([base, other], page)[0].anchor).toBe('left');
    }
  });

  it('uses only the two nearest runs above and below', () => {
    const base = item({ x: 100, width: 40, baseline: 100 });
    const near = [item({ x: 60, width: 60, baseline: 112 }), item({ x: 60, width: 60, baseline: 124 })];
    const far = item({ x: 70, width: 70, baseline: 136 });
    expect(inferAnchors([base, ...near, far], page)[0].anchor).toBe('left');
  });
});

describe('modeColor', () => {
  /** A 20 by 10 image of `paper` with a column of `ink` at x 0 to 1 and the pixel at (19, 9) black. */
  function image(paper: number[], ink: number[]): Uint8ClampedArray {
    const data = new Uint8ClampedArray(20 * 10 * 4);
    for (let i = 0; i < 200; i++) data.set([...paper, 255], i * 4);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 2; x++) data.set([...ink, 255], (y * 20 + x) * 4);
    return data;
  }

  it('is the most common colour inside the box, at 5 bits quantised, as the mean of what fell in', () => {
    const data = image([217, 217, 217], [0, 0, 0]);
    expect(modeColor(data, 20, 10, [0, 0, 20, 10], 1)).toBe('#D9D9D9');
    // Only the black columns: black.
    expect(modeColor(data, 20, 10, [0, 0, 2, 10], 1)).toBe('#000000');
  });

  it('averages the colours that quantise together', () => {
    const data = image([200, 200, 200], [0, 0, 0]);
    for (let x = 3; x < 20; x++) data.set([207, 207, 207, 255], x * 4);
    expect(modeColor(data, 20, 10, [3, 0, 20, 10], 1)).toBe('#C9C9C9');
  });

  it('follows the render scale and clamps the box to the image', () => {
    const data = image([255, 255, 255], [0, 0, 0]);
    expect(modeColor(data, 20, 10, [-5, -5, 1, 5], 2)).toBe('#000000');
    expect(modeColor(data, 20, 10, [0, 0, 100, 100], 2)).toBe('#FFFFFF');
  });

  it('is white for an empty box', () => {
    expect(modeColor(image([0, 0, 0], [0, 0, 0]), 20, 10, [30, 30, 40, 40], 1)).toBe('#FFFFFF');
  });
});

describe('deviceHex', () => {
  it('converts grey, RGB and CMYK, and gives null for anything else', () => {
    expect(deviceHex([0])).toBe('#000000');
    expect(deviceHex([1])).toBe('#FFFFFF');
    expect(deviceHex([1, 0, 0])).toBe('#FF0000');
    expect(deviceHex([0, 0, 0, 1])).toBe('#000000');
    expect(deviceHex([0, 1, 1, 0])).toBe('#FF0000');
    expect(deviceHex([0.2, 0.4])).toBeNull();
    expect(deviceHex([])).toBeNull();
  });
});

describe('standInFor', () => {
  it('picks a bundled family by name first, ignoring a subset tag, case and spaces', () => {
    expect(standInFor(['ABCDEF+OpenSans-Bold'], 32)).toEqual({ font: 'open-sans', bold: true, italic: false });
    expect(standInFor(['Roboto Mono'], 32).font).toBe('roboto-mono');
    expect(standInFor(['Roboto-Regular'], 32).font).toBe('roboto');
    expect(standInFor(['PlayfairDisplay-Italic'], 32)).toEqual({ font: 'playfair-display', bold: false, italic: true });
    expect(standInFor(['Inter-Medium'], 32).font).toBe('inter');
    expect(standInFor(['Arimo'], 32).font).toBe('arimo');
  });

  it('maps Apple system font names to Inter and SF Mono to Roboto Mono, and leaves unrelated names alone', () => {
    for (const name of ['.SFNS-Regular', 'CAAAAA+.SFNS-Bold', 'SF Pro Text', 'SFProDisplay-Semibold', '.SF NS', 'SFUI-Regular', 'SFCompact-Regular', '.AppleSystemUIFont', '-apple-system', 'system-ui', 'SanFrancisco']) {
      expect(standInFor([name], 32).font, name).toBe('inter');
    }
    expect(standInFor(['CAAAAA+.SFNS-Bold'], 32)).toEqual({ font: 'inter', bold: true, italic: false });
    expect(standInFor(['FAAAAA+.SFNS-RegularItalic'], 32)).toEqual({ font: 'inter', bold: false, italic: true });
    expect(standInFor(['SFMono-Regular'], 32).font).toBe('roboto-mono');
    expect(standInFor(['SF Mono'], 32).font).toBe('roboto-mono');
    expect(standInFor(['SFRM1000'], 32).font).toBe('arimo');
    expect(standInFor(['SFRM1000'], 2).font).toBe('tinos');
    expect(standInFor(['SFBX1200'], 32).font).toBe('arimo');
    expect(standInFor(['SFBX1200'], 2).font).toBe('tinos');
  });

  it('matches a family only at the start of the name, ending at punctuation or a capital', () => {
    expect(standInFor(['Interstate-Bold'], 32).font).toBe('arimo');
    expect(standInFor(['Flora-Regular'], 32).font).toBe('arimo');
    expect(standInFor(['International'], 32).font).toBe('arimo');
    expect(standInFor(['InterBold'], 32).font).toBe('inter');
    expect(standInFor(['RobotoCondensed-Light'], 32).font).toBe('roboto');
    expect(standInFor(['MonotypeCorsiva'], 32).font).not.toBe('cousine');
    expect(standInFor(['DejaVuSansMono'], 32).font).toBe('cousine');
    expect(standInFor(['Lucida Console'], 32).font).toBe('cousine');
  });

  it('then by kind: monospace, serif, else Arimo', () => {
    expect(standInFor(['Courier-Bold'], 32)).toEqual({ font: 'cousine', bold: true, italic: false });
    expect(standInFor(['Whatever'], 32 | 1).font).toBe('cousine');
    expect(standInFor(['TimesNewRomanPS-BoldItalicMT'], 32)).toEqual({ font: 'tinos', bold: true, italic: true });
    expect(standInFor(['Whatever'], 32 | 2).font).toBe('tinos');
    expect(standInFor(['Garamond'], 0).font).toBe('tinos');
    expect(standInFor(['Helvetica'], 32).font).toBe('arimo');
    expect(standInFor(['MS-Sans-Serif'], 32).font).toBe('arimo');
    expect(standInFor([], 0).font).toBe('arimo');
  });

  it('reads bold and italic from the flags and the name', () => {
    expect(standInFor(['Whatever'], 32 | (1 << 18))).toEqual({ font: 'arimo', bold: true, italic: false });
    expect(standInFor(['Whatever'], 32 | (1 << 6))).toEqual({ font: 'arimo', bold: false, italic: true });
    expect(standInFor(['Foo-Semibold'], 0).bold).toBe(true);
    expect(standInFor(['Foo-Black'], 0).bold).toBe(true);
    expect(standInFor(['Foo-Oblique'], 0).italic).toBe(true);
  });

  it('gives no italic to a family without one', () => {
    expect(standInFor(['Caveat-Italic'], 0)).toEqual({ font: 'caveat', bold: false, italic: false });
  });
});

describe('mapEntries', () => {
  it('lists characters that are one glyph, not ligatures or unknown characters', () => {
    const entries = mapEntries([
      { gid: 5, text: 'a', advance: 0.5 },
      { gid: 6, text: 'fi', advance: 0.6 },
      { gid: 7, text: '\uFFFD', advance: 0.5 },
      { gid: 8, text: '\u{1F600}', advance: 1.0 },
    ]);
    expect(entries).toEqual([
      ['a', 5, 500],
      ['\u{1F600}', 8, 1000],
    ]);
  });

  it('skips a glyph whose advance a source could not hold: negative, huge or not a number', () => {
    const entries = mapEntries([
      { gid: 1, text: 'a', advance: -0.2 },
      { gid: 2, text: 'b', advance: 11 },
      { gid: 3, text: 'c', advance: Number.NaN },
      { gid: 4, text: 'd', advance: 10 },
      { gid: 5, text: 'e', advance: 0 },
    ]);
    expect(entries).toEqual([
      ['d', 4, 10_000],
      ['e', 5, 0],
    ]);
  });
});

function runOf(runs: PageRuns, text: string): TextRun {
  const found = runs.runs.filter((r) => r.text === text);
  expect(found, `a run of ${text}`).toHaveLength(1);
  return found[0];
}

describe('pageRuns on edit.pdf', () => {
  const doc = docOf('edit.pdf');
  const fonts = new TextFonts(doc);
  const page1 = pageRuns(doc, 0, fonts);
  afterAll(() => {
    fonts.destroy();
    doc.destroy();
  });

  it('answers programs without a kind or parts', () => {
    expect(Object.keys(page1.fonts).length).toBeGreaterThan(0);
    expect(Object.values(page1.fonts).every((f) => f.kind === undefined && f.parts === undefined)).toBe(true);
  });

  it('lists the page`s runs in content order', () => {
    expect(page1.runs.map((r) => r.text)).toEqual([
      'Invoice 2026',
      '1,250.00',
      '980.50',
      '12.75',
      'Total due',
      'Centred heading',
      '3.5',
      '14.25',
      'Plain Helvetica text',
      'Times copy one',
      'Zebra 7',
      'Invoices 2026',
    ]);
  });

  it('names each run by position and glyph count, and gives its geometry in view space', () => {
    const invoice = runOf(page1, 'Invoice 2026');
    expect(invoice.key).toBe('72.00:100.00:12');
    expect(invoice.x).toBeCloseTo(72, 2);
    expect(invoice.baseline).toBeCloseTo(100, 2);
    expect(invoice.size).toBe(24);
    expect(invoice.color).toBe('#000000');
    // Advances of Arimo at 24 pt: Invoice 2026 is about 136 pt wide.
    expect(invoice.width).toBeGreaterThan(135);
    expect(invoice.width).toBeLessThan(137);
    expect(invoice.box[0]).toBeLessThanOrEqual(invoice.x + 0.01);
    expect(invoice.box[2]).toBeGreaterThanOrEqual(invoice.x + invoice.width - 1);
    expect(invoice.ascent).toBeGreaterThan(0.8);
    expect(invoice.ascent).toBeLessThan(1);
    expect(invoice.descent).toBeGreaterThan(0.15);
    expect(invoice.descent).toBeLessThan(0.3);
    expect(invoice.box[1]).toBeCloseTo(100 - invoice.ascent * 24, 5);
    expect(invoice.box[3]).toBeCloseTo(100 + invoice.descent * 24, 5);
    // One target per glyph, at its advance centre and a quarter em above the baseline.
    expect(invoice.targets).toHaveLength(12);
    expect(invoice.targets[0][0]).toBeCloseTo(72 + (0.2778 * 24) / 2, 1);
    for (const [, y] of invoice.targets) expect(y).toBeCloseTo(100 - 6, 5);
    expect(runOf(page1, '1,250.00').key).toBe(`${runOf(page1, '1,250.00').x.toFixed(2)}:160.00:8`);
  });

  it('keeps the amounts` right edges at 500', () => {
    for (const text of ['1,250.00', '980.50', '12.75']) {
      const r = runOf(page1, text);
      expect(r.x + r.width).toBeCloseTo(500, 1);
      expect(r.size).toBe(12);
    }
  });

  it('infers the alignment of each run', () => {
    const anchors = Object.fromEntries(page1.runs.map((r) => [r.text, r.anchor]));
    expect(anchors['1,250.00']).toBe('right');
    expect(anchors['980.50']).toBe('right');
    expect(anchors['12.75']).toBe('right');
    expect(anchors['Centred heading']).toBe('center');
    expect(anchors['3.5']).toBe('decimal');
    expect(anchors['14.25']).toBe('decimal');
    expect(anchors['Total due']).toBe('left');
    expect(anchors['Invoice 2026']).toBe('left');
    expect(anchors['Plain Helvetica text']).toBe('left');
    expect(runOf(page1, '3.5').point).toBe('.');
    expect(runOf(page1, '14.25').point).toBe('.');
    expect(runOf(page1, '12.75').point).toBeNull();
  });

  it('takes the colour under the run as the mask colour', () => {
    expect(runOf(page1, '980.50').mask).toBe('#D8D8D8');
    expect(runOf(page1, '1,250.00').mask).toBe('#FFFFFF');
    expect(runOf(page1, '12.75').mask).toBe('#FFFFFF');
    expect(runOf(page1, 'Invoice 2026').mask).toBe('#FFFFFF');
  });

  it('measures spacing and tracking in 1/1000 em', () => {
    const invoice = runOf(page1, 'Invoice 2026');
    // The run has a space glyph: Arimo`s is 0.278 em.
    expect(invoice.space).toBeGreaterThan(276);
    expect(invoice.space).toBeLessThan(280);
    expect(Math.abs(invoice.tracking)).toBeLessThanOrEqual(1);
    // `Zebra 7` has a space too, and `3.5` has none: the font`s observed space, from the other runs of Arimo.
    expect(runOf(page1, '3.5').space).toBeGreaterThan(270);
  });

  it('gives each run its candidate fonts: its own program, then other copies of the same font, most glyphs first', () => {
    const invoice = runOf(page1, 'Invoice 2026');
    const zebra = runOf(page1, 'Zebra 7');
    expect(invoice.fonts).toHaveLength(2);
    expect(zebra.fonts).toHaveLength(2);
    expect(zebra.fonts[0]).toBe(invoice.fonts[1]);
    expect(zebra.fonts[1]).toBe(invoice.fonts[0]);
    for (const id of invoice.fonts) expect(id).toMatch(/^[0-9a-f]{32}$/);
    const [a, b] = invoice.fonts.map((id) => page1.fonts[id]);
    expect(a.name).toMatch(/^[A-Z]{6}\+Arimo-Regular$/);
    expect(b.name).toMatch(/^[A-Z]{6}\+Arimo-Regular$/);
    expect(a.name).not.toBe(b.name);
    // The same program for every Arimo line of the first copy.
    expect(runOf(page1, 'Total due').fonts).toEqual(invoice.fonts);
    expect(runOf(page1, '12.75').fonts[0]).toBe(invoice.fonts[0]);
    expect(runOf(page1, 'Invoices 2026').fonts[0]).toBe(zebra.fonts[0]);
    // Another font: its own program alone.
    expect(runOf(page1, 'Centred heading').fonts).toHaveLength(1);
    expect(runOf(page1, 'Times copy one').fonts).toHaveLength(1);
    expect(runOf(page1, 'Times copy one').fonts[0]).not.toBe(invoice.fonts[0]);
  });

  it('learns coverage from what the document draws: copy A has no Z, copy B has all of Invoice 2026 and a Z', () => {
    const invoice = runOf(page1, 'Invoice 2026');
    const [a, b] = invoice.fonts.map((id) => page1.fonts[id]);
    expect(a.glyphs['Z']).toBeUndefined();
    expect(b.glyphs['Z']).toBeDefined();
    for (const ch of 'Invoice 2026') expect(b.glyphs[ch], `B has ${ch}`).toBeDefined();
    // Glyph id and the advance in 1/1000 em (Arimo`s I is 278).
    expect(a.glyphs['I'][0]).toBeGreaterThan(0);
    // What the PDF draws (its /W is 277), not the program's 277.83.
    expect(a.glyphs['I'][1]).toBe(277);
    expect(a.glyphs[' ']).toBeDefined();
    // Characters seen only on page 2 are in the map as well (the first 300 pages are read).
    expect(a.glyphs['R']).toBeDefined();
    for (const font of Object.values(page1.fonts)) expect(Object.keys(font.glyphs).length).toBeLessThanOrEqual(4096);
  });

  it('gives a font that is not in the file no candidates and a stand-in marked not embedded', () => {
    const helv = runOf(page1, 'Plain Helvetica text');
    expect(helv.fonts).toEqual([]);
    expect(helv.standIn).toEqual({ font: 'arimo', bold: false, italic: false, embedded: false });
  });

  it('chooses stand-ins for the embedded fonts', () => {
    expect(runOf(page1, 'Invoice 2026').standIn).toEqual({ font: 'arimo', bold: false, italic: false, embedded: true });
    expect(runOf(page1, 'Centred heading').standIn).toEqual({ font: 'tinos', bold: false, italic: false, embedded: true });
    expect(runOf(page1, 'Times copy one').standIn).toEqual({ font: 'tinos', bold: false, italic: false, embedded: true });
  });

  it('gives only the fonts the runs name', () => {
    const named = new Set(page1.runs.flatMap((r) => r.fonts));
    expect(new Set(Object.keys(page1.fonts))).toEqual(named);
    for (const [id, font] of Object.entries(page1.fonts)) expect(font.id).toBe(id);
  });

  it('is the same on a second read (keys are stable)', () => {
    const again = pageRuns(doc, 0, fonts);
    expect(again.runs.map((r) => r.key)).toEqual(page1.runs.map((r) => r.key));
    expect(again.runs.map((r) => r.fonts)).toEqual(page1.runs.map((r) => r.fonts));
  });

  it('keeps a rotated page`s runs in view space, inside the shown page', () => {
    const page2 = pageRuns(doc, 1, fonts);
    expect(page2.runs.map((r) => r.text)).toEqual(['Rotated page line']);
    const r = page2.runs[0];
    // The page is shown 842 by 595.
    expect(r.x).toBeCloseTo(72, 1);
    expect(r.baseline).toBeCloseTo(100, 1);
    for (const [x0, y0, x1, y1] of [r.box]) {
      expect(x0).toBeGreaterThanOrEqual(0);
      expect(y0).toBeGreaterThanOrEqual(0);
      expect(x1).toBeLessThanOrEqual(842);
      expect(y1).toBeLessThanOrEqual(595);
    }
    for (const [x, y] of r.targets) {
      expect(x).toBeGreaterThan(72);
      expect(x).toBeLessThan(72 + r.width);
      expect(y).toBeCloseTo(100 - 3, 5);
    }
    expect(r.mask).toBe('#FFFFFF');
    expect(r.fonts[0]).toBe(runOf(page1, 'Invoice 2026').fonts[0]);
  });
});

describe('capFonts', () => {
  it('keeps each run`s own font first and every font named', () => {
    const lists = [['a', 'b'], ['c', 'a'], ['d', 'b'], ['b']];
    expect(capFonts(lists, 3)).toEqual([['a', 'b'], ['c', 'a'], [], ['b']]);
    expect(capFonts(lists, 64)).toEqual(lists);
  });
});

describe('readProgram', () => {
  it('refuses a program decoded larger than the limit', () => {
    const doc = docOf('edit.pdf');
    try {
      const font = doc.findPage(0).get('Resources', 'Font', 'A').resolve();
      const program = font.get('DescendantFonts').get(0).get('FontDescriptor').get('FontFile2');
      expect(readProgram(program).length).toBeGreaterThan(1000);
      expect(() => readProgram(program, 100)).toThrow('program-too-large');
    } finally {
      doc.destroy();
    }
  });
});

describe('glyph outlines', () => {
  const doc = docOf('edit.pdf');
  const fonts = new TextFonts(doc);
  const runs = pageRuns(doc, 0, fonts);
  afterAll(() => {
    fonts.destroy();
    doc.destroy();
  });

  it('gives path data for covered glyphs, in em units with y up', () => {
    const id = runs.runs[0].fonts[0];
    const glyphs = runs.fonts[id].glyphs;
    const gids = ['I', 'n', ' '].map((c) => glyphs[c][0]);
    const out = glyphOutlines(fonts, id, gids);
    expect(Object.keys(out).map(Number).sort((a, b) => a - b)).toEqual([...gids].sort((a, b) => a - b));
    expect(out[gids[0]]).toMatch(/^M[-\d.]/);
    expect(out[gids[1]].length).toBeGreaterThan(20);
    // The numbers are fractions of an em: the capital I is under one em tall and above the baseline.
    const numbers = out[gids[0]].match(/-?\d*\.\d+|-?\d+/g)!.map(Number);
    expect(Math.max(...numbers)).toBeLessThan(1);
    // A space has no outline.
    expect(out[gids[2]]).toBe('');
  });

  it('works for a CFF and a simple TrueType font too', () => {
    for (const text of ['Times copy one', 'Centred heading']) {
      const run = runs.runs.find((r) => r.text === text)!;
      const id = run.fonts[0];
      const gid = runs.fonts[id].glyphs[text[0]][0];
      expect(glyphOutlines(fonts, id, [gid])[gid].length).toBeGreaterThan(20);
    }
  });

  it('throws for a font id the document does not have, and for bad glyph ids', () => {
    expect(() => glyphOutlines(fonts, 'f'.repeat(32), [1])).toThrow('missing-font:' + 'f'.repeat(32));
    expect(() => glyphOutlines(fonts, runs.runs[0].fonts[0], [1.5])).toThrow();
    expect(() => glyphOutlines(fonts, runs.runs[0].fonts[0], [-1])).toThrow();
  });

  it('takes at most 4,096 glyph ids a call', () => {
    const id = runs.runs[0].fonts[0];
    expect(() => glyphOutlines(fonts, id, Array.from({ length: 4097 }, (_, i) => i))).toThrow('invalid-glyphs');
    expect(Object.keys(glyphOutlines(fonts, id, Array.from({ length: 4096 }, (_, i) => i)))).toHaveLength(4096);
  });

  it('makes one Font per program, loaded from its bytes', () => {
    const id = runs.runs[0].fonts[0];
    const font = fontFor(fonts, id);
    expect(font).not.toBeNull();
    expect(fontFor(fonts, id)).toBe(font);
    expect(font!.getName()).toBeTruthy();
    expect(font!.advanceGlyph(runs.fonts[id].glyphs['I'][0])).toBeGreaterThan(0.2);
    expect(fontFor(fonts, 'e'.repeat(32))).toBeNull();
  });

  it('finds a program by id in a fresh index (another session, same bytes)', () => {
    const second = new TextFonts(doc);
    try {
      const id = runs.runs[0].fonts[0];
      expect(fontFor(second, id)).not.toBeNull();
    } finally {
      second.destroy();
    }
  });
});

/** A one-page document of Helvetica text, `content` the page's content. */
function synthetic(box: [number, number, number, number], content: string, pages = 1): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  font.destroy();
  for (let i = 0; i < pages; i++) doc.insertPage(-1, doc.addPage(box, 0, resources, content));
  return doc;
}

describe('pageRuns limits and empty pages', () => {
  it('gives no runs and no fonts for a page with no text', () => {
    const doc = synthetic([0, 0, 200, 200], '0 0 1 rg 10 10 50 50 re f');
    const fonts = new TextFonts(doc);
    try {
      expect(pageRuns(doc, 0, fonts)).toEqual({ runs: [], fonts: {} });
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('splits a 2,500 glyph line into runs of 2,000 and 500', () => {
    const doc = synthetic([0, 0, 20000, 100], `BT /F1 6 Tf 10 50 Td (${'a'.repeat(2500)}) Tj ET`);
    const fonts = new TextFonts(doc);
    try {
      const { runs } = pageRuns(doc, 0, fonts);
      expect(runs.map((r) => r.text.length)).toEqual([2000, 500]);
      expect(runs.map((r) => r.targets.length)).toEqual([2000, 500]);
      expect(runs[0].key.endsWith(':2000')).toBe(true);
      expect(runs[1].key.endsWith(':500')).toBe(true);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('gives at most 4,000 runs on a page', () => {
    const lines = Array.from({ length: 4100 }, (_, i) => `BT /F1 0.5 Tf 1 ${1 + i} Td (a) Tj ET`).join('\n');
    const doc = synthetic([0, 0, 20, 4200], lines);
    const fonts = new TextFonts(doc);
    try {
      expect(pageRuns(doc, 0, fonts).runs).toHaveLength(4000);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('stops reading a page past 200,000 glyphs, skipping its structured text', () => {
    // 250 lines of 1,000 glyphs, half a point tall: the first 200 lines are read.
    const lines = Array.from({ length: 250 }, (_, i) => `BT /F1 0.5 Tf 1 ${1 + i} Td (${'a'.repeat(1000)}) Tj ET`).join('\n');
    const doc = synthetic([0, 0, 400, 300], lines);
    const fonts = new TextFonts(doc);
    try {
      const started = Date.now();
      const { runs } = pageRuns(doc, 0, fonts);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(runs).toHaveLength(200);
      expect(runs.every((r) => r.text.length === 1000)).toBe(true);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('leaves turned text out and breaks the run at it', () => {
    const doc = synthetic([0, 0, 300, 300], 'BT /F1 12 Tf 10 10 Td (up) Tj ET BT /F1 12 Tf 0 1 -1 0 100 100 Tm (turned) Tj ET BT /F1 12 Tf 10 50 Td (flat) Tj ET');
    const fonts = new TextFonts(doc);
    try {
      expect(pageRuns(doc, 0, fonts).runs.map((r) => r.text)).toEqual(['up', 'flat']);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('does not loop on a form that lists itself', () => {
    const doc = new PDFDocument();
    const font = new Font('Helvetica');
    const helv = doc.addSimpleFont(font);
    font.destroy();
    const form = doc.addStream('BT /F1 12 Tf 0 0 Td (inside) Tj ET', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: helv } },
    });
    form.get('Resources').put('XObject', doc.addObject({ Self: form }));
    const resources = doc.addObject({ Font: { F1: helv }, XObject: { Fm: form } });
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, resources, 'q 1 0 0 1 20 100 cm /Fm Do Q'));
    const fonts = new TextFonts(doc);
    try {
      expect(pageRuns(doc, 0, fonts).runs.map((r) => r.text)).toEqual(['inside']);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('learns advances from what the PDF draws, where /Widths differ from the font program', () => {
    // Tinos embedded as a simple TrueType, every width set to 800. H, M and W are within 1.5x of their own advances.
    const doc = new PDFDocument();
    const tinos = new Font('Tinos', readFileSync(fileURLToPath(new URL('../../public/fonts/tinos/regular.ttf', import.meta.url))));
    const ref = doc.addSimpleFont(tinos);
    tinos.destroy();
    const dict = ref.resolve();
    const first = dict.get('FirstChar').asNumber();
    const last = dict.get('LastChar').asNumber();
    dict.put('Widths', Array.from({ length: last - first + 1 }, () => 800));
    const resources = doc.addObject({ Font: { F1: ref } });
    doc.insertPage(-1, doc.addPage([0, 0, 300, 200], 0, resources, 'BT /F1 12 Tf 20 100 Td (HMWHMWHM) Tj ET'));
    const fonts = new TextFonts(doc);
    try {
      const page = pageRuns(doc, 0, fonts);
      // One run, no spurious split at W (its program advance is 0.944 em, 0.144 past the pitch), and its width is 8 pitches.
      expect(page.runs.map((r) => r.text)).toEqual(['HMWHMWHM']);
      expect(page.runs[0].width).toBeCloseTo(8 * 9.6, 1);
      const font = Object.values(page.fonts)[0];
      for (const ch of 'HMW') expect(font.glyphs[ch][1]).toBe(800);
      expect(page.runs[0].tracking).toBe(0);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('finds a program that only another page past 300 has, in a fresh session', () => {
    const arimo = readFileSync(fileURLToPath(new URL('../../public/fonts/arimo/regular.ttf', import.meta.url)));
    const doc = new PDFDocument();
    const early = new Font('Arimo-Regular', arimo);
    const late = new Font('Arimo-Regular', Uint8Array.from([...arimo, 0, 0, 0, 0]));
    const other = new Font('Arimo-Regular', Uint8Array.from([...arimo, 0, 0, 0, 0, 0, 0, 0, 0]));
    const shown = (f: Font, text: string) => `BT /F1 12 Tf 72 700 Td <${[...text].map((c) => f.encodeCharacter(c).toString(16).padStart(4, '0')).join('')}> Tj ET`;
    const one = doc.addObject({ Font: { F1: doc.addFont(early) } });
    const two = doc.addObject({ Font: { F1: doc.addFont(late) } });
    const three = doc.addObject({ Font: { F1: doc.addFont(other) } });
    for (let i = 0; i < 300; i++) doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, one, shown(early, 'Page one')));
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, two, shown(late, 'Page late')));
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, three, shown(other, 'Page last')));
    doc.subsetFonts();
    const bytes = doc.saveToBuffer('compress').asUint8Array().slice();
    doc.destroy();
    early.destroy();
    late.destroy();
    other.destroy();
    const opened = openPdf(bytes);
    const reopened = opened.doc!;
    const first = new TextFonts(reopened);
    const fresh = new TextFonts(reopened);
    try {
      const id = pageRuns(reopened, 300, first).runs[0].fonts[0];
      // Page 301 (index) has neither the first 300 pages' copy nor this one: only a walk of every page finds it.
      expect(fontFor(fresh, id, 301)).not.toBeNull();
      expect(fontFor(fresh, 'e'.repeat(32), 301)).toBeNull();
    } finally {
      first.destroy();
      fresh.destroy();
      reopened.destroy();
    }
  });

  it('reads the fonts of the first 300 pages only', () => {
    // 300 pages of Arimo, then a page 301 with its own copy: the copy is not a candidate on page 1.
    const arimo = readFileSync(fileURLToPath(new URL('../../public/fonts/arimo/regular.ttf', import.meta.url)));
    const doc = new PDFDocument();
    const first = new Font('Arimo-Regular', arimo);
    const second = new Font('Arimo-Regular', Uint8Array.from([...arimo, 0, 0, 0, 0]));
    const shown = (f: Font, text: string) => `BT /F1 12 Tf 72 700 Td <${[...text].map((c) => f.encodeCharacter(c).toString(16).padStart(4, '0')).join('')}> Tj ET`;
    const one = doc.addObject({ Font: { F1: doc.addFont(first) } });
    const two = doc.addObject({ Font: { F1: doc.addFont(second) } });
    for (let i = 0; i < 300; i++) doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, one, shown(first, 'Page one')));
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, two, shown(second, 'Page last')));
    doc.subsetFonts();
    const bytes = doc.saveToBuffer('compress').asUint8Array().slice();
    doc.destroy();
    first.destroy();
    second.destroy();
    const opened = openPdf(bytes);
    const reopened = opened.doc!;
    const fonts = new TextFonts(reopened);
    try {
      const head = pageRuns(reopened, 0, fonts);
      expect(head.runs[0].fonts).toHaveLength(1);
      // The page itself is always read, so its own program is known there, and the first 300 pages' copy is the other one.
      const tail = pageRuns(reopened, 300, fonts);
      expect(tail.runs[0].text).toBe('Page last');
      expect(tail.runs[0].fonts).toHaveLength(2);
      expect(tail.runs[0].fonts[1]).toBe(head.runs[0].fonts[0]);
    } finally {
      fonts.destroy();
      reopened.destroy();
    }
  });
});

/**
 * Chrome's Save as PDF writes a system font it may not embed as Type 3 fonts, one face split across several font
 * dictionaries of about 250 glyphs that share the descriptor's `/FontName`. `fonts` lists each dictionary's
 * `/FontName` (null: no descriptor); `content` uses them as /T1, /T2, ...
 */
function type3Doc(fonts: (string | null)[], content: string, distinct = false): PDFDocument {
  const doc = new PDFDocument();
  let square = doc.addStream('500 0 0 0 500 700 d1 0 0 400 500 re f', {});
  const entries: Record<string, unknown> = {};
  fonts.forEach((name, i) => {
    // Another shape per font, so each is a part (and a face) of its own and not a copy of the first.
    if (distinct) square = doc.addStream(`500 0 0 0 500 700 d1 0 0 400 ${500 + i * 10} re f`, {});
    const font: Record<string, unknown> = {
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, 0, 500, 700],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: { a: square, b: square, c: square },
      Encoding: { Type: 'Encoding', Differences: [97, doc.newName('a'), doc.newName('b'), doc.newName('c')] },
      FirstChar: 97,
      LastChar: 99,
      Widths: [500, 500, 500],
      Resources: {},
    };
    if (name) font.FontDescriptor = doc.addObject({ Type: 'FontDescriptor', FontName: doc.newName(name), Flags: 12, FontBBox: [0, 0, 500, 700], ItalicAngle: 0, Ascent: 700, Descent: -200, CapHeight: 700, StemV: 80 });
    entries[`T${i + 1}`] = doc.addObject(font);
  });
  doc.insertPage(-1, doc.addPage([0, 0, 300, 100], 0, doc.addObject({ Font: entries }), content));
  return doc;
}

describe('pageRuns on a face split across Type 3 fonts', () => {
  it('joins glyphs of the split fonts that share a /FontName into one run, one face of both parts', () => {
    const doc = type3Doc(['BAAAAA+.SFNS-Bold', 'BAAAAA+.SFNS-Bold'], 'BT /T1 12 Tf 10 50 Td (a) Tj /T2 12 Tf (b) Tj /T1 12 Tf (ca) Tj ET');
    const fonts = new TextFonts(doc);
    try {
      const { runs } = pageRuns(doc, 0, fonts);
      expect(runs.map((r) => r.text)).toEqual(['abca']);
      // The square glyphs are eligible: both fonts are parts of one face, which is the run's own candidate.
      expect(runs[0].fonts).toHaveLength(1);
      expect(runs[0].standIn).toMatchObject({ font: 'inter', bold: true, italic: false, embedded: true });
      expect(runs[0].targets).toHaveLength(4);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('lists a sibling face as a candidate even when the /FontName is longer than 31 characters', () => {
    // MuPDF cuts font names to 31 characters; the faces differ only in the subset tag, so they share a name once it is cut.
    const long = '.SFNS-Regular_wdth_opsz150000_GRAD_wght';
    expect(long.length).toBeGreaterThan(31);
    const doc = type3Doc([`CAAAAA+${long}`, `AAAAAA+${long}`], 'BT /T1 12 Tf 10 50 Td (ab) Tj /T2 12 Tf 1 0 0 1 10 20 Tm (ca) Tj ET', true);
    const fonts = new TextFonts(doc);
    try {
      const { runs, fonts: used } = pageRuns(doc, 0, fonts);
      const ab = runs.find((r) => r.text === 'ab')!;
      const ca = runs.find((r) => r.text === 'ca')!;
      expect(ab.fonts).toHaveLength(2);
      expect(ca.fonts).toHaveLength(2);
      expect(ab.fonts[0]).toBe(ca.fonts[1]);
      expect(ab.fonts[1]).toBe(ca.fonts[0]);
      expect(Object.values(used).map((f) => f.kind)).toEqual(['type3', 'type3']);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('keeps faces with different names apart', () => {
    const doc = type3Doc(['CAAAAA+.SFNS-Regular', 'BAAAAA+.SFNS-Bold'], 'BT /T1 12 Tf 10 50 Td (ab) Tj /T2 12 Tf (ca) Tj ET');
    const fonts = new TextFonts(doc);
    try {
      expect(pageRuns(doc, 0, fonts).runs.map((r) => r.text)).toEqual(['ab', 'ca']);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });
});

/** The font dictionaries of type3.pdf's page by resource name. */
function type3Fonts(doc: PDFDocument): Record<string, { dict: ReturnType<typeof direct>; number: number }> {
  const list = direct(doc.findPage(0).getInheritable('Resources').get('Font'));
  const out: Record<string, { dict: ReturnType<typeof direct>; number: number }> = {};
  list.forEach((ref, key) => {
    out[String(key)] = { dict: direct(ref), number: numberOf(ref)! };
  });
  return out;
}

/** A one page document with one Type 3 font /T (indirect), built from `over` on top of an eligible dictionary. */
function oneType3(
  over: (font: Record<string, unknown>, doc: PDFDocument) => void = () => {},
  junkFirst = false,
  cache?: Type3Cache,
): { doc: PDFDocument; part: ReturnType<typeof readType3Part> } {
  const doc = new PDFDocument();
  // An unused object first: saving with garbage=compact drops it and every later object number moves down.
  if (junkFirst) for (let i = 0; i < 5; i++) doc.addObject({ Junk: i });
  const square = doc.addStream('500 0 0 0 500 700 d1 0 0 400 500 re f', {});
  const font: Record<string, unknown> = {
    Type: 'Font',
    Subtype: 'Type3',
    FontBBox: [0, 0, 500, 700],
    FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
    CharProcs: { a: square },
    Encoding: { Type: 'Encoding', Differences: [97, doc.newName('a')] },
    FirstChar: 97,
    LastChar: 97,
    Widths: [500],
  };
  over(font, doc);
  const ref = doc.addObject(font);
  doc.insertPage(-1, doc.addPage([0, 0, 100, 100], 0, doc.addObject({ Font: { T: ref } }), ''));
  const part = readType3Part(direct(ref), numberOf(ref)!, cache);
  return { doc, part };
}

describe('readType3Part', () => {
  it('reads the fixture\'s eligible parts with an id of 32 hex characters', () => {
    const doc = docOf('type3.pdf');
    try {
      const fonts = type3Fonts(doc);
      const r1 = readType3Part(fonts.R1.dict, fonts.R1.number);
      expect(r1).not.toBeNull();
      expect(r1!.id).toMatch(/^[0-9a-f]{32}$/);
      expect(r1!.procs.size).toBe(5);
      expect([...r1!.procs.keys()]).toEqual([1, 2, 3, 4, 5]);
      expect(r1!.firstChar).toBe(1);
      expect(r1!.widths).toEqual([1100, 1100, 1100, 560, 1100]);
      expect(readType3Part(fonts.R2.dict, fonts.R2.number)!.procs.size).toBe(3);
      expect(readType3Part(fonts.R2.dict, fonts.R2.number)!.id).not.toBe(r1!.id);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a skewed matrix, resources, no char procs, a missing encoding and an oversized char proc', () => {
    expect(oneType3().part).not.toBeNull();
    expect(oneType3((f) => (f.FontMatrix = [0.001, 0.0005, 0, 0.001, 0, 0])).part).toBeNull();
    expect(oneType3((f) => (f.FontMatrix = [0, 0, 0, 0.001, 0, 0])).part).toBeNull();
    expect(oneType3((f) => (f.Resources = { ProcSet: [] })).part).toBeNull();
    expect(oneType3((f) => delete f.CharProcs).part).toBeNull();
    expect(oneType3((f) => delete f.Encoding).part).toBeNull();
    expect(oneType3((f) => delete f.Widths).part).toBeNull();
    expect(oneType3((f) => (f.Resources = {})).part).not.toBeNull();
    const big = `500 0 0 0 500 700 d1 ${' '.repeat(CHARPROC_MAX)} 0 0 400 500 re f`;
    expect(oneType3((f, doc) => (f.CharProcs = { a: doc.addStream(big, {}) })).part).toBeNull();
  });

  it('refuses a part whose char procs together pass the total cap', () => {
    // 70 distinct codes of just under 64 KB each are over 4 MB.
    const { part } = oneType3((f, doc) => {
      const procs: Record<string, unknown> = {};
      const names: unknown[] = [0];
      const body = `500 0 0 0 500 700 d1 ${'0 0 m '.repeat(10_000)}0 0 400 500 re f`;
      for (let i = 0; i < 70; i++) {
        procs[`g${i}`] = doc.addStream(`${body} % ${i}`, {});
        names.push(doc.newName(`g${i}`));
      }
      f.CharProcs = procs;
      f.Encoding = { Type: 'Encoding', Differences: names };
      f.FirstChar = 0;
      f.LastChar = 69;
      f.Widths = Array.from({ length: 70 }, () => 500);
    });
    expect(part).toBeNull();
  });

  it('keeps its id when the file is saved again and renumbered, and changes it with a char proc', () => {
    const { doc, part } = oneType3(() => {}, true);
    // Saving with garbage=compact renumbers the open document too, so the number is read first.
    const before = numberOf(direct(doc.findPage(0).getInheritable('Resources').get('Font')).get('T'));
    const buffer = doc.saveToBuffer('garbage=compact');
    const bytes = buffer.asUint8Array().slice();
    buffer.destroy();
    const again = PDFDocument.openDocument(bytes, 'application/pdf') as PDFDocument;
    try {
      const fonts = type3Fonts(again);
      expect(fonts.T.number).not.toBe(before);
      expect(readType3Part(fonts.T.dict, fonts.T.number)!.id).toBe(part!.id);
      const other = oneType3((f, d) => (f.CharProcs = { a: d.addStream('500 0 0 0 500 700 d1 0 0 400 600 re f', {}) }));
      expect(other.part!.id).not.toBe(part!.id);
      other.doc.destroy();
    } finally {
      doc.destroy();
      again.destroy();
    }
  });
});

describe('readType3Part decodes char procs within bounds', () => {
  const glyph = (tail: string): string => `500 0 0 0 500 700 d1 ${tail} 0 0 400 500 re f`;

  it('refuses a small Flate char proc that inflates past CHARPROC_MAX without decoding it', () => {
    const cache = newType3Cache();
    const bomb = deflateSync(Buffer.from(glyph(' '.repeat(50_000_000))), { level: 9 });
    expect(bomb.length).toBeLessThan(100_000);
    const { doc, part } = oneType3((f, d) => (f.CharProcs = { a: d.addRawStream(bomb, { Filter: 'FlateDecode' }) }), false, cache);
    try {
      expect(part).toBeNull();
      expect(cache.decodes).toBe(0);
      expect(cache.spent).toBe(0);
    } finally {
      doc.destroy();
    }
  });

  it('reads a plain Flate char proc, and refuses one with another filter', () => {
    const ok = oneType3((f, d) => (f.CharProcs = { a: d.addRawStream(deflateSync(Buffer.from(glyph(''))), { Filter: 'FlateDecode' }) }));
    expect(ok.part).not.toBeNull();
    ok.doc.destroy();
    const hex = Buffer.from(glyph('')).toString('hex') + '>';
    const other = oneType3((f, d) => (f.CharProcs = { a: d.addRawStream(Buffer.from(hex), { Filter: 'ASCIIHexDecode' }) }));
    expect(other.part).toBeNull();
    other.doc.destroy();
  });

  it('decodes each char proc once however many dictionaries share /CharProcs', () => {
    const doc = new PDFDocument();
    const fonts = new TextFonts(doc);
    try {
      const procs = { a: doc.addStream(glyph(''), {}), b: doc.addStream(glyph('0 0 m'), {}) };
      const refs: ReturnType<typeof doc.addObject>[] = [];
      for (let i = 0; i < 25; i++) {
        refs.push(
          doc.addObject({
            Type: 'Font',
            Subtype: 'Type3',
            FontBBox: [0, 0, 500, 700],
            FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
            CharProcs: procs,
            Encoding: { Type: 'Encoding', Differences: [97, doc.newName('a'), doc.newName('b')] },
            FirstChar: 97,
            LastChar: 98,
            Widths: [500, 500 + i],
          }),
        );
      }
      const parts = refs.map((r) => readType3Part(direct(r), numberOf(r)!, fonts.type3));
      expect(parts.every((p) => p !== null)).toBe(true);
      expect(fonts.type3.decodes).toBe(2);
      expect(fonts.type3.procs.size).toBe(2);
      // The widths differ, so the ids do; the procs are the same.
      expect(new Set(parts.map((p) => p!.id)).size).toBe(25);
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  });

  it('stops offering parts once the document\'s decoding budget is spent, and keeps those already known', () => {
    const doc = new PDFDocument();
    const cache = newType3Cache(60);
    try {
      const refs = ['', '0 0 m', '1 1 m'].map((tail) =>
        doc.addObject({
          Type: 'Font',
          Subtype: 'Type3',
          FontBBox: [0, 0, 500, 700],
          FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
          CharProcs: { a: doc.addStream(glyph(tail), {}) },
          Encoding: { Type: 'Encoding', Differences: [97, doc.newName('a')] },
          FirstChar: 97,
          LastChar: 97,
          Widths: [500],
        }),
      );
      const first = readType3Part(direct(refs[0]), numberOf(refs[0])!, cache);
      const second = readType3Part(direct(refs[1]), numberOf(refs[1])!, cache);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(cache.spent).toBeGreaterThanOrEqual(60);
      expect(readType3Part(direct(refs[2]), numberOf(refs[2])!, cache)).toBeNull();
      // A proc read before the budget ran out is still known.
      expect(readType3Part(direct(refs[0]), numberOf(refs[0])!, cache)).not.toBeNull();
    } finally {
      doc.destroy();
    }
  });
});

describe('pageRuns on type3.pdf', () => {
  const doc = docOf('type3.pdf');
  const fonts = new TextFonts(doc);
  afterAll(() => {
    fonts.destroy();
    doc.destroy();
  });
  const result = pageRuns(doc, 0, fonts);
  const byText = (text: string): TextRun => result.runs.find((r) => r.text === text)!;

  it('reads Hello world as one run whose first candidate is a Type 3 face of two sorted parts', () => {
    const run = byText('Hello world');
    expect(run).toBeDefined();
    expect(run.fonts).toHaveLength(1);
    const face = result.fonts[run.fonts[0]];
    expect(face).toMatchObject({ kind: 'type3', name: 'ABCDEF+.SFNS-Regular' });
    expect(face.id).toMatch(/^[0-9a-f]{32}$/);
    expect(face.parts).toHaveLength(2);
    expect([...face.parts!]).toEqual([...face.parts!].sort());
    expect(Object.keys(face.glyphs).sort()).toEqual([' ', 'H', 'd', 'e', 'l', 'o', 'r', 'w']);
  });

  it('pairs each code with its part: H and e are both code 1, in different parts, with exact advances', () => {
    const face = result.fonts[byText('Hello world').fonts[0]];
    const h = face.glyphs.H as [number, number, number];
    const e = face.glyphs.e as [number, number, number];
    expect(h).toHaveLength(3);
    expect(h[0]).toBe(1);
    expect(e[0]).toBe(1);
    expect(h[2]).not.toBe(e[2]);
    for (const ch of ['H', 'e', 'l', 'o', 'w', 'r', 'd']) expect(Math.abs((face.glyphs[ch] as number[])[1] - (1100 / 2048) * 1000)).toBeLessThan(0.01);
    expect(face.glyphs[' '][1]).toBeCloseTo((560 / 2048) * 1000, 1);
    // r is code 2 and d code 3 in R2; l is code 2 and o code 3 in R1: the same codes, other letters, other part.
    const l = face.glyphs.l as number[];
    const r = face.glyphs.r as number[];
    expect([l[0], r[0]]).toEqual([2, 2]);
    expect(l[2]).not.toBe(r[2]);
    // The parts are the two parts' ids as the reader computes them.
    const fixtureFonts = type3Fonts(doc);
    const ids = [readType3Part(fixtureFonts.R1.dict, fixtureFonts.R1.number)!.id, readType3Part(fixtureFonts.R2.dict, fixtureFonts.R2.number)!.id].sort();
    expect(face.parts).toEqual(ids);
    expect(ids[h[2]]).toBe(readType3Part(fixtureFonts.R1.dict, fixtureFonts.R1.number)!.id);
    expect(ids[e[2]]).toBe(readType3Part(fixtureFonts.R2.dict, fixtureFonts.R2.number)!.id);
  });

  it('reads the walk as upright runs at the fixture\'s positions with Inter as the stand-in', () => {
    const run = byText('Hello world');
    expect(run.size).toBe(24);
    expect(run.x).toBeCloseTo(72, 3);
    expect(run.baseline).toBeCloseTo(100, 3);
    expect(run.standIn).toEqual({ font: 'inter', bold: false, italic: false, embedded: true });
    expect(run.targets).toHaveLength(11);
    // MuPDF advances a Type 3 glyph by its width cut to whole 1/1000 em, so its positions run a hair short of the exact 135.47.
    expect(Math.abs(run.width - (10 * 12.890625 + 6.5625))).toBeLessThan(0.1);
  });

  it('gives Bold its own face first and leaves the regular face out (another name)', () => {
    const run = byText('Bold');
    expect(run).toBeDefined();
    expect(run.fonts).toHaveLength(1);
    expect(result.fonts[run.fonts[0]]).toMatchObject({ kind: 'type3', name: 'ABCDEF+.SFNS-Bold' });
    expect(result.fonts[run.fonts[0]].parts).toHaveLength(1);
    expect(run.standIn).toMatchObject({ font: 'inter', bold: true });
    expect(run.fonts).not.toContain(byText('Hello world').fonts[0]);
  });

  it('keeps runs of an ineligible face with no candidates', () => {
    expect(byText('II').fonts).toEqual([]);
    expect(byText('CC').fonts).toEqual([]);
    expect(Object.keys(result.fonts)).toHaveLength(2);
  });

  it('comes out the same when the scan is prepared in slices', () => {
    const prepared = new TextFonts(doc);
    try {
      const step = prepareRuns(prepared, doc, 0)!;
      while (!step()) {
        // Each call maps a slice.
      }
      expect(pageRuns(doc, 0, prepared)).toEqual(result);
    } finally {
      prepared.destroy();
    }
  });

  it('finds a part again by its id', () => {
    const run = byText('Hello world');
    const face = result.fonts[run.fonts[0]];
    for (const id of face.parts!) {
      const part = type3PartFor(fonts, id);
      expect(part?.id).toBe(id);
      expect(part!.procs.size).toBeGreaterThan(0);
    }
    expect(type3PartFor(fonts, '0'.repeat(32))).toBeNull();
  });
});

describe('glyphOutlines of Type 3 parts', () => {
  const doc = docOf('type3.pdf');
  const fonts = new TextFonts(doc);
  afterAll(() => {
    fonts.destroy();
    doc.destroy();
  });
  const face = (() => {
    const result = pageRuns(doc, 0, fonts);
    return result.fonts[result.runs.find((r) => r.text === 'Hello world')!.fonts[0]];
  })();
  const r1 = face.glyphs.H as [number, number, number];
  const r1Id = face.parts![r1[2]];

  it('answers a part id with path data per code: even-odd marked with a leading !, the space and absent codes empty', () => {
    const out = glyphOutlines(fonts, r1Id, [1, 2, 3, 4, 5, 9]);
    for (const code of [1, 2, 3, 5]) expect(out[code].replace(/^!/, '')).toMatch(/^M[-\d.]/);
    expect(out[3].startsWith('!')).toBe(true);
    for (const code of [1, 2, 5]) expect(out[code].startsWith('!')).toBe(false);
    expect(out[4]).toBe('');
    expect(out[9]).toBe('');
    expect(Object.keys(out).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 9]);
    // Em units, y up: the glyph space is flipped by the part's font matrix, so H is under one em tall and above the baseline.
    const numbers = out[1].match(/-?\d*\.\d+|-?\d+/g)!.map(Number);
    expect(Math.max(...numbers)).toBeLessThan(1);
    expect(Math.min(...numbers)).toBeGreaterThanOrEqual(0);
  });

  it('keeps the two parts\' same codes apart', () => {
    const other = face.parts!.find((id) => id !== r1Id)!;
    const a = glyphOutlines(fonts, r1Id, [1])[1];
    const b = glyphOutlines(fonts, other, [1])[1];
    expect(a).not.toBe('');
    expect(b).not.toBe('');
    expect(a).not.toBe(b);
  });

  it('finds the part in a fresh index by its id alone', () => {
    const fresh = new TextFonts(doc);
    try {
      expect(glyphOutlines(fresh, r1Id, [1], 0)[1]).toBe(glyphOutlines(fonts, r1Id, [1])[1]);
    } finally {
      fresh.destroy();
    }
  });

  it('throws missing-font for an id no program or part has, and never offers the bitmap font', () => {
    const fresh = new TextFonts(doc);
    try {
      const made = 'a1'.repeat(16);
      expect(() => glyphOutlines(fresh, made, [1], 0)).toThrow(`missing-font:${made}`);
      // Every eligible part of the page is known by now (R1, R2 and B1), and the bitmap and colour fonts are not among them.
      expect(fresh.partsById.size).toBe(3);
    } finally {
      fresh.destroy();
    }
  });

  it('answers a part the page read already knows without running the program index', () => {
    const fresh = new TextFonts(doc);
    try {
      pageRuns(doc, 0, fresh);
      expect(fresh.partsById.has(r1Id)).toBe(true);
      const indexed = fresh.indexed;
      expect(glyphOutlines(fresh, r1Id, [1])[1]).not.toBe('');
      expect(fresh.fullyIndexed).toBe(false);
      expect(fresh.indexed).toBe(indexed);
      expect(fresh.loaded.size).toBe(0);
    } finally {
      fresh.destroy();
    }
  });
});
