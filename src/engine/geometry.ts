// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry shared by the screen overlay and the engine, so a saved object sits where it was shown: item
// matrices, resizing, clamping to the page, drag boxes and lines, redaction boxes, comment bubbles. View space:
// points from the page's top-left, y down.
import { LINE_MIN, snapAngle } from './shapes';
import type { ItemObject, LineObject } from './types';

/** `[a, b, c, d, e, f]` as MuPDF's: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [number, number, number, number, number, number];
type Box = Pick<ItemObject, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
/** A rectangle in page view space: `x0, y0` the top-left, `x1, y1` the bottom-right. */
export type Bounds = { x0: number; y0: number; x1: number; y1: number };
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** The least length of an item's shorter side, in points. */
export const ITEM_MIN = 12;
/** The smallest side of a redaction or whiteout box, in points. */
export const REDACT_MIN = 4;
/** What a Redact is filled with unless the user chooses another colour. */
export const REDACT_FILL = '#000000';
/** What a Whiteout is always filled with. */
export const WHITEOUT_FILL = '#FFFFFF';
/** The size of a box placed with a click or tap, in points: about one line of body text. */
export const REDACT_PLACED = { width: 96, height: 16 };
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
 * The item's box after dragging `corner` by `dx, dy` (view space). The opposite corner stays where it
 * is (in view space, so also when rotated) and each side is at least `ITEM_MIN`. With `lock` (the
 * default) the aspect ratio stays and the new scale follows whichever axis the corner moved further
 * along; without it each side follows the drag along its own axis.
 */
export function resizeFromCorner(
  o: Box,
  corner: Corner,
  dx: number,
  dy: number,
  lock = true,
): Pick<ItemObject, 'x' | 'y' | 'width' | 'height'> {
  const cos = Math.cos(rad(o.rotation));
  const sin = Math.sin(rad(o.rotation));
  // The drag in the item's own (unrotated) axes.
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  const sx = corner === 'ne' || corner === 'se' ? 1 : -1;
  const sy = corner === 'sw' || corner === 'se' ? 1 : -1;
  let width: number;
  let height: number;
  if (lock) {
    const want = Math.max((o.width + sx * lx) / o.width, (o.height + sy * ly) / o.height);
    const scale = Math.max(want, ITEM_MIN / Math.min(o.width, o.height));
    ({ width, height } = withMinimum(o.width * scale, o.height * scale, o.width, o.height));
  } else {
    width = Math.max(ITEM_MIN, o.width + sx * lx);
    height = Math.max(ITEM_MIN, o.height + sy * ly);
  }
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

type Page = { width: number; height: number };
const within = (v: number, max: number) => Math.max(0, Math.min(v, max));

/**
 * The box a drag from `(x1, y1)` to `(x2, y2)` draws, kept on the page (the pointer past an edge stops
 * there), square when `square` (as large as the longer side, still from the press point). Null when a side
 * would be under `min` (`ITEM_MIN` unless given): such a drag counts as a click.
 */
export function dragBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  square: boolean,
  page: Page,
  min = ITEM_MIN,
): Pick<ItemObject, 'x' | 'y' | 'width' | 'height'> | null {
  const ax = within(x1, page.width);
  const ay = within(y1, page.height);
  const sx = x2 < ax ? -1 : 1;
  const sy = y2 < ay ? -1 : 1;
  let w = Math.abs(within(x2, page.width) - ax);
  let h = Math.abs(within(y2, page.height) - ay);
  if (square) {
    const room = Math.min(sx < 0 ? ax : page.width - ax, sy < 0 ? ay : page.height - ay);
    const side = Math.min(Math.max(Math.abs(x2 - ax), Math.abs(y2 - ay)), room);
    w = h = side;
  }
  if (w < min || h < min) return null;
  return { x: sx < 0 ? ax - w : ax, y: sy < 0 ? ay - h : ay, width: w, height: h };
}

type Ends = Pick<LineObject, 'x1' | 'y1' | 'x2' | 'y2'>;

