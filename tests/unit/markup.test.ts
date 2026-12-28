// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { blends, HIGHLIGHT_COLOURS, HIGHLIGHTER_THICKNESSES, MARKUP_QUADS_MAX, markupPolygons, PEN_THICKNESSES, selectQuads, wordQuads } from '../../src/engine/markup';
import { pageText } from '../../src/engine/pagetext';
import type { PageText, Quad } from '../../src/engine/types';
import { commentObject, docOf, markupObject, penObject, shapeObject } from './helpers';

type Pt = [number, number];
const area = (poly: Pt[]) => {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return a;
};
const sorted = (poly: Pt[]) => poly.map(([x, y]) => `${Math.round(x * 1000) / 1000},${Math.round(y * 1000) / 1000}`).sort();

const QUAD: Quad = [10, 10, 110, 10, 10, 30, 110, 30];

describe('constants', () => {
  it('has the weights, colours and limit', () => {
    expect([...PEN_THICKNESSES]).toEqual([1, 2, 3, 5, 8]);
    expect([...HIGHLIGHTER_THICKNESSES]).toEqual([6, 9, 12, 18, 24]);
    expect([...HIGHLIGHT_COLOURS]).toEqual(['#FFE45C', '#A8E6A1', '#FFB3D9', '#9FD3FF', '#FFC27A']);
    expect(MARKUP_QUADS_MAX).toBe(1000);
  });
});

describe('markupPolygons', () => {
  it('fills a highlight quad as its four corners', () => {
    const polys = markupPolygons({ kind: 'highlight', quads: [QUAD] });
    expect(polys).toHaveLength(1);
    expect(sorted(polys[0])).toEqual(sorted([[10, 10], [110, 10], [10, 30], [110, 30]]));
  });

  it('winds overlapping quads the same way, whatever order MuPDF gave the corners', () => {
    const flipped: Quad = [110, 30, 10, 30, 110, 10, 10, 10];
    const polys = markupPolygons({ kind: 'highlight', quads: [QUAD, [60, 15, 160, 15, 60, 35, 160, 35], flipped] });
    expect(polys).toHaveLength(3);
    const signs = polys.map((p) => Math.sign(area(p)));
    expect(new Set(signs).size).toBe(1);
    expect(signs[0]).not.toBe(0);
  });

  it('draws an underline as a band 15% up from the bottom edge', () => {
    const [band] = markupPolygons({ kind: 'underline', quads: [QUAD] });
    expect(band).toHaveLength(4);
    // Centre y = 30 - 0.15 * 20 = 27, thickness 0.05 * 20 = 1.
    expect(sorted(band)).toEqual(sorted([[10, 26.5], [110, 26.5], [10, 27.5], [110, 27.5]]));
  });

  it('draws a strike-out as a band 40% up from the bottom edge', () => {
    const [band] = markupPolygons({ kind: 'strikeout', quads: [QUAD] });
    expect(sorted(band)).toEqual(sorted([[10, 21.5], [110, 21.5], [10, 22.5], [110, 22.5]]));
  });

  it('gives a short quad a band of at least half a point', () => {
    const quad: Quad = [0, 0, 50, 0, 0, 4, 50, 4];
    const [band] = markupPolygons({ kind: 'underline', quads: [quad] });
    const ys = band.map(([, y]) => y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.5, 9);
  });

  it('winds bands like highlights', () => {
    const a = markupPolygons({ kind: 'underline', quads: [QUAD, [0, 0, 5, 0, 0, 9, 5, 9]] });
    expect(new Set(a.map((p) => Math.sign(area(p)))).size).toBe(1);
  });

  it('follows a quad MuPDF turned a quarter', () => {
    // From rotated.pdf: the line runs down the page, its height across x.
    const quad: Quad = [745.8, 72, 745.8, 85.3, 712.8, 72, 712.8, 85.3];
    const [band] = markupPolygons({ kind: 'underline', quads: [quad] });
    // The band's long side runs along y (parallel to ll to lr), so its x values come in two pairs.
    const xs = [...new Set(band.map(([x]) => Math.round(x * 1000) / 1000))];
    expect(xs).toHaveLength(2);
    const ys = band.map(([, y]) => y);
    expect(Math.min(...ys)).toBeCloseTo(72, 6);
    expect(Math.max(...ys)).toBeCloseTo(85.3, 6);
    // Centre 15% of the 33 pt height from the bottom edge (x = 712.8) toward the top edge: 717.75.
    expect((xs[0] + xs[1]) / 2).toBeCloseTo(712.8 + 0.15 * 33, 6);
    expect(Math.abs(xs[0] - xs[1])).toBeCloseTo(0.05 * 33, 6);
  });
});

describe('blends', () => {
  it('is true for highlights and highlighters only', () => {
    expect(blends(markupObject())).toBe(true);
    expect(blends(markupObject({ kind: 'underline' }))).toBe(false);
    expect(blends(markupObject({ kind: 'strikeout' }))).toBe(false);
    expect(blends(penObject({ highlighter: true }))).toBe(true);
    expect(blends(penObject())).toBe(false);
    expect(blends(shapeObject())).toBe(false);
    expect(blends(commentObject())).toBe(false);
  });
});

