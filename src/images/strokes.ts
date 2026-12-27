// SPDX-License-Identifier: AGPL-3.0-only
// What the signature pad drew (points in pad pixels) as an ink object's strokes: cropped to the ink,
// in the item's unit square, within the limits `parseObject` accepts. Pure.
import { penWidth } from '../engine/ink';
import type { Stroke } from '../engine/types';

/** Most strokes and points in all an ink object may have (the limits `parseObject` enforces). */
export const MAX_STROKES = 200;
export const MAX_POINTS = 20_000;
/** Points closer than this, in pad pixels, to the one before are dropped. */
const MIN_STEP = 0.5;
/** The least margin around the ink, in pad pixels, so a dot or a straight line still has a box. */
const MIN_PADDING = 2;

/**
 * The margin around ink whose longer side is `inkLength` pad pixels: the largest pen width, which is a
 * fraction of the item's longer side, and the item is the ink plus that margin on each side. Solved for
 * the margin: `p = penWidth(inkLength + 2p, 1)`. Never under `MIN_PADDING`.
 */
export function inkPadding(inkLength: number): number {
  const k = penWidth(1, 1);
  return Math.max(MIN_PADDING, (k * inkLength) / (1 - 2 * k));
}

/** `points` with each one closer than `MIN_STEP` to the last kept one removed (the first always stays). */
function spaced(points: Stroke['points']): Stroke['points'] {
  const out: Stroke['points'] = [];
  for (const pt of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= MIN_STEP) out.push(pt);
  }
  return out;
}

/** `points` reduced to `keep` of them, evenly spread, first and last included (`keep` at least 2, under the length). */
function thinned(points: Stroke['points'], keep: number): Stroke['points'] {
  return Array.from({ length: keep }, (_, i) => points[Math.round((i * (points.length - 1)) / (keep - 1))]);
}

/**
 * The pad's strokes as an ink object's: dropped points that sit on the one before, at most 200
 * strokes (the newest) and 20,000 points (the oldest strokes lose theirs first, evenly, keeping
 * their ends), then mapped into the unit square of the ink's bounds padded by `inkPadding` (rounded
 * to 4 decimals, pressure to 2), so the item is exactly that box. `aspect` is its width over its height, and `box` that box in pad pixels
 * (what the pad paints through, so the pen is as wide there as on the page). Null when there is no point.
 */
export function normalizeStrokes(
  raw: Stroke[],
): { strokes: Stroke[]; aspect: number; box: { x: number; y: number; width: number; height: number } } | null {
  let strokes = raw.map((s) => ({ points: spaced(s.points) })).filter((s) => s.points.length > 0);
  if (strokes.length === 0) return null;
  strokes = strokes.slice(-MAX_STROKES);

  let excess = strokes.reduce((n, s) => n + s.points.length, 0) - MAX_POINTS;
  if (excess > 0) {
    strokes = strokes.map((s) => {
      const take = Math.min(excess, Math.max(0, s.points.length - 2));
      if (take === 0) return s;
      excess -= take;
      return { points: thinned(s.points, s.points.length - take) };
    });
  }

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes) {
    for (const [x, y] of s.points) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  const p = inkPadding(Math.max(x1 - x0, y1 - y0));
  const width = x1 - x0 + 2 * p;
  const height = y1 - y0 + 2 * p;
  // Rounded (4 decimals, a hundredth of a pixel on a 100 px item; pressure 2), so the worst case of
  // 20,000 points stays a few hundred KB as JSON: well inside the record and the localStorage stash.
  const unit = (n: number, decimals = 4) => Math.round(Math.min(1, Math.max(0, n)) * 10 ** decimals) / 10 ** decimals;
  return {
    strokes: strokes.map((s) => ({
      points: s.points.map(([x, y, pressure]): [number, number, number] => [
        unit((x - x0 + p) / width),
        unit((y - y0 + p) / height),
        unit(pressure, 2),
      ]),
    })),
    aspect: width / height,
    box: { x: x0 - p, y: y0 - p, width, height },
  };
}