/**
 * The line's ends shifted the least that puts both on the page: its length and angle stay. An axis the
 * line is too long for is centred.
 */
export function clampLine(o: Ends, page: Page): Ends {
  const dx = shift(Math.min(o.x1, o.x2), Math.max(o.x1, o.x2), page.width);
  const dy = shift(Math.min(o.y1, o.y2), Math.max(o.y1, o.y2), page.height);
  return { x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy };
}

/**
 * The line a drag from `(x1, y1)` to `(x2, y2)` draws: the end snapped to 45 degrees when `snap`, and
 * shortened (the angle kept) where it would pass the page's edge. Null when it is under `LINE_MIN` long:
 * such a drag counts as a click.
 */
export function dragLine(x1: number, y1: number, x2: number, y2: number, snap: boolean, page: Page): Ends | null {
  const ax = within(x1, page.width);
  const ay = within(y1, page.height);
  const end = snap ? snapAngle(ax, ay, x2, y2) : { x2, y2 };
  const dx = end.x2 - ax;
  const dy = end.y2 - ay;
  // The share of the way to the pointer that stays on the page.
  const fit = (d: number, at: number, max: number) => (d > 0 ? (max - at) / d : d < 0 ? -at / d : Infinity);
  const k = Math.min(1, fit(dx, ax, page.width), fit(dy, ay, page.height));
  const length = Math.hypot(dx, dy) * k;
  if (!(length >= LINE_MIN)) return null;
  return { x1: ax, y1: ay, x2: ax + dx * k, y2: ay + dy * k };
}

type RedactBox = { x: number; y: number; width: number; height: number };

/** A redaction or whiteout's `x, y` moved the least that keeps it on the page; an axis it can't fit on is centred. */
export function clampBox(o: RedactBox, page: Page): { x: number; y: number } {
  return clampItem({ ...o, rotation: 0 }, page);
}

/**
 * A redaction or whiteout's box after dragging `corner` by `dx, dy` (view space): the opposite corner stays,
 * the dragged one moves freely but stays on the page, each side is at least `min` and the box never flips.
 */
export function resizeBox(o: RedactBox, corner: Corner, dx: number, dy: number, min: number, page: Page): RedactBox {
  const west = corner === 'nw' || corner === 'sw';
  const north = corner === 'nw' || corner === 'ne';
  // The fixed edge, and the dragged edge kept on the page and at least `min` away from it on its own side.
  const axis = (fixed: number, moved: number, before: boolean, size: number): [number, number] => {
    const at = before ? Math.min(Math.max(0, moved), fixed - min) : Math.max(Math.min(size, moved), fixed + min);
    return before ? [at, fixed] : [fixed, at];
  };
  const [x0, x1] = axis(west ? o.x + o.width : o.x, (west ? o.x : o.x + o.width) + dx, west, page.width);
  const [y0, y1] = axis(north ? o.y + o.height : o.y, (north ? o.y : o.y + o.height) + dy, north, page.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** How far a comment's bubble sits from its tail's tip, in points, on each axis. */
export const BUBBLE_GAP = 12;

/**
 * Where a new comment's bubble goes (its top-left) for a tail tip at `tip`: the bubble's bottom-left corner
 * 12 pt right of and 12 pt above the tip; when that passes the page's top, its top-left corner 12 pt below the tip
 * instead; when it passes the right edge, its right edge 12 pt left of the tip; finally clamped onto the page
 * (the left and top edges win for a bubble larger than the page).
 */
export function placeBubble(tip: { x: number; y: number }, size: { width: number; height: number }, page: Page): { x: number; y: number } {
  let x = tip.x + BUBBLE_GAP;
  let y = tip.y - BUBBLE_GAP - size.height;
  if (y < 0) y = tip.y + BUBBLE_GAP;
  if (x + size.width > page.width) x = tip.x - BUBBLE_GAP - size.width;
  return { x: Math.max(0, Math.min(x, page.width - size.width)), y: Math.max(0, Math.min(y, page.height - size.height)) };
}
