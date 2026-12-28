// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { clampLine, dragLine } from '../../src/engine/geometry';
import { LINE_MIN } from '../../src/engine/shapes';
import type { LineObject } from '../../src/engine/types';

const PAGE = { width: 612, height: 792 };
const line = (x1: number, y1: number, x2: number, y2: number): LineObject => ({
  type: 'line',
  id: 'l',
  page: 0,
  arrow: false,
  x1,
  y1,
  x2,
  y2,
  stroke: '#B3261E',
  thickness: 2,
});
const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('clampLine', () => {
  it('moves both ends the same amount when one is past the edge', () => {
    const r = clampLine(line(432, 300, 632, 300), PAGE);
    near(r.x1, 412);
    near(r.x2, 612);
    expect(r.y1).toBe(300);
    expect(r.y2).toBe(300);
  });

  it('works on every edge', () => {
    const top = clampLine(line(100, -20, 200, 30), PAGE);
    near(top.y1, 0);
    near(top.y2, 50);
    expect(top.x1).toBe(100);
    const left = clampLine(line(-10, 100, 90, 100), PAGE);
    near(left.x1, 0);
    near(left.x2, 100);
    const bottom = clampLine(line(100, 700, 100, 812), PAGE);
    near(bottom.y2, 792);
    near(bottom.y1, 680);
  });

  it('keeps the length and the angle', () => {
    const o = line(500, 700, 700, 900);
    const r = clampLine(o, PAGE);
    near(Math.hypot(r.x2 - r.x1, r.y2 - r.y1), Math.hypot(200, 200));
    near(r.x2 - r.x1, 200);
    near(r.y2 - r.y1, 200);
  });

  it('centres a line longer than the page on that axis', () => {
    const r = clampLine(line(-100, 100, 800, 100), PAGE);
    near((r.x1 + r.x2) / 2, 306);
    near(r.x2 - r.x1, 900);
  });

  it('leaves a line that is on the page alone', () => {
    expect(clampLine(line(10, 20, 110, 220), PAGE)).toEqual({ x1: 10, y1: 20, x2: 110, y2: 220 });
  });
});

describe('dragLine', () => {
  it('is the line between the points', () => {
    expect(dragLine(100, 100, 200, 140, false, PAGE)).toEqual({ x1: 100, y1: 100, x2: 200, y2: 140 });
  });

  it('snaps to 45 degrees with Shift, length kept', () => {
    const r = dragLine(100, 100, 200, 110, true, PAGE)!;
    near(r.y2, 100);
    near(r.x2, 100 + Math.hypot(100, 10));
    const d = dragLine(100, 100, 190, 120, true, PAGE)!;
    near(d.y2, 100);
    near(d.x2, 100 + Math.hypot(90, 20));
  });

  it('ends on the page edge, the angle kept', () => {
    const r = dragLine(500, 400, 900, 800, false, PAGE)!;
    near(r.x2, 612);
    near(r.y2, 512);
    const s = dragLine(500, 400, 900, 410, true, PAGE)!;
    near(s.y2, 400);
    near(s.x2, 612);
  });

  it('is null under the minimum length', () => {
    expect(dragLine(100, 100, 100 + LINE_MIN - 1, 100, false, PAGE)).toBeNull();
    expect(dragLine(100, 100, 100, 100, false, PAGE)).toBeNull();
    expect(dragLine(100, 100, 100 + LINE_MIN, 100, false, PAGE)).not.toBeNull();
  });
});
