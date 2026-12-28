// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry for shapes and lines: the path of each as segments, written as an SVG path for
// the overlay and as PDF operators for a save, so the two draw the same outline.
import type { LineObject, ShapeKind } from './types';

/** The line weights the editor offers, in points. Stored files may carry any weight from `THICKNESS_MIN` to `THICKNESS_MAX`. */
export const THICKNESSES = [1, 2, 3, 5, 8] as const;
export const THICKNESS_MIN = 0.25;
export const THICKNESS_MAX = 72;
/** The shortest line or arrow, in points between its ends. */
export const LINE_MIN = 6;
/** Mitre joins fall back to a bevel past this ratio of mitre length to line width (screen's `stroke-miterlimit` and the PDF's `M`). */
export const MITER_LIMIT = 4;
/** Control point distance, as a fraction of the radius, for a cubic Bézier quarter of a circle or ellipse. */
export const ELLIPSE_K = 0.5522847498;

/** One path step: move, line, cubic curve (two controls, then the end) or close. */
export type Segment =
  | ['M', number, number]
  | ['L', number, number]
  | ['C', number, number, number, number, number, number]
  | ['Z'];

/** The outline of a shape's centreline in its own unrotated points, origin at the top-left (as `inkOutlines`). */
export function shapeSegments({ kind, width: w, height: h }: { kind: ShapeKind; width: number; height: number }): Segment[] {
  if (kind === 'triangle') return [['M', w / 2, 0], ['L', w, h], ['L', 0, h], ['Z']];
  if (kind === 'rectangle') return [['M', 0, 0], ['L', w, 0], ['L', w, h], ['L', 0, h], ['Z']];
  const [rx, ry] = [w / 2, h / 2];
  const [kx, ky] = [rx * ELLIPSE_K, ry * ELLIPSE_K];
  return [
    ['M', w, ry],
    ['C', w, ry + ky, rx + kx, h, rx, h],
    ['C', rx - kx, h, 0, ry + ky, 0, ry],
    ['C', 0, ry - ky, rx - kx, 0, rx, 0],
    ['C', rx + kx, 0, w, ry - ky, w, ry],
    ['Z'],
  ];
}

type Point = [number, number];
type Ends = Pick<LineObject, 'x1' | 'y1' | 'x2' | 'y2'>;

/** The line's length and the unit vector from its first end to its second (along x for a zero length line). */
function direction({ x1, y1, x2, y2 }: Ends): { length: number; dx: number; dy: number } {
  const length = Math.hypot(x2 - x1, y2 - y1);
  return length === 0 ? { length, dx: 1, dy: 0 } : { length, dx: (x2 - x1) / length, dy: (y2 - y1) / length };
}

/**
 * An arrow's head in view space: its `tip` at the line's second end, `left` and `right` corners of
 * its base (left as seen heading to the tip, on a page with y down) and `base`, the middle of that
 * base, where the shaft ends. The head is `max(6, 3 * thickness)` long and as wide, but never more
 * than half the line.
 */
export function arrowHead(o: Pick<LineObject, 'x1' | 'y1' | 'x2' | 'y2' | 'thickness'>): { tip: Point; left: Point; right: Point; base: Point } {
  const { length, dx, dy } = direction(o);
  const h = Math.min(Math.max(6, 3 * o.thickness), 0.5 * length);
  const base: Point = [o.x2 - dx * h, o.y2 - dy * h];
  return {
    tip: [o.x2, o.y2],
    left: [base[0] + (dy * h) / 2, base[1] - (dx * h) / 2],
    right: [base[0] - (dy * h) / 2, base[1] + (dx * h) / 2],
    base,
  };
}

/** The stroked part of a line in view space: its whole length, or for an arrow only up to the head. */
export function lineSegments(o: LineObject): Segment[] {
  const end = o.arrow ? arrowHead(o).base : ([o.x2, o.y2] as Point);
  return [['M', o.x1, o.y1], ['L', end[0], end[1]]];
}

/** An arrow's head as a closed triangle in view space, to be filled. */
export function arrowHeadSegments(o: LineObject): Segment[] {
  const { tip, left, right } = arrowHead(o);
  return [['M', tip[0], tip[1]], ['L', left[0], left[1]], ['L', right[0], right[1]], ['Z']];
}

/** `n` to 2 decimals, never negative zero. */
function n2(n: number): string {
  const r = Math.round(n * 100) / 100;
  return r === 0 ? '0' : String(r);
}

const coords = (s: Segment): string => s.slice(1).map((v) => n2(v as number)).join(' ');

/** An SVG path's `d`. */
export function segmentsToSvg(segments: Segment[]): string {
  return segments.map((s) => (s[0] === 'Z' ? 'Z' : s[0] + coords(s))).join('');
}

/** PDF path operators, one per segment (`m l c h`). */
export function segmentsToPdf(segments: Segment[]): string[] {
  return segments.map((s) => (s[0] === 'Z' ? 'h' : `${coords(s)} ${s[0] === 'M' ? 'm' : s[0] === 'L' ? 'l' : 'c'}`));
}

/** The end `(x2, y2)` moved to the nearest of the eight 45 degree directions from `(x1, y1)`, length kept. */
export function snapAngle(x1: number, y1: number, x2: number, y2: number): { x2: number; y2: number } {
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length === 0) return { x2, y2 };
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(y2 - y1, x2 - x1) / step) * step;
  return { x2: x1 + length * Math.cos(angle), y2: y1 + length * Math.sin(angle) };
}
