// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { INK_COLOURS, inkOutlines, outlinePath, penOutlines, penRadius, penWidth, strokeOutlines } from '../../src/engine/ink';
import { inkObject, penObject } from './helpers';

type Poly = [number, number][];

/** Nonzero winding number of `p` in `poly`. */
function winding(poly: Poly, [px, py]: [number, number]): number {
  let w = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    const cross = (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0);
    if (y0 <= py) {
      if (y1 > py && cross > 0) w++;
    } else if (y1 <= py && cross < 0) w--;
  }
  return w;
}
const covered = (polys: Poly[], p: [number, number]) => polys.reduce((n, poly) => n + winding(poly, p), 0) !== 0;

describe('penWidth', () => {
  it('is a fraction of the width, scaled by pressure', () => {
    expect(penWidth(144, 0.5)).toBeCloseTo(0.008 * 144, 12);
    expect(penWidth(144, 1)).toBeCloseTo(0.008 * 144 * 1.5, 12);
  });
});

describe('a tall item', () => {
  /** Horizontal extent of the polygons. */
  const spanX = (polys: Poly[]) => {
    const xs = polys.flat().map(([x]) => x);
    return Math.max(...xs) - Math.min(...xs);
  };
  const spanY = (polys: Poly[]) => {
    const ys = polys.flat().map(([, y]) => y);
    return Math.max(...ys) - Math.min(...ys);
  };

  it('has a pen as wide as a wide item of the same longer side', () => {
    const line = (pts: [number, number, number][]) => [{ points: pts }];
    // A vertical stroke in a 10 by 100 item: its line is as thick as a horizontal one in a 100 by 10 item.
    const tall = inkOutlines({ strokes: line([[0.5, 0.1, 0.5], [0.5, 0.9, 0.5]]), width: 10, height: 100 });
    const wide = inkOutlines({ strokes: line([[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]]), width: 100, height: 10 });
    expect(spanX(tall)).toBeCloseTo(penWidth(100, 0.5), 1);
    expect(spanY(wide)).toBeCloseTo(penWidth(100, 0.5), 1);
    // Not the hairline a pen scaled by the 10 pt width would be.
    expect(spanX(tall)).toBeGreaterThan(penWidth(10, 0.5) * 5);
  });

  it('leaves wide items on the width formula', () => {
    const wide = inkOutlines({ strokes: [{ points: [[0.1, 0.5, 1], [0.9, 0.5, 1]] }], width: 144, height: 48 });
    expect(spanY(wide)).toBeCloseTo(penWidth(144, 1), 1);
  });
});

describe('INK_COLOURS', () => {
  it('lists roast, black and blue', () => {
    expect([...INK_COLOURS]).toEqual(['#2A1E17', '#000000', '#1F4E8C']);
  });
});

describe('inkOutlines', () => {
  const item = { width: 144, height: 48 };

  it('covers a stroke and stays within half the pen width of it', () => {
    const polys = inkOutlines({ ...item, strokes: [{ points: [[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]] }] });
    const half = penWidth(144, 0.5) / 2;
    expect(covered(polys, [0.5 * 144, 0.5 * 48])).toBe(true);
    expect(covered(polys, [0.5 * 144, 0.5 * 48 + half * 0.9])).toBe(true);
    expect(covered(polys, [0.5 * 144, 0.5 * 48 + half * 1.1])).toBe(false);
    const x0 = 0.1 * 144;
    const x1 = 0.9 * 144;
    for (const poly of polys) {
      for (const [x, y] of poly) {
        const nx = Math.min(Math.max(x, x0), x1);
        expect(Math.hypot(x - nx, y - 24)).toBeLessThanOrEqual(half + 1e-6);
      }
    }
    // Round ends: covered just past the end, not beyond the radius.
    expect(covered(polys, [x0 - half * 0.9, 24])).toBe(true);
    expect(covered(polys, [x0 - half * 1.1, 24])).toBe(false);
  });

  it('makes a dot from a single point', () => {
    const polys = inkOutlines({ ...item, strokes: [{ points: [[0.5, 0.5, 0.5]] }] });
    expect(polys).toHaveLength(1);
    expect(covered(polys, [72, 24])).toBe(true);
    expect(covered(polys, [72 + penWidth(144, 0.5), 24])).toBe(false);
  });

  it('is empty without strokes', () => {
    expect(inkOutlines({ ...item, strokes: [] })).toEqual([]);
  });

  it('is thicker where the pressure is higher', () => {
    const polys = inkOutlines({ ...item, strokes: [{ points: [[0.1, 0.5, 1], [0.9, 0.5, 1]] }] });
    const half = penWidth(144, 1) / 2;
    expect(covered(polys, [72, 24 + half * 0.9])).toBe(true);
  });

  it('follows a curve through its points, smoothed', () => {
    const points: [number, number, number][] = [[0.1, 0.2, 0.5], [0.3, 0.8, 0.5], [0.5, 0.2, 0.5], [0.7, 0.8, 0.5]];
    const polys = inkOutlines({ ...item, strokes: [{ points }] });
    for (const [x, y] of points) expect(covered(polys, [x * 144, y * 48])).toBe(true);
  });
});

