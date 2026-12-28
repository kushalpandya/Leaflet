// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { blends, HIGHLIGHT_COLOURS, HIGHLIGHTER_THICKNESSES, MARKUP_QUADS_MAX, markupPolygons, PEN_THICKNESSES } from '../../src/engine/markup';
import type { Quad } from '../../src/engine/types';
import { commentObject, markupObject, penObject, shapeObject } from './helpers';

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
