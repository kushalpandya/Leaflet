// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  arrowHead,
  arrowHeadSegments,
  ELLIPSE_K,
  lineSegments,
  segmentsToPdf,
  segmentsToSvg,
  shapeSegments,
  snapAngle,
  THICKNESSES,
} from '../../src/engine/shapes';
import { lineObject } from './helpers';

const K = ELLIPSE_K;

describe('shapeSegments', () => {
  it('draws a rectangle as its box', () => {
    expect(shapeSegments({ kind: 'rectangle', width: 100, height: 50 })).toEqual([
      ['M', 0, 0],
      ['L', 100, 0],
      ['L', 100, 50],
      ['L', 0, 50],
      ['Z'],
    ]);
  });

  it('draws an ellipse as four cubic curves', () => {
    const s = shapeSegments({ kind: 'ellipse', width: 100, height: 50 });
    expect(s[0]).toEqual(['M', 100, 25]);
    expect(s).toHaveLength(6);
    const curves = s.slice(1, 5);
    for (const c of curves) expect(c[0]).toBe('C');
    expect(curves.map((c) => c.slice(-2))).toEqual([[50, 50], [0, 25], [50, 0], [100, 25]]);
    const first = curves[0] as ['C', number, number, number, number, number, number];
    expect(first[1]).toBeCloseTo(100);
    expect(first[2]).toBeCloseTo(25 + 25 * K);
    expect(first[3]).toBeCloseTo(50 + 50 * K);
    expect(first[4]).toBeCloseTo(50);
    expect(s[5]).toEqual(['Z']);
  });

  it('draws an isosceles triangle with its apex at the top centre', () => {
    expect(shapeSegments({ kind: 'triangle', width: 100, height: 50 })).toEqual([
      ['M', 50, 0],
      ['L', 100, 50],
      ['L', 0, 50],
      ['Z'],
    ]);
  });
});

describe('arrowHead', () => {
  it('is 3 times the thickness long, at least 6 pt', () => {
    const head = arrowHead(lineObject({ arrow: true, x1: 0, y1: 0, x2: 100, y2: 0, thickness: 2 }));
    expect(head.tip).toEqual([100, 0]);
    expect(head.base).toEqual([94, 0]);
    expect(head.left[0]).toBeCloseTo(94);
    expect(head.left[1]).toBeCloseTo(-3);
    expect(head.right[0]).toBeCloseTo(94);
    expect(head.right[1]).toBeCloseTo(3);
  });

  it('grows with the thickness and never takes more than half the line', () => {
    const long = arrowHead(lineObject({ arrow: true, x1: 0, y1: 0, x2: 100, y2: 0, thickness: 8 }));
    expect(long.base[0]).toBeCloseTo(100 - 24);
    const short = arrowHead(lineObject({ arrow: true, x1: 0, y1: 0, x2: 20, y2: 0, thickness: 8 }));
    expect(short.base[0]).toBeCloseTo(10);
    expect(short.left[1]).toBeCloseTo(-5);
  });

  it('follows the line\'s direction', () => {
    const head = arrowHead(lineObject({ arrow: true, x1: 10, y1: 10, x2: 10, y2: 110, thickness: 2 }));
    expect(head.tip).toEqual([10, 110]);
    expect(head.base[0]).toBeCloseTo(10);
    expect(head.base[1]).toBeCloseTo(104);
    // Heading down the page, the left of travel is +x.
    expect(head.left[0]).toBeCloseTo(13);
    expect(head.right[0]).toBeCloseTo(7);
  });

  it('survives a zero length line', () => {
    const head = arrowHead(lineObject({ arrow: true, x1: 5, y1: 5, x2: 5, y2: 5 }));
    for (const p of [head.tip, head.left, head.right, head.base]) expect(p.every(Number.isFinite)).toBe(true);
  });
});

describe('lineSegments', () => {
  it('is the whole line, or the shaft up to the head for an arrow', () => {
    expect(lineSegments(lineObject({ x1: 0, y1: 0, x2: 100, y2: 0 }))).toEqual([['M', 0, 0], ['L', 100, 0]]);
    const arrow = lineObject({ arrow: true, x1: 0, y1: 0, x2: 100, y2: 0 });
    expect(lineSegments(arrow)).toEqual([['M', 0, 0], ['L', 94, 0]]);
    expect(arrowHeadSegments(arrow)).toEqual([['M', 100, 0], ['L', 94, -3], ['L', 94, 3], ['Z']]);
  });
});

describe('segment writers', () => {
  const segments = shapeSegments({ kind: 'triangle', width: 100.123, height: 50 });
  it('writes PDF operators with two decimals', () => {
    expect(segmentsToPdf(segments)).toEqual(['50.06 0 m', '100.12 50 l', '0 50 l', 'h']);
    expect(segmentsToPdf([['C', 1, 2, 3, 4, 5.555, 6]])).toEqual(['1 2 3 4 5.56 6 c']);
  });
  it('writes an SVG path', () => {
    expect(segmentsToSvg(segments)).toBe('M50.06 0L100.12 50L0 50Z');
    expect(segmentsToSvg([['M', 0, 0], ['C', 1, 2, 3, 4, 5, 6]])).toBe('M0 0C1 2 3 4 5 6');
  });
  it('never writes negative zero', () => {
    expect(segmentsToPdf([['M', -0.001, 0]])).toEqual(['0 0 m']);
  });
});

describe('snapAngle', () => {
  it('moves the end to the nearest 45 degree direction, keeping the length', () => {
    const flat = snapAngle(0, 0, 10, 1);
    expect(flat.x2).toBeCloseTo(Math.hypot(10, 1));
    expect(flat.y2).toBeCloseTo(0);
    const diagonal = snapAngle(0, 0, 10, 9);
    const length = Math.hypot(10, 9);
    expect(diagonal.x2).toBeCloseTo(length / Math.SQRT2);
    expect(diagonal.y2).toBeCloseTo(length / Math.SQRT2);
  });

  it('works from any start and in every direction', () => {
    const up = snapAngle(100, 100, 101, 60);
    expect(up.x2).toBeCloseTo(100);
    expect(up.y2).toBeCloseTo(100 - Math.hypot(1, 40));
    const back = snapAngle(100, 100, 60, 99);
    expect(back.x2).toBeCloseTo(100 - Math.hypot(40, 1));
    expect(back.y2).toBeCloseTo(100);
  });

  it('leaves a zero length line alone', () => {
    expect(snapAngle(3, 4, 3, 4)).toEqual({ x2: 3, y2: 4 });
  });
});

it('offers the five thickness presets', () => {
  expect([...THICKNESSES]).toEqual([1, 2, 3, 5, 8]);
});
