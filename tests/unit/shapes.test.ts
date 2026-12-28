// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  arrowHead,
  bubbleSegments,
  BUBBLE_FILL,
  BUBBLE_LINE,
  BUBBLE_PAD,
  BUBBLE_RADIUS,
  COMMENT_WIDTH,
  TAIL_BASE,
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

describe('bubbleSegments', () => {
  const box = { x: 0, y: 0, width: 100, height: 40 };
  const kinds = (segs: ReturnType<typeof bubbleSegments>) => segs.map((s) => s[0]).join('');

  it('has its constants', () => {
    expect([BUBBLE_PAD, BUBBLE_RADIUS, TAIL_BASE, COMMENT_WIDTH, BUBBLE_FILL, BUBBLE_LINE]).toEqual([6, 4, 14, 160, '#FFF4C2', 1]);
  });

  it('is a rounded rectangle without a tail when the tip is inside or on the box', () => {
    for (const tip of [{ x: 50, y: 20 }, { x: 0, y: 0 }, { x: 100, y: 40 }, { x: 50, y: 40 }]) {
      const segs = bubbleSegments(box, tip);
      expect(segs[0]).toEqual(['M', 4, 0]);
      // Four corners, four straight edges, closed.
      expect(kinds(segs)).toBe('MLCLCLCLCZ');
      expect(segs.filter((s) => s[0] === 'C')).toHaveLength(4);
      expect(segs).toContainEqual(['L', 96, 0]);
      expect(segs).toContainEqual(['L', 100, 36]);
      expect(segs).toContainEqual(['L', 4, 40]);
      expect(segs).toContainEqual(['L', 0, 4]);
    }
  });

  it('draws the corners with the quarter circle control distance', () => {
    const c = bubbleSegments(box, { x: 50, y: 20 }).filter((s) => s[0] === 'C')[0];
    // From (96, 0) to (100, 4): controls 4 * K along each side.
    const k = 4 * ELLIPSE_K;
    expect(c).toEqual(['C', 96 + k, 0, 100, 4 - k, 100, 4]);
  });

  it('splices the tail into the bottom edge, walked right to left', () => {
    const segs = bubbleSegments(box, { x: 50, y: 80 });
    const at = segs.findIndex((s) => s[0] === 'L' && s[1] === 57 && s[2] === 40);
    expect(at).toBeGreaterThan(0);
    expect(segs[at + 1]).toEqual(['L', 50, 80]);
    expect(segs[at + 2]).toEqual(['L', 43, 40]);
    expect(segs[segs.length - 1]).toEqual(['Z']);
    expect(segs.filter((s) => s[0] === 'C')).toHaveLength(4);
  });

  it('puts the tail on the left edge centred on the tip, walked upward', () => {
    const segs = bubbleSegments(box, { x: -30, y: 20 });
    const at = segs.findIndex((s) => s[0] === 'L' && s[1] === 0 && s[2] === 27);
    expect(at).toBeGreaterThan(0);
    expect(segs[at + 1]).toEqual(['L', -30, 20]);
    expect(segs[at + 2]).toEqual(['L', 0, 13]);
  });

  it('puts the tail on the right edge, walked downward', () => {
    const segs = bubbleSegments(box, { x: 130, y: 20 });
    const at = segs.findIndex((s) => s[0] === 'L' && s[1] === 100 && s[2] === 13);
    expect(at).toBeGreaterThan(0);
    expect(segs[at + 1]).toEqual(['L', 130, 20]);
    expect(segs[at + 2]).toEqual(['L', 100, 27]);
  });

  it('uses the top edge for a far tip above and to the right, the base clamped between the corners', () => {
    const segs = bubbleSegments(box, { x: 200, y: -100 });
    const at = segs.findIndex((s) => s[0] === 'L' && s[1] === 82 && s[2] === 0);
    expect(at).toBeGreaterThan(0);
    expect(segs[at + 1]).toEqual(['L', 200, -100]);
    expect(segs[at + 2]).toEqual(['L', 96, 0]);
  });

  it('prefers the top or bottom edge when the tip is equally far either way', () => {
    const segs = bubbleSegments(box, { x: 140, y: 80 });
    expect(segs.some((s) => s[0] === 'L' && s[1] === 140 && s[2] === 80)).toBe(true);
    // A bottom edge tail: its base points sit on y = 40.
    expect(segs.filter((s) => s[0] === 'L' && s[2] === 40)).toHaveLength(3);
  });

  it('has no tail when the edge is too short for a base', () => {
    const tiny = { x: 0, y: 0, width: 8, height: 8 };
    const segs = bubbleSegments(tiny, { x: 4, y: 50 });
    expect(kinds(segs)).toBe('MLCLCLCLCZ');
  });

  it('narrows the base to fit a short edge', () => {
    const narrow = { x: 0, y: 0, width: 16, height: 40 };
    const segs = bubbleSegments(narrow, { x: 8, y: 80 });
    // The edge between the corners is 8 long.
    expect(segs).toContainEqual(['L', 12, 40]);
    expect(segs).toContainEqual(['L', 4, 40]);
    expect(segs).toContainEqual(['L', 8, 80]);
  });
});
