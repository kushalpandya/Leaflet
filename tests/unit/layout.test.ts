// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import {
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEPS,
  CACHE_BYTES,
  RENDER_BUDGET_BYTES,
  anchorAt,
  estimateBytes,
  fitBudget,
  renderLimits,
  anchorPoint,
  clampZoom,
  fitWidthZoom,
  layoutPages,
  nextRequests,
  pageScrollTop,
  placementPoint,
  topPage,
  visiblePages,
  zoomInStep,
  zoomOutStep,
} from '../../src/viewer/layout';

test('layoutPages stacks pages with a gap and centres them', () => {
  const b = layoutPages([{ width: 100, height: 200 }, { width: 50, height: 100 }], 1, 300);
  expect(b).toEqual([
    { index: 0, top: 16, left: 100, width: 100, height: 200 },
    { index: 1, top: 232, left: 125, width: 50, height: 100 }]);
});

test('layoutPages scales by zoom and keeps wide pages clear of the left edge', () => {
  const b = layoutPages([{ width: 100, height: 50 }], 2, 100);
  expect(b).toEqual([{ index: 0, top: 16, left: 16, width: 200, height: 100 }]);
});

test('visiblePages returns on-screen pages plus overscan', () => {
  const b = layoutPages(Array(10).fill({ width: 100, height: 100 }), 1, 100);
  expect(visiblePages(b, 0, 150)).toEqual([0, 1, 2]);       // 0,1 visible, 2 overscan
  expect(visiblePages(b, 500, 150)).toEqual([3, 4, 5, 6]);
});

test('visiblePages handles no pages and scrolling past the end', () => {
  expect(visiblePages([], 0, 100)).toEqual([]);
  const b = layoutPages(Array(3).fill({ width: 100, height: 100 }), 1, 100);
  expect(visiblePages(b, 10_000, 100)).toEqual([]);
});

test('fitWidthZoom fits page width minus margins', () => {
  expect(fitWidthZoom({ width: 595, height: 842 }, 627)).toBeCloseTo(1);
});

test('fitWidthZoom stays within the zoom range', () => {
  expect(fitWidthZoom({ width: 595, height: 842 }, 10)).toBe(ZOOM_MIN);
  expect(fitWidthZoom({ width: 10, height: 10 }, 10_000)).toBe(ZOOM_MAX);
});

test('zoom steps move to the next step in each direction', () => {
  expect(ZOOM_STEPS).toEqual([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]);
  expect(zoomInStep(1)).toBe(1.25);
  expect(zoomInStep(1.1)).toBe(1.25);
  expect(zoomInStep(4)).toBe(4);
  expect(zoomOutStep(1)).toBe(0.75);
  expect(zoomOutStep(1.1)).toBe(1);
  expect(zoomOutStep(0.25)).toBe(0.25);
});

test('anchorAt and anchorPoint keep a point on the page fixed across zoom', () => {
  const pages = Array(3).fill({ width: 100, height: 100 });
  const before = layoutPages(pages, 1, 300);
  // A point 25% across and 50% down page 1.
  const anchor = anchorAt(before, before[1].left + 25, before[1].top + 50);
  expect(anchor).toEqual({ index: 1, fx: 0.25, fy: 0.5 });
  const after = layoutPages(pages, 2, 300);
  expect(anchorPoint(after, anchor!)).toEqual({ x: after[1].left + 50, y: after[1].top + 100 });
});

test('anchorAt picks the nearest page for a point in a gap', () => {
  const b = layoutPages(Array(3).fill({ width: 100, height: 100 }), 1, 300);
  expect(anchorAt(b, 0, 0)).toEqual({ index: 0, fx: 0, fy: 0 });
  expect(anchorAt(b, 150, 120)).toEqual({ index: 0, fx: 0.5, fy: 1 });
  expect(anchorAt(b, 150, 128)).toEqual({ index: 1, fx: 0.5, fy: 0 });
  expect(anchorAt([], 0, 0)).toBeNull();
});

test('nextRequests fills free request slots in priority order', () => {
  const none = new Set<string>();
  expect(nextRequests(['a', 'b', 'c'], none, none, 2)).toEqual(['a', 'b']);
  expect(nextRequests(['a', 'b', 'c'], new Set(['a']), none, 2)).toEqual(['b']);
  expect(nextRequests(['a', 'b', 'c'], none, new Set(['a', 'b']), 2)).toEqual(['c']);
  // In-flight requests for pages no longer wanted still occupy a slot.
  expect(nextRequests(['a', 'b'], new Set(['x', 'y']), none, 2)).toEqual([]);
  expect(nextRequests(['a', 'b'], new Set(['x', 'y', 'z']), none, 2)).toEqual([]);
});

test('nextRequests does not re-request a key that failed', () => {
  const none = new Set<string>();
  expect(nextRequests(['a', 'b', 'c'], none, none, 2, new Set(['a']))).toEqual(['b', 'c']);
  expect(nextRequests(['a'], none, none, 2, new Set(['a']))).toEqual([]);
});

