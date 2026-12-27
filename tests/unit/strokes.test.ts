// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { penWidth } from '../../src/engine/ink';
import type { Stroke } from '../../src/engine/types';
import { MAX_POINTS, MAX_STROKES, inkPadding, normalizeStrokes } from '../../src/images/strokes';

/** A horizontal run of `n` points one pixel apart from (x0, y), pressure 0.5. */
const run = (n: number, x0 = 0, y = 0): Stroke => ({
  points: Array.from({ length: n }, (_, i): [number, number, number] => [x0 + i, y, 0.5]),
});

describe('normalizeStrokes', () => {
  it('crops to the ink padded by the largest pen width and keeps the aspect', () => {
    const raw: Stroke[] = [
      { points: [[10, 20, 0.5], [110, 45, 0.5], [210, 70, 0.5]] },
    ];
    const out = normalizeStrokes(raw)!;
    const p = inkPadding(200);
    expect(out.aspect).toBeCloseTo((200 + 2 * p) / (50 + 2 * p), 10);
    for (const s of out.strokes) for (const [x, y] of s.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
    // The padded box is the item: its width is what the pen is measured against, and the pen fits inside the padding.
    const width = 200 + 2 * p;
    expect(penWidth(Math.max(width, 50 + 2 * p), 1)).toBeLessThanOrEqual(p + 1e-9);
    // The first point sits one padding in from the left and the top.
    expect(out.strokes[0].points[0][0]).toBeCloseTo(p / width, 3);
    expect(out.strokes[0].points[0][1]).toBeCloseTo(p / (50 + 2 * p), 3);
  });

  it('pads a tall signature by its longer side, so the pen is no hairline', () => {
    const out = normalizeStrokes([{ points: [[0, 0, 0.5], [0, 100, 0.5], [0, 200, 0.5]] }])!;
    const p = inkPadding(200);
    expect(out.aspect).toBeCloseTo((0 + 2 * p) / (200 + 2 * p), 10);
    // The item's longer side is the height, and the pen (a fraction of it) fits in the padding.
    expect(penWidth(200 + 2 * p, 1)).toBeLessThanOrEqual(p + 1e-9);
  });

  it('rounds coordinates to 4 decimals and pressure to 2, so the worst case stays small', () => {
    const points = Array.from({ length: 20_000 }, (_, i): [number, number, number] => [i * 0.37 + Math.sin(i) * 3, 40 + Math.cos(i / 7) * 30, Math.abs(Math.sin(i / 11))]);
    // 100 strokes of 200 points: the most points the limits allow, in separate strokes.
    const strokes: Stroke[] = Array.from({ length: 100 }, (_, k) => ({ points: points.slice(k * 200, k * 200 + 200).map(([x, y, q]): [number, number, number] => [x + k * 3, y + k, q]) }));
    const out = normalizeStrokes(strokes)!;
    const decimals = (n: number) => (String(n).split('.')[1] ?? '').length;
    for (const s of out.strokes) {
      for (const [x, y, q] of s.points) {
        expect(decimals(x)).toBeLessThanOrEqual(4);
        expect(decimals(y)).toBeLessThanOrEqual(4);
        expect(decimals(q)).toBeLessThanOrEqual(2);
      }
    }
    // Even with every limit reached the strokes are a small part of a record (1,000,000 bytes) or a stash.
    const total = out.strokes.reduce((n, s) => n + s.points.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_POINTS);
    expect(JSON.stringify(out.strokes).length / total).toBeLessThan(26);
    expect(JSON.stringify(out.strokes).length).toBeLessThan(500_000);
  });

  it('keeps pressure, clamped to 0..1', () => {
    const out = normalizeStrokes([{ points: [[0, 0, 0.2], [10, 10, 7]] }])!;
    expect(out.strokes[0].points.map((pt) => pt[2])).toEqual([0.2, 1]);
  });

  it('is null with no point', () => {
    expect(normalizeStrokes([])).toBeNull();
    expect(normalizeStrokes([{ points: [] }])).toBeNull();
  });

  it('turns a single tap into a dot with a usable box', () => {
    const out = normalizeStrokes([{ points: [[50, 50, 0.5]] }])!;
    expect(out.aspect).toBeCloseTo(1, 10);
    expect(out.strokes[0].points[0][0]).toBeCloseTo(0.5, 3);
  });

  it('drops points closer than half a pixel to the one before', () => {
    const out = normalizeStrokes([{ points: [[0, 0, 0.5], [0.2, 0, 0.5], [0.4, 0, 0.5], [1, 0, 0.5], [1.2, 0, 0.5]] }])!;
    expect(out.strokes[0].points).toHaveLength(2);
  });

  it('caps strokes at 200, keeping the newest', () => {
    // The first 100 strokes are light (0.1), the rest heavy (0.9) and a quarter as wide: only the newest 200 are the heavy ones,
    // and the crop is theirs (3 px wide, 398 px tall) rather than the oldest 200's (a taller, wider mix).
    const raw = Array.from({ length: 300 }, (_, i): Stroke => ({
      points: Array.from({ length: 3 }, (_, j): [number, number, number] => [j * (i < 100 ? 4 : 1), i * 2, i < 100 ? 0.1 : 0.9]),
    }));
    const out = normalizeStrokes(raw)!;
    expect(out.strokes).toHaveLength(MAX_STROKES);
    for (const s of out.strokes) for (const pt of s.points) expect(pt[2]).toBeCloseTo(0.9, 10);
    const p = inkPadding(398);
    expect(out.aspect).toBeCloseTo((2 + 2 * p) / (398 + 2 * p), 10);
  });

  it('caps points at 20,000, thinning the oldest strokes first and keeping every stroke end', () => {
    const raw = [run(10_000, 0, 0), run(10_000, 0, 10), run(10_000, 0, 20)];
    const out = normalizeStrokes(raw)!;
    const total = out.strokes.reduce((n, s) => n + s.points.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_POINTS);
    expect(total).toBe(MAX_POINTS);
    expect(out.strokes).toHaveLength(3);
    // The newest stroke is untouched; the oldest gave up the points.
    expect(out.strokes[2].points).toHaveLength(10_000);
    expect(out.strokes[0].points.length).toBeLessThan(10_000);
    // Ends survive.
    const first = out.strokes[0].points;
    expect(first[0][0]).toBeLessThan(first[first.length - 1][0]);
  });
});
