// SPDX-License-Identifier: AGPL-3.0-only
// Ink outlines: one pure function turns an ink object's strokes into filled polygons, so the
// screen (an SVG path) and the saved PDF (path operators) draw the same shape.
import type { InkObject, PenObject, Stroke } from './types';

/** The pen colours: roast (default), black and blue. */
export const INK_COLOURS = ['#2A1E17', '#000000', '#1F4E8C'] as const;

/**
 * Pen width in points at a point of a stroke: a fraction of `width`, thicker with pressure (0.5 when not a pen).
 * `inkOutlines` passes the item's longer side, which is its width for any signature wider than tall.
 */
export function penWidth(width: number, pressure: number): number {
  return 0.008 * width * (0.5 + pressure);
}

export type Pt = [number, number];
type Sample = { x: number; y: number; r: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** Sides of the polygon that stands for a round end or joint. */
const CIRCLE_SIDES = 12;

/** A closed polygon, counter-clockwise on a y-up page, so every polygon has the same winding and nonzero fill unions them. */
export function oriented(poly: Pt[]): Pt[] {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  return area < 0 ? poly.reverse() : poly;
}

function circle({ x, y, r }: Sample): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < CIRCLE_SIDES; i++) {
    const a = (i / CIRCLE_SIDES) * Math.PI * 2;
    out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
  }
  return out;
}

/** Catmull-Rom between `p1` and `p2` at `t`, for pairs of coordinates and the radius. */
function spline(p0: Sample, p1: Sample, p2: Sample, p3: Sample, t: number): Sample {
  const f = (a: number, b: number, c: number, d: number) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  return { x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y), r: Math.max(0, f(p0.r, p1.r, p2.r, p3.r)) };
}

/** The stroke's points smoothed into a denser path through all of them, in item-local points. */
function smooth(samples: Sample[]): Sample[] {
  if (samples.length < 3) return samples;
  const out: Sample[] = [samples[0]];
  for (let i = 0; i < samples.length - 1; i++) {
    const p1 = samples[i];
    const p2 = samples[i + 1];
    const p0 = samples[i - 1] ?? p1;
    const p3 = samples[i + 2] ?? p2;
    const gap = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = Math.min(6, Math.max(1, Math.ceil(gap / Math.max(0.5, p1.r * 2))));
    for (let s = 1; s < steps; s++) out.push(spline(p0, p1, p2, p3, s / steps));
    out.push(p2);
  }
  return out;
}

/** The turn at `b` between the directions `a` to `b` and `b` to `c`, in radians (0 for a straight line). */
function turn(a: Sample, b: Sample, c: Sample): number {
  const d = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
  return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
}

/** Joints turning less than this (about 11 degrees) leave a gap too small to see, so they get no round cap. */
const JOINT_TURN = 0.2;

/**
 * The samples with any that sit closer than the pen's radius to the one before dropped (a pen that
 * lingers reports many points on one spot), always keeping the first and the last.
 */
function thin(samples: Sample[]): Sample[] {
  if (samples.length < 3) return samples;
  const out: Sample[] = [samples[0]];
  for (let i = 1; i < samples.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(samples[i].x - last.x, samples[i].y - last.y) >= Math.max(0.3, last.r)) out.push(samples[i]);
  }
  out.push(samples[samples.length - 1]);
  return out;
}

/**
 * Filled polygons for `strokes`, in the item's own points (0..width, 0..height): nonzero fill,
 * round ends and sharp joints (a polygon for each, one quad per segment, all wound the same way),
 * smoothed through the points. `radius` gives the pen's radius in points at a pressure (0 to 1).
 * Gentle joints get no cap of their own: their wedge-shaped gap is under a fifth of the pen's
 * radius. A single point is a dot. The output stays small, since a signature can have 20,000
 * points: points closer together than the pen's radius are dropped, and a segment is only
 * subdivided when it is longer than the pen is wide.
 */
export function strokeOutlines(strokes: Stroke[], width: number, height: number, radius: (pressure: number) => number): Pt[][] {
  const polys: Pt[][] = [];
  for (const stroke of strokes) {
    const raw: Sample[] = stroke.points.map(([x, y, p]) => ({
      x: clamp01(x) * width,
      y: clamp01(y) * height,
      r: radius(clamp01(p)),
    }));
    if (raw.length === 0) continue;
    const path = smooth(thin(raw));
    path.forEach((s, i) => {
      const end = i === 0 || i === path.length - 1;
      if (end || turn(path[i - 1], s, path[i + 1]) > JOINT_TURN) polys.push(oriented(circle(s)));
    });
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i];
      const b = path[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1e-9) continue;
      const nx = -(b.y - a.y) / len;
      const ny = (b.x - a.x) / len;
      polys.push(
        oriented([
          [a.x + nx * a.r, a.y + ny * a.r],
          [b.x + nx * b.r, b.y + ny * b.r],
          [b.x - nx * b.r, b.y - ny * b.r],
          [a.x - nx * a.r, a.y - ny * a.r],
        ]),
      );
    }
  }
  return polys;
}

/**
 * Ink's outlines: a pen whose width is a fixed fraction of the item's longer side, so resizing the
 * item scales it like a picture.
 */
export function inkOutlines(o: Pick<InkObject, 'strokes' | 'width' | 'height'>): Pt[][] {
  const longer = Math.max(o.width, o.height);
  return strokeOutlines(o.strokes, o.width, o.height, (p) => penWidth(longer, p) / 2);
}

/**
 * The radius of a pen or highlighter stroke in points at `pressure`: a pen's follows pressure (a
 * mouse's 0.5 is exactly `thickness`), a highlighter's is constant. It never depends on the item's size.
 */
export function penRadius(o: Pick<PenObject, 'thickness' | 'highlighter'>, pressure: number): number {
  return o.highlighter ? o.thickness / 2 : (o.thickness * (0.5 + pressure)) / 2;
}

/** A pen or highlighter object's outlines, in item points: `strokeOutlines` with `penRadius`. */
export function penOutlines(o: Pick<PenObject, 'strokes' | 'width' | 'height' | 'thickness' | 'highlighter'>): Pt[][] {
  return strokeOutlines(o.strokes, o.width, o.height, (p) => penRadius(o, p));
}

/** The polygons as an SVG path (`M`, `L`, `Z`), coordinates to two decimals. */
export function outlinePath(polys: Pt[][]): string {
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return polys
    .filter((poly) => poly.length > 0)
    .map((poly) => poly.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${n(x)} ${n(y)}`).join(' ') + ' Z')
    .join(' ');
}
