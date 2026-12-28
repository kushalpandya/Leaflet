// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry for the pen and the highlighter: a drag's points become a pen object's box and unit
// square strokes, and an existing object's strokes become view-space points again so a new stroke
// can join them.
import { ITEM_MIN } from './geometry';
import { penRadius } from './ink';
import type { PenObject } from './types';

/** One stroke in page view space: `[x, y, pressure]` points. */
export type ViewStroke = [number, number, number][];

/** A group of strokes stops accepting more at this many strokes (the parse limit is `STROKES_MAX`)... */
export const JOIN_STROKES_MAX = 50;
/** ...or at this many points in all (the parse limit is `POINTS_MAX`). */
export const JOIN_POINTS_MAX = 5000;

/** Points closer than this (points) to the last one kept are dropped. */
const THIN_DISTANCE = 0.25;

/**
 * `points` without any that sit under 0.25 pt from the previous kept one (a hand that lingers reports
 * many points on one spot). The first and the last are always kept.
 */
export function thinStroke(points: ViewStroke): ViewStroke {
  if (points.length < 2) return points.slice();
  const out: ViewStroke = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(points[i][0] - last[0], points[i][1] - last[1]) >= THIN_DISTANCE) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * `points` evenly sampled down to at most `max` (the first and the last kept), for a stroke that is
 * still too long after thinning. Fewer points than `max` come back as they are.
 */
export function limitPoints(points: ViewStroke, max: number): ViewStroke {
  if (points.length <= max) return points;
  if (max < 2) return points.slice(0, Math.max(0, max));
  const out: ViewStroke = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round((i * (points.length - 1)) / (max - 1))]);
  return out;
}

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

/** The box around bounds padded by `pad`: each side at least `ITEM_MIN`, the bounds centred in it. */
function boxOf(minX: number, minY: number, maxX: number, maxY: number, pad: number) {
  const width = Math.max(ITEM_MIN, maxX - minX + 2 * pad);
  const height = Math.max(ITEM_MIN, maxY - minY + 2 * pad);
  return { x: (minX + maxX) / 2 - width / 2, y: (minY + maxY) / 2 - height / 2, width, height };
}

/**
 * The box and strokes of a pen object that draws `strokes`: the points' bounds padded by the largest
 * radius the style can give (so the pen never leaves the box), each side at least `ITEM_MIN` (the
 * points centred in it), the points mapped into the box's unit square (coordinates to 4 decimals,
 * pressure to 2).
 */
export function penGeometry(
  strokes: ViewStroke[],
  style: { thickness: number; highlighter: boolean },
): Pick<PenObject, 'x' | 'y' | 'width' | 'height' | 'strokes'> {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const { x, y, width, height } = boxOf(minX, minY, maxX, maxY, penRadius(style, 1));
  return {
    x,
    y,
    width,
    height,
    strokes: strokes.map((stroke) => ({
      points: stroke.map(([px, py, p]) => [round((px - x) / width, 4), round((py - y) / height, 4), round(p, 2)] as [number, number, number]),
    })),
  };
}

/** `o`'s strokes as view-space points: the inverse of `penGeometry` for an unrotated object. */
export function viewStrokes(o: PenObject): ViewStroke[] {
  return o.strokes.map((stroke) => stroke.points.map(([px, py, p]) => [o.x + px * o.width, o.y + py * o.height, p] as [number, number, number]));
}

/** How far (points) a regrown box may differ from the object's own and still count as the same box: the unit square's 4 decimals drift under 0.005 pt. */
const SAME_BOX = 0.01;

/**
 * `o`'s geometry with `stroke` (view space) added, as `penGeometry([...viewStrokes(o), stroke], style)` would
 * make it, but without rebuilding what is already there: when the new stroke lies inside the box the object
 * already has (the box `penGeometry` would make of all the points is the object's own, within `SAME_BOX`),
 * the box and every existing stroke are kept, the same arrays, and only the new stroke is mapped in. A stroke
 * that grows the box regrows everything.
 */
export function growPen(
  o: PenObject,
  stroke: ViewStroke,
  style: { thickness: number; highlighter: boolean },
): Pick<PenObject, 'x' | 'y' | 'width' | 'height' | 'strokes'> {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const take = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const s of o.strokes) for (const [px, py] of s.points) take(o.x + px * o.width, o.y + py * o.height);
  for (const [x, y] of stroke) take(x, y);
  const box = boxOf(minX, minY, maxX, maxY, penRadius(style, 1));
  if (
    Math.abs(box.x - o.x) > SAME_BOX ||
    Math.abs(box.y - o.y) > SAME_BOX ||
    Math.abs(box.width - o.width) > SAME_BOX ||
    Math.abs(box.height - o.height) > SAME_BOX
  ) {
    return penGeometry([...viewStrokes(o), stroke], style);
  }
  const { x, y, width, height } = o;
  const added = { points: stroke.map(([px, py, p]) => [round((px - x) / width, 4), round((py - y) / height, 4), round(p, 2)] as [number, number, number]) };
  return { x, y, width, height, strokes: [...o.strokes, added] };
}

/**
 * Whether a new stroke of `extra` points in `style` on `page` may join `o`: it is unrotated, on the
 * same page, of the same kind, colour and weight, and has room for one more stroke and `extra` more points.
 * A group stops at `JOIN_STROKES_MAX` strokes or `JOIN_POINTS_MAX` points (well under what a file may hold):
 * every join is a step that keeps the whole object in the undo history, so a long group costs more than it saves.
 */
export function canJoin(
  o: PenObject,
  style: { color: string; thickness: number; highlighter: boolean },
  page: number,
  extra: number,
): boolean {
  if (o.rotation !== 0 || o.page !== page) return false;
  if (o.highlighter !== style.highlighter || o.color !== style.color || o.thickness !== style.thickness) return false;
  const points = o.strokes.reduce((n, s) => n + s.points.length, 0);
  return o.strokes.length + 1 <= JOIN_STROKES_MAX && points + extra <= JOIN_POINTS_MAX;
}