describe('selecting page text', () => {
  const doc = docOf('markup.pdf');
  const text = pageText(doc, 0);
  doc.destroy();

  /** The quad of character `at` of line `line`. */
  const quadOf = (line: number, at: number) => text.lines[line].quads.slice(at * 8, at * 8 + 8);
  /** Where in line `line` the first `word` starts (its character index). */
  const startOf = (line: number, word: string) => text.lines[line].chars.join('').indexOf(word);
  /** The middle of character `at` of line `line`. */
  const middle = (line: number, at: number) => {
    const [ulx, uly, , , , , lrx, lry] = quadOf(line, at);
    return { x: (ulx + lrx) / 2, y: (uly + lry) / 2 };
  };
  const expectQuad = (actual: Quad, expected: number[]) => {
    expect(actual).toHaveLength(8);
    actual.forEach((n, i) => expect(Math.abs(n - expected[i]), `number ${i}`).toBeLessThanOrEqual(0.5));
  };
  /** A line's quad from its first character `a` to its last `b`: [ul of a, ur of b, ll of a, lr of b]. */
  const span = (line: number, a: number, b: number): number[] => {
    const first = quadOf(line, a);
    const last = quadOf(line, b);
    return [...first.slice(0, 2), ...last.slice(2, 4), ...first.slice(4, 6), ...last.slice(6, 8)];
  };

  it('marks a drag across two lines with one quad per line, from the first to the last character', () => {
    const quick = startOf(0, 'quick') + 2;
    const lazy = startOf(1, 'lazy') + 1;
    const quads = selectQuads(text, middle(0, quick), middle(1, lazy));
    expect(quads).toHaveLength(2);
    // Line 1 from `i` of quick to the last character of `jumps` (no trailing space to leave out here).
    expectQuad(quads[0], span(0, quick, text.lines[0].chars.length - 1));
    // Line 2 from the `o` of `over` to the `a` of `lazy`.
    expectQuad(quads[1], span(1, 0, lazy));
  });

  it('gives the same quads dragging backwards', () => {
    const a = middle(0, startOf(0, 'quick') + 2);
    const b = middle(1, startOf(1, 'lazy') + 1);
    expect(selectQuads(text, b, a)).toEqual(selectQuads(text, a, b));
  });

  it('marks three lines for a drag across all of them', () => {
    const quads = selectQuads(text, middle(0, 0), middle(2, text.lines[2].chars.length - 1));
    expect(quads).toHaveLength(3);
    expectQuad(quads[2], span(2, 0, text.lines[2].chars.length - 1));
  });

  it('leaves white space out at the ends of a line', () => {
    // From the space after `quick` to the space after `brown`: only `brown` is left.
    const space = startOf(0, 'quick') + 5;
    const after = startOf(0, 'brown') + 5;
    const quads = selectQuads(text, middle(0, space), middle(0, after));
    expect(quads).toHaveLength(1);
    const brown = startOf(0, 'brown');
    expectQuad(quads[0], span(0, brown, brown + 4));
  });

  it('marks a single character for a press that never moved', () => {
    const at = middle(0, 5);
    const quads = selectQuads(text, at, at);
    expect(quads).toHaveLength(1);
    expectQuad(quads[0], span(0, 5, 5));
  });

  it('takes the character nearest a point outside the text', () => {
    // Above and left of the whole page's text: the first character.
    const quads = selectQuads(text, { x: 5, y: 5 }, middle(0, 2));
    expect(quads).toHaveLength(1);
    expectQuad(quads[0], span(0, 0, 2));
  });

  it('marks nothing for a page with no characters', () => {
    const empty: PageText = { lines: [] };
    expect(selectQuads(empty, { x: 10, y: 10 }, { x: 100, y: 100 })).toEqual([]);
    expect(wordQuads(empty, { x: 10, y: 10 })).toEqual([]);
  });

  it('drops lines past the most quads', () => {
    const lines = Array.from({ length: MARKUP_QUADS_MAX + 5 }, (_, i) => ({
      chars: ['a'],
      quads: [0, i * 10, 5, i * 10, 0, i * 10 + 8, 5, i * 10 + 8],
    }));
    const quads = selectQuads({ lines }, { x: 1, y: 1 }, { x: 1, y: (MARKUP_QUADS_MAX + 4) * 10 + 4 });
    expect(quads).toHaveLength(MARKUP_QUADS_MAX);
  });

  it('gives the word under a point as one quad', () => {
    const brown = startOf(0, 'brown');
    const quads = wordQuads(text, middle(0, brown + 2));
    expect(quads).toHaveLength(1);
    expectQuad(quads[0], span(0, brown, brown + 4));
  });

  it('gives nothing for the space between words, or blank paper', () => {
    expect(wordQuads(text, middle(0, startOf(0, 'quick') + 5))).toEqual([]);
    expect(wordQuads(text, { x: 500, y: 700 })).toEqual([]);
  });
});
