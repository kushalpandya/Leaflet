// SPDX-License-Identifier: AGPL-3.0-only
// Page layout for the viewer: where each page sits, which pages are on screen, and zoom steps.
import { MAX_PIXELS, type PageSize } from '../engine/types';

/** What layout needs of a page: its size as shown. */
type Size = Pick<PageSize, 'width' | 'height'>;

/** A page's box in the scroll container, in CSS pixels. */
export type PageBox = { index: number; top: number; left: number; width: number; height: number };

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
/** The zoom menu's presets, a subset of the steps. */
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** The space around every page in the viewer, in CSS pixels: above the first page it is all the scroll content has. */
export const PAGE_GAP = 16;

/** Stacks pages top to bottom with `gap` around them, centred in the container (or `gap` from the left when wider). */
export function layoutPages(pages: Size[], zoom: number, containerWidth: number, gap = 16): PageBox[] {
  const boxes: PageBox[] = [];
  let top = gap;
  pages.forEach((page, index) => {
    const width = page.width * zoom;
    const height = page.height * zoom;
    const left = Math.max(gap, (containerWidth - width) / 2);
    boxes.push({ index, top, left, width, height });
    top += height + gap;
  });
  return boxes;
}

/** The index of the first page whose bottom is below `scrollTop` (`boxes.length` when none). Boxes are sorted by top, so this is a binary search. */
function firstEndingBelow(boxes: PageBox[], scrollTop: number): number {
  let lo = 0;
  let hi = boxes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (boxes[mid].top + boxes[mid].height > scrollTop) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Indexes of pages overlapping the viewport, plus `overscan` pages either side. */
export function visiblePages(boxes: PageBox[], scrollTop: number, viewportHeight: number, overscan = 1): number[] {
  const bottom = scrollTop + viewportHeight;
  let first = -1;
  let last = -1;
  for (let i = firstEndingBelow(boxes, scrollTop); i < boxes.length && boxes[i].top < bottom; i++) {
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0) return [];
  const result: number[] = [];
  for (let i = Math.max(0, first - overscan); i <= Math.min(boxes.length - 1, last + overscan); i++) result.push(i);
  return result;
}

/** The first page still showing at `scrollTop`: the page someone is reading. 0 when there are none. */
export function topPage(boxes: PageBox[], scrollTop: number): number {
  return Math.min(firstEndingBelow(boxes, scrollTop), Math.max(0, boxes.length - 1));
}

/** The scroll position that puts page `index` at the top, with half a gap above it (0 for the first page). */
export function pageScrollTop(boxes: PageBox[], index: number, gap: number): number {
  if (boxes.length === 0) return 0;
  const i = Math.min(Math.max(0, index), boxes.length - 1);
  return i === 0 ? 0 : boxes[i].top - gap / 2;
}

/** The zoom at which `page` fills the container width, leaving `margin` on each side. */
export function fitWidthZoom(page: Size, containerWidth: number, margin = 16): number {
  if (page.width <= 0) return 1;
  return clampZoom((containerWidth - 2 * margin) / page.width);
}

/** The next zoom step above `zoom`. */
export function zoomInStep(zoom: number): number {
  return ZOOM_STEPS.find((s) => s > zoom + 1e-6) ?? ZOOM_MAX;
}

/** The next zoom step below `zoom`. */
export function zoomOutStep(zoom: number): number {
  return [...ZOOM_STEPS].reverse().find((s) => s < zoom - 1e-6) ?? ZOOM_MIN;
}

/**
 * Which wanted keys to request now. `wanted` is in priority order; requests already in flight
 * (wanted or not) use up the `max` slots, so the engine's queue never grows past `max`.
 * Keys in `failed` are skipped so a page that can't render isn't retried in a loop.
 */
export function nextRequests<K>(
  wanted: readonly K[],
  inFlight: { has(k: K): boolean; readonly size: number },
  cached: { has(k: K): boolean },
  max: number,
  failed: { has(k: K): boolean } = new Set<K>(),
): K[] {
  const free = max - inFlight.size;
  const result: K[] = [];
  for (const k of wanted) {
    if (result.length >= free) break;
    if (!inFlight.has(k) && !cached.has(k) && !failed.has(k)) result.push(k);
  }
  return result;
}

/** A point on a page, as fractions of the page's width and height. */
export type Anchor = { index: number; fx: number; fy: number };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The page point under content coordinates (x, y), using the nearest page when the point is in a gap. */
export function anchorAt(boxes: PageBox[], x: number, y: number): Anchor | null {
  if (boxes.length === 0) return null;
  let best = boxes[0];
  let bestDistance = Infinity;
  for (const box of boxes) {
    const distance = y < box.top ? box.top - y : y > box.top + box.height ? y - box.top - box.height : 0;
    if (distance < bestDistance) {
      best = box;
      bestDistance = distance;
    }
    if (box.top > y) break;
  }
  return {
    index: best.index,
    fx: best.width > 0 ? clamp01((x - best.left) / best.width) : 0,
    fy: best.height > 0 ? clamp01((y - best.top) / best.height) : 0,
  };
}

/** Content coordinates of an anchor in a (possibly re-zoomed) layout. */
export function anchorPoint(boxes: PageBox[], anchor: Anchor): { x: number; y: number } {
  const box = boxes[anchor.index];
  if (!box) return { x: 0, y: 0 };
  return { x: box.left + anchor.fx * box.width, y: box.top + anchor.fy * box.height };
}

/**
 * Memory the viewer may spend on page pixels: cached bitmaps plus the canvases showing them.
 * Safari on iPhone kills or blanks the page well before desktop browsers do.
 */
export const RENDER_BUDGET_BYTES = 150 * 1024 * 1024;

/**
 * The bitmap cache's share. Every on-screen canvas holds a copy of a cached bitmap's pixels, so
 * canvases never use more than the cache does, and half the budget covers both.
 */
export const CACHE_BYTES = RENDER_BUDGET_BYTES / 2;

/** Largest page iPhone and iPad render: about 24 MB of pixels, so a few pages fit the budget. */
const TOUCH_APPLE_MAX_PIXELS = 6_000_000;
/** Highest device pixel ratio iPhone and iPad render at; 3x pages cost more than they show. */
const TOUCH_APPLE_MAX_RATIO = 2;

/** The pixel ratio to render at and the most pixels one page may use, for this device. */
export function renderLimits(touchApple: boolean, devicePixelRatio: number): { pixelRatio: number; maxPixels: number } {
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  if (touchApple) return { pixelRatio: Math.min(ratio, TOUCH_APPLE_MAX_RATIO), maxPixels: TOUCH_APPLE_MAX_PIXELS };
  return { pixelRatio: ratio, maxPixels: MAX_PIXELS };
}

/**
 * An upper bound on the RGBA bytes of `page` rendered at `scale`: the engine rounds the page out
 * to whole pixels (at most one extra row and column) and never exceeds `maxPixels`.
 */
export function estimateBytes(page: Size, scale: number, maxPixels: number): number {
  const pixels = (Math.ceil(page.width * scale) + 1) * (Math.ceil(page.height * scale) + 1);
  return Math.min(pixels, maxPixels) * 4;
}

/**
 * The longest prefix of `wanted` (in priority order) with at most `maxCount` keys whose `bytes`
 * add up to at most `maxBytes`. The first key is always kept so something can render.
 */
export function fitBudget<K>(wanted: readonly K[], bytes: (k: K) => number, maxCount: number, maxBytes: number): K[] {
  const result: K[] = [];
  let total = 0;
  for (const k of wanted) {
    if (result.length >= maxCount) break;
    total += bytes(k);
    if (result.length > 0 && total > maxBytes) break;
    result.push(k);
  }
  return result;
}

/** The visible window of the scroll container, in CSS pixels of its content. */
export type ScrollView = { top: number; left: number; width: number; height: number };

/**
 * Where a new item goes: the centre, in the page's view space points, of the visible part of the
 * page with the largest visible area. `scale` is CSS pixels per point. Null when no page is on screen.
 */
export function placementPoint(boxes: PageBox[], scroll: ScrollView, scale: number): { page: number; x: number; y: number } | null {
  let best: { page: number; x: number; y: number } | null = null;
  let bestArea = 0;
  for (const box of boxes) {
    const x0 = Math.max(box.left, scroll.left);
    const x1 = Math.min(box.left + box.width, scroll.left + scroll.width);
    const y0 = Math.max(box.top, scroll.top);
    const y1 = Math.min(box.top + box.height, scroll.top + scroll.height);
    const area = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    if (area > bestArea) {
      bestArea = area;
      best = { page: box.index, x: ((x0 + x1) / 2 - box.left) / scale, y: ((y0 + y1) / 2 - box.top) / scale };
    }
  }
  return best;
}