test('clampZoom keeps zoom between the limits', () => {
  expect(clampZoom(0.1)).toBe(ZOOM_MIN);
  expect(clampZoom(9)).toBe(ZOOM_MAX);
  expect(clampZoom(1.3)).toBe(1.3);
});

test('the bitmap cache gets half the render budget, since each on-screen canvas copies a cached bitmap', () => {
  expect(RENDER_BUDGET_BYTES).toBe(150 * 1024 * 1024);
  expect(CACHE_BYTES * 2).toBeLessThanOrEqual(RENDER_BUDGET_BYTES);
});

test('renderLimits caps pixel ratio and page pixels on touch Apple devices only', () => {
  expect(renderLimits(true, 3)).toEqual({ pixelRatio: 2, maxPixels: 6_000_000 });
  expect(renderLimits(true, 1)).toEqual({ pixelRatio: 1, maxPixels: 6_000_000 });
  expect(renderLimits(false, 3)).toEqual({ pixelRatio: 3, maxPixels: 16_777_216 });
  expect(renderLimits(false, 0)).toEqual({ pixelRatio: 1, maxPixels: 16_777_216 });
});

test('estimateBytes is an upper bound on the RGBA bytes the engine returns', () => {
  // A4 at scale 2: MuPDF rounds out to at most one extra row and column.
  expect(estimateBytes({ width: 595, height: 842 }, 2, 16_777_216)).toBe(1191 * 1685 * 4);
  // Clamped by the pixel limit.
  expect(estimateBytes({ width: 595, height: 842 }, 10, 6_000_000)).toBe(6_000_000 * 4);
});

test('fitBudget keeps the longest prefix within the count and byte limits, and always the first', () => {
  const sizes = [40, 40, 40, 40];
  expect(fitBudget([0, 1, 2, 3], (i) => sizes[i], 8, 100)).toEqual([0, 1]);
  expect(fitBudget([0, 1, 2, 3], (i) => sizes[i], 3, 1000)).toEqual([0, 1, 2]);
  expect(fitBudget([2, 0], () => 500, 8, 100)).toEqual([2]);
  expect(fitBudget([], () => 1, 8, 100)).toEqual([]);
});

test('topPage is the first page still showing at the top of the viewport', () => {
  const b = layoutPages([{ width: 100, height: 100 }, { width: 100, height: 100 }, { width: 100, height: 100 }], 1, 300);
  // Pages sit at 16, 132 and 248, each 100 tall.
  expect(topPage(b, 0)).toBe(0);
  expect(topPage(b, 115)).toBe(0);
  expect(topPage(b, 116)).toBe(1);
  expect(topPage(b, 10_000)).toBe(2);
  expect(topPage([], 0)).toBe(0);
});

test('pageScrollTop puts a page at the top with half a gap above it, and topPage agrees', () => {
  const b = layoutPages([{ width: 100, height: 100 }, { width: 100, height: 100 }, { width: 100, height: 100 }], 1, 300);
  expect(pageScrollTop(b, 0, 16)).toBe(0);
  expect(pageScrollTop(b, 2, 16)).toBe(240);
  expect(topPage(b, pageScrollTop(b, 2, 16))).toBe(2);
  expect(pageScrollTop(b, 9, 16)).toBe(240); // past the end: the last page
});

test('placementPoint picks the page with the most visible area and returns its visible centre in points', () => {
  // At 2 px per point: two pages 100 x 200 pt (200 x 400 px), at 16 and 432 px down.
  const b = layoutPages([{ width: 100, height: 200 }, { width: 100, height: 200 }], 2, 400);
  // A 300 px tall window at 252: page 1 shows 252..416 (164 px), page 2 shows 432..552 (120 px).
  expect(placementPoint(b, { top: 252, left: 0, width: 400, height: 300 }, 2)).toEqual({ page: 0, x: 50, y: ((252 + 416) / 2 - 16) / 2 });
  // Scrolled so page 2 shows 60% of its 400 px: 240 px of it, against 0 of page 1.
  const point = placementPoint(b, { top: 432 - 60, left: 0, width: 400, height: 300 }, 2)!;
  expect(point.page).toBe(1);
  // Visible part of page 2: 432..672 (its 240 px); the middle, 552, is 120 px into the page, 60 pt.
  expect(point.y).toBe(60);
  expect(point.x).toBe(50);
});

test('placementPoint uses the visible part sideways too', () => {
  // A page 400 pt wide at zoom 1 in a 200 px window scrolled 100 px right: columns 100..300 show.
  const b = layoutPages([{ width: 400, height: 100 }], 1, 200);
  const point = placementPoint(b, { top: 0, left: 100, width: 200, height: 300 }, 1)!;
  expect(point.x).toBe(200 - 16);
  expect(point.y).toBe(50);
});

test('placementPoint returns null with no page on screen', () => {
  const b = layoutPages([{ width: 100, height: 100 }], 1, 300);
  expect(placementPoint(b, { top: 500, left: 0, width: 300, height: 200 }, 1)).toBeNull();
  expect(placementPoint([], { top: 0, left: 0, width: 300, height: 200 }, 1)).toBeNull();
});
