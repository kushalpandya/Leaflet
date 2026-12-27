// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry for items (images and ink): the screen overlay and the engine both use it, so a
// saved item sits where it was shown. View space: points from the page's top-left, y down.
import type { ItemObject } from './types';

/** `[a, b, c, d, e, f]` as MuPDF's: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [number, number, number, number, number, number];
type Box = Pick<ItemObject, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
type Bounds = { x0: number; y0: number; x1: number; y1: number };
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** The least length of an item's shorter side, in points. */
export const ITEM_MIN = 12;
/** The longest side, in pixels, of a picture the editor stores (a full page at 300 dpi), and of one read back from a saved file. */
export const IMAGE_MAX_SIDE = 2400;

/** `deg` brought into [0, 360). */
export function normalizeRotation(deg: number): number {
  const r = deg % 360;
  const n = r < 0 ? r + 360 : r;
  return n === 360 ? 0 : n + 0; // + 0 turns -0 into 0
}

/** `deg` rounded to the nearest multiple of `step`, in [0, 360). */
export function snapRotation(deg: number, step = 15): number {
  return normalizeRotation(Math.round(deg / step) * step);
}

const rad = (deg: number) => (normalizeRotation(deg) * Math.PI) / 180;

/** Maps the unit square (0 to 1, y down) to view space: scaled to the item's size, rotated clockwise about its centre. */
export function itemMatrix(o: Box): Matrix {
  const cos = Math.cos(rad(o.rotation));
  const sin = Math.sin(rad(o.rotation));
  const cx = o.x + o.width / 2;
  const cy = o.y + o.height / 2;
  return [
    o.width * cos,
    o.width * sin,
    -o.height * sin,
    o.height * cos,
    cx - (o.width * cos) / 2 + (o.height * sin) / 2,
    cy - (o.width * sin) / 2 - (o.height * cos) / 2,
  ];
}

/** The box around the rotated item, in view space. */
export function rotatedBounds(o: Box): Bounds {
  const m = itemMatrix(o);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    xs.push(m[0] * u + m[2] * v + m[4]);
    ys.push(m[1] * u + m[3] * v + m[5]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Where along one axis the bounds `lo..hi` must shift to lie within `0..size`; centred when they can't fit. */
function shift(lo: number, hi: number, size: number): number {
  if (hi - lo > size) return size / 2 - (lo + hi) / 2;
  if (lo < 0) return -lo;
  if (hi > size) return size - hi;
  return 0;
}

/** The item's `x, y` moved the least that keeps its rotated bounds on the page; an axis it can't fit on is centred. */
export function clampItem(o: Box, page: { width: number; height: number }): { x: number; y: number } {
  const b = rotatedBounds(o);
  return { x: o.x + shift(b.x0, b.x1, page.width), y: o.y + shift(b.y0, b.y1, page.height) };
}

/**
 * `width, height` with the shorter side exactly `ITEM_MIN` when it is not above it (floating point
 * can leave it a few ULPs under), the other side following the aspect ratio of `aw, ah`.
 */
function withMinimum(width: number, height: number, aw: number, ah: number): { width: number; height: number } {
  if (Math.min(width, height) > ITEM_MIN) return { width, height };
  return aw <= ah ? { width: ITEM_MIN, height: (ITEM_MIN * ah) / aw } : { width: (ITEM_MIN * aw) / ah, height: ITEM_MIN };
}

/**
 * A `width` by `height` picture sized to be placed: its aspect ratio kept, scaled down (never up) to
 * fit within `maxWidth` by `maxHeight`, then, when the shorter side would be under `ITEM_MIN`,
 * enlarged until it is exactly `ITEM_MIN` (the longer side may then pass the maximum).
 */
export function fitItemSize(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return withMinimum(width * scale, height * scale, width, height);
}

/**
 * The item's box after dragging `corner` by `dx, dy` (view space). The aspect ratio stays, the
 * opposite corner stays where it is (in view space, so also when rotated), and the shorter side
 * is at least `ITEM_MIN`. The new scale follows whichever axis the corner moved further along.
 */
export function resizeFromCorner(
  o: Box,
  corner: Corner,
  dx: number,
  dy: number,
): Pick<ItemObject, 'x' | 'y' | 'width' | 'height'> {
  const cos = Math.cos(rad(o.rotation));
  const sin = Math.sin(rad(o.rotation));
  // The drag in the item's own (unrotated) axes.
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const sx = corner === 'ne' || corner === 'se' ? 1 : -1;
  const sy = corner === 'sw' || corner === 'se' ? 1 : -1;
  const want = Math.max((o.width + sx * lx) / o.width, (o.height + sy * ly) / o.height);
  const scale = Math.max(want, ITEM_MIN / Math.min(o.width, o.height));
  const { width, height } = withMinimum(o.width * scale, o.height * scale, o.width, o.height);
  // The opposite corner, relative to the centre, before and after, turned into view space.
  const cx = o.x + o.width / 2;
  const cy = o.y + o.height / 2;
  const turn = (px: number, py: number): [number, number] => [px * cos - py * sin, px * sin + py * cos];
  const [ax, ay] = turn((-sx * o.width) / 2, (-sy * o.height) / 2);
  const [bx, by] = turn((-sx * width) / 2, (-sy * height) / 2);
  const ncx = cx + ax - bx;
  const ncy = cy + ay - by;
  return { x: ncx - width / 2, y: ncy - height / 2, width, height };
}
