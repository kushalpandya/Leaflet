// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { canJoin, growPen, JOIN_POINTS_MAX, JOIN_STROKES_MAX, limitPoints, penGeometry, thinStroke, viewStrokes, type ViewStroke } from '../../src/engine/pen';
import { POINTS_MAX, STROKES_MAX } from '../../src/engine/objects';
import { EditModel } from '../../src/edit/model.svelte';
import type { PenObject } from '../../src/engine/types';
import { penObject } from './helpers';

const PEN = { thickness: 4, highlighter: false };

describe('penGeometry', () => {
  it('pads the points\' bounds by the largest radius and maps them into the unit square', () => {
    const g = penGeometry([[[100, 100, 0.5], [200, 150, 0.5]]], PEN);
    expect(g.x).toBe(100 - 3);
    expect(g.y).toBe(100 - 3);
    expect(g.width).toBe(106);
    expect(g.height).toBe(56);
    const [a, b] = g.strokes[0].points;
    expect(a).toEqual([Math.round((3 / 106) * 1e4) / 1e4, Math.round((3 / 56) * 1e4) / 1e4, 0.5]);
    expect(b).toEqual([Math.round((103 / 106) * 1e4) / 1e4, Math.round((53 / 56) * 1e4) / 1e4, 0.5]);
  });

  it('pads a highlighter by half its thickness (no pressure)', () => {
    const g = penGeometry([[[100, 100, 0.5], [200, 100, 0.5]]], { thickness: 12, highlighter: true });
    expect(g.x).toBe(94);
    expect(g.width).toBe(112);
    expect(g.height).toBe(12);
  });

  it('gives a one point stroke a 12 by 12 box centred on the point', () => {
    const g = penGeometry([[[50, 70, 0.5]]], { thickness: 1, highlighter: false });
    expect(g.width).toBe(12);
    expect(g.height).toBe(12);
    expect(g.x).toBe(44);
    expect(g.y).toBe(64);
    expect(g.strokes[0].points[0][0]).toBe(0.5);
    expect(g.strokes[0].points[0][1]).toBe(0.5);
  });

  it('rounds coordinates to 4 decimals and pressure to 2', () => {
    const g = penGeometry([[[10.123456, 20, 0.123456], [30, 20.987654, 0.987654]]], PEN);
    for (const [x, y, p] of g.strokes[0].points) {
      expect(x).toBe(Math.round(x * 1e4) / 1e4);
      expect(y).toBe(Math.round(y * 1e4) / 1e4);
      expect(p).toBe(Math.round(p * 100) / 100);
    }
  });

  it('keeps every stroke, in order', () => {
    const g = penGeometry([[[0, 0, 0.5], [10, 10, 0.5]], [[20, 0, 0.5], [30, 10, 0.5]]], PEN);
    expect(g.strokes).toHaveLength(2);
    expect(g.strokes[1].points[0][0]).toBeGreaterThan(g.strokes[0].points[1][0]);
  });
});

describe('viewStrokes', () => {
  it('returns the points penGeometry was given, within 0.01 pt', () => {
    const strokes: ViewStroke[] = [
      [[100, 100, 0.5], [200, 150, 0.9], [150, 180.25, 0.1]],
      [[40, 80, 0.5]],
    ];
    const o: PenObject = penObject({ ...penGeometry(strokes, PEN), ...PEN });
    const back = viewStrokes(o);
    expect(back).toHaveLength(2);
    strokes.forEach((stroke, i) =>
      stroke.forEach(([x, y, p], j) => {
        expect(Math.abs(back[i][j][0] - x)).toBeLessThan(0.01);
        expect(Math.abs(back[i][j][1] - y)).toBeLessThan(0.01);
        expect(Math.abs(back[i][j][2] - p)).toBeLessThan(0.006);
      }),
    );
  });
});

describe('thinStroke', () => {
  it('drops a point 0.1 pt from the previous kept one and keeps the first and the last', () => {
    expect(thinStroke([[0, 0, 0.5], [0.1, 0, 0.5], [10, 0, 0.5]])).toEqual([[0, 0, 0.5], [10, 0, 0.5]]);
  });

  it('keeps the last point even when it is close to the one before', () => {
    expect(thinStroke([[0, 0, 0.5], [5, 0, 0.5], [5.1, 0, 0.5]])).toEqual([[0, 0, 0.5], [5, 0, 0.5], [5.1, 0, 0.5]]);
  });

  it('measures from the previous kept point, not the previous one seen', () => {
    // Each step is 0.1: only every third reaches 0.25.
    const stroke: ViewStroke = Array.from({ length: 11 }, (_, i) => [i * 0.1, 0, 0.5]);
    const kept = thinStroke(stroke);
    expect(kept[0]).toEqual(stroke[0]);
    expect(kept[kept.length - 1]).toEqual(stroke[10]);
    expect(kept.length).toBeLessThan(6);
  });

  it('leaves a one point stroke alone, and a stroke of one repeated point as its first and last', () => {
    expect(thinStroke([[3, 4, 0.5]])).toEqual([[3, 4, 0.5]]);
    expect(thinStroke([[3, 4, 0.5], [3, 4, 0.5], [3, 4, 0.5]])).toEqual([[3, 4, 0.5], [3, 4, 0.5]]);
  });
});