describe('inkOutlines joints and thinning', () => {
  const big = { width: 400, height: 400 };
  const r = penWidth(400, 0.5) / 2;
  const circles = (polys: Poly[]) => polys.filter((p) => p.length === 12);

  it('puts a round joint where the stroke turns sharply', () => {
    const turned = inkOutlines({ ...big, strokes: [{ points: [[0.1, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.9, 0.5]] }] });
    const straight = inkOutlines({ ...big, strokes: [{ points: [[0.1, 0.5, 0.5], [0.5, 0.5, 0.5], [0.9, 0.5, 0.5]] }] });
    // The two ends, and at least the corner (smoothing may round it over a few samples, each turning sharply).
    expect(circles(turned).length).toBeGreaterThan(2);
    expect(circles(straight)).toHaveLength(2);
    const corner = circles(turned).find((poly) => {
      const cx = poly.reduce((n, [x]) => n + x, 0) / poly.length;
      const cy = poly.reduce((n, [, y]) => n + y, 0) / poly.length;
      return Math.hypot(cx - 200, cy - 200) < 1e-6;
    });
    expect(corner).toBeDefined();
  });

  it('leaves no gap wider than a fifth of the radius along a gentle chain', () => {
    // Points on a circle 0.15 rad apart: each joint turns less than the 0.2 that earns a round cap.
    const points: [number, number, number][] = [];
    for (let i = 0; i < 12; i++) {
      const a = i * 0.15;
      points.push([0.5 + 0.3 * Math.cos(a), 0.5 + 0.3 * Math.sin(a), 0.5]);
    }
    const polys = inkOutlines({ ...big, strokes: [{ points }] });
    // Only the two ends are round: no cap was needed anywhere in between.
    expect(circles(polys)).toHaveLength(2);
    for (const [x, y] of points.slice(1, -1)) {
      const [cx, cy] = [x * 400, y * 400];
      // Walk a circle just inside the pen's edge around the joint; the stretches it leaves uncovered stay short.
      const steps = 720;
      let run = 0;
      let longest = 0;
      for (let k = 0; k < steps * 2; k++) {
        const a = (k / steps) * Math.PI * 2;
        if (covered(polys, [cx + 0.99 * r * Math.cos(a), cy + 0.99 * r * Math.sin(a)])) run = 0;
        else longest = Math.max(longest, ++run);
      }
      expect((longest / steps) * Math.PI * 2 * r).toBeLessThanOrEqual(0.2 * r + 1e-6);
    }
  });

  it('drops points crowded closer than the pen radius, but keeps the first and the last', () => {
    // 200 points within a hundredth of a point, then one far away and one almost on top of it.
    const crowd: [number, number, number][] = Array.from({ length: 200 }, (_, i) => [0.1 + i * 1e-6, 0.5, 0.5]);
    const points: [number, number, number][] = [...crowd, [0.9, 0.5, 0.5], [0.9 + 1e-5, 0.5, 0.5]];
    const polys = inkOutlines({ ...big, strokes: [{ points }] });
    expect(polys.length).toBeLessThan(20);
    const x0 = 0.1 * 400;
    const x1 = (0.9 + 1e-5) * 400;
    // Round ends at the very first and the very last point.
    expect(covered(polys, [x0 - r * 0.9, 200])).toBe(true);
    expect(covered(polys, [x0 - r * 1.1, 200])).toBe(false);
    expect(covered(polys, [x1 + r * 0.9, 200])).toBe(true);
    expect(covered(polys, [x1 + r * 1.1, 200])).toBe(false);
  });
});

describe('outlinePath', () => {
  it('writes move, line and close for each polygon', () => {
    const d = outlinePath([
      [[0, 0], [10, 0], [10, 5]],
      [[1, 1], [2, 1], [2, 2]],
    ]);
    expect(d.startsWith('M')).toBe(true);
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d.match(/Z/g)).toHaveLength(2);
    expect(d.trim().endsWith('Z')).toBe(true);
    expect(d).toContain('L');
  });

  it('is empty for no polygons', () => {
    expect(outlinePath([])).toBe('');
  });
});

describe('strokeOutlines and the pen', () => {
  it('inkOutlines is strokeOutlines with the ink radius', () => {
    const o = inkObject();
    const expected = strokeOutlines(o.strokes, o.width, o.height, (p) => penWidth(Math.max(o.width, o.height), p) / 2);
    expect(inkOutlines(o)).toEqual(expected);
  });

  it('a one point pen stroke is a 12 sided circle of the pen radius', () => {
    const at = (pressure: number, highlighter = false) =>
      penOutlines(penObject({ thickness: 4, highlighter, strokes: [{ points: [[0.5, 0.5, pressure]] }] }));
    const check = (polys: [number, number][][], r: number) => {
      expect(polys).toHaveLength(1);
      expect(polys[0]).toHaveLength(12);
      for (const [x, y] of polys[0]) expect(Math.hypot(x - 50, y - 20)).toBeCloseTo(r, 9);
    };
    check(at(0.5), 2);
    check(at(1), 3);
    // A highlighter ignores pressure.
    check(at(0.1, true), 2);
    check(at(1, true), 2);
  });

  it('penRadius follows the pen and highlighter rules', () => {
    expect(penRadius({ thickness: 4, highlighter: false }, 0.5)).toBe(2);
    expect(penRadius({ thickness: 4, highlighter: false }, 0)).toBe(1);
    expect(penRadius({ thickness: 12, highlighter: true }, 0.9)).toBe(6);
  });
});