describe('canJoin', () => {
  const style = { color: '#2A1E17', thickness: 2, highlighter: false };
  const o = penObject({ page: 0, rotation: 0, ...style, strokes: [{ points: [[0.5, 0.5, 0.5]] }] });

  it('joins a same page, colour, weight and kind object', () => {
    expect(canJoin(o, style, 0, 10)).toBe(true);
  });

  it('refuses a rotated object, another page, colour, weight or kind', () => {
    expect(canJoin({ ...o, rotation: 90 }, style, 0, 10)).toBe(false);
    expect(canJoin(o, style, 1, 10)).toBe(false);
    expect(canJoin(o, { ...style, color: '#B3261E' }, 0, 10)).toBe(false);
    expect(canJoin(o, { ...style, thickness: 3 }, 0, 10)).toBe(false);
    expect(canJoin(o, { ...style, highlighter: true }, 0, 10)).toBe(false);
  });

  it('refuses past the join limits, which are under what a file may hold', () => {
    expect(JOIN_STROKES_MAX).toBe(50);
    expect(JOIN_POINTS_MAX).toBe(5000);
    expect(JOIN_STROKES_MAX).toBeLessThan(STROKES_MAX);
    expect(JOIN_POINTS_MAX).toBeLessThan(POINTS_MAX);
    const point = [0.5, 0.5, 0.5] as [number, number, number];
    const full = { ...o, strokes: Array.from({ length: JOIN_STROKES_MAX }, () => ({ points: [point] })) };
    expect(canJoin(full, style, 0, 1)).toBe(false);
    const nearly = { ...o, strokes: Array.from({ length: JOIN_STROKES_MAX - 1 }, () => ({ points: [point] })) };
    expect(canJoin(nearly, style, 0, 1)).toBe(true);
    const heavy = { ...o, strokes: [{ points: Array.from({ length: JOIN_POINTS_MAX - 5 }, () => point) }] };
    expect(canJoin(heavy, style, 0, 5)).toBe(true);
    expect(canJoin(heavy, style, 0, 6)).toBe(false);
  });
});

describe('growPen', () => {
  const style = { color: '#2A1E17', thickness: 2, highlighter: false };
  const first: ViewStroke = [[100, 100, 0.5], [200, 150, 0.5]];
  const o = penObject({ ...penGeometry([first], PEN), ...PEN, color: style.color });

  it('keeps the box and the very same stroke arrays when the new stroke lies inside the box', () => {
    const inside: ViewStroke = [[120, 110, 0.5], [180, 140, 0.5]];
    const g = growPen(o, inside, PEN);
    expect([g.x, g.y, g.width, g.height]).toEqual([o.x, o.y, o.width, o.height]);
    expect(g.strokes).toHaveLength(2);
    expect(g.strokes[0]).toBe(o.strokes[0]);
    expect(g.strokes[1].points[0]).toEqual(penGeometry([first, inside], PEN).strokes[1].points[0]);
  });

  it('regrows the box, and every stroke, when the new stroke reaches outside it', () => {
    const outside: ViewStroke = [[100, 100, 0.5], [400, 300, 0.5]];
    const g = growPen(o, outside, PEN);
    const whole = penGeometry([...viewStrokes(o), outside], PEN);
    expect(g).toEqual(whole);
    expect(g.strokes[0]).not.toBe(o.strokes[0]);
    expect(g.width).toBeGreaterThan(o.width);
  });

  it('agrees with penGeometry on the points inside', () => {
    const inside: ViewStroke = [[150, 120, 0.7]];
    const g = growPen(o, inside, PEN);
    const whole = penGeometry([...viewStrokes(o), inside], PEN);
    expect(g.strokes[1]).toEqual(whole.strokes[1]);
  });

  it('keeps the old stroke arrays through the model too, so history does not copy every point of a group', () => {
    const model = new EditModel();
    const base = { ...o, id: 'g', page: 0 };
    expect(model.add(base)).toBe(true);
    const start = model.objects[0] as PenObject;
    const inside: ViewStroke = [[120, 110, 0.5], [180, 140, 0.5]];
    expect(model.update('g', growPen(start, inside, PEN), 'stroke:1')).toBe(true);
    const grown = model.objects[0] as PenObject;
    expect(grown.strokes).toHaveLength(2);
    expect(grown.strokes[0]).toBe(start.strokes[0]);
  });
});

describe('limitPoints', () => {
  const line = (n: number): ViewStroke => Array.from({ length: n }, (_, i) => [i, 0, 0.5]);

  it('leaves a stroke within the limit as it is', () => {
    const s = line(10);
    expect(limitPoints(s, 10)).toBe(s);
  });

  it('samples evenly down to the limit, keeping the first and the last', () => {
    const s = line(1001);
    const out = limitPoints(s, 101);
    expect(out).toHaveLength(101);
    expect(out[0]).toBe(s[0]);
    expect(out[100]).toBe(s[1000]);
    expect(out[50][0]).toBe(500);
  });

  it('brings a stroke over POINTS_MAX down to it, so it can be added', () => {
    expect(limitPoints(line(POINTS_MAX * 2 + 7), POINTS_MAX)).toHaveLength(POINTS_MAX);
  });
});
