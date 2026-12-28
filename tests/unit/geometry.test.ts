// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  ITEM_MIN,
  REDACT_MIN,
  clampBox,
  clampItem,
  dragBox,
  fitItemSize,
  itemMatrix,
  normalizeRotation,
  resizeBox,
  resizeFromCorner,
  rotatedBounds,
  snapRotation,
  type Matrix,
} from '../../src/engine/geometry';
import { parseObject } from '../../src/engine/objects';

const PAGE = { width: 612, height: 792 };
const apply = (m: Matrix, u: number, v: number): [number, number] => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
const near = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('rotation helpers', () => {
  it('normalizes into [0, 360)', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(360)).toBe(0);
    expect(normalizeRotation(725)).toBe(5);
    expect(normalizeRotation(0)).toBe(0);
  });

  it('snaps to the step', () => {
    expect(snapRotation(52)).toBe(45);
    expect(snapRotation(53)).toBe(60);
    expect(snapRotation(358)).toBe(0);
  });
});

describe('itemMatrix', () => {
  it('maps the unit square to the box when not rotated', () => {
    const m = itemMatrix({ x: 30, y: 40, width: 100, height: 50, rotation: 0 });
    const [x0, y0] = apply(m, 0, 0);
    const [x1, y1] = apply(m, 1, 1);
    near(x0, 30);
    near(y0, 40);
    near(x1, 130);
    near(y1, 90);
  });

  it('rotates about the centre', () => {
    // A square: at 90 degrees clockwise its top-left corner goes to where the top-right was.
    const sq = itemMatrix({ x: 30, y: 40, width: 100, height: 100, rotation: 90 });
    const [x0, y0] = apply(sq, 0, 0);
    near(x0, 130);
    near(y0, 40);
    const [cx, cy] = apply(sq, 0.5, 0.5);
    near(cx, 80);
    near(cy, 90);
    // A wide item keeps its centre.
    const wide = itemMatrix({ x: 30, y: 40, width: 100, height: 20, rotation: 90 });
    const [wx, wy] = apply(wide, 0.5, 0.5);
    near(wx, 80);
    near(wy, 50);
  });
});

describe('rotatedBounds', () => {
  it('swaps width and height at 90 degrees, same centre', () => {
    const b = rotatedBounds({ x: 10, y: 20, width: 100, height: 20, rotation: 90 });
    near(b.x1 - b.x0, 20);
    near(b.y1 - b.y0, 100);
    near((b.x0 + b.x1) / 2, 60);
    near((b.y0 + b.y1) / 2, 30);
  });
});

describe('clampItem', () => {
  const inside = (b: { x0: number; y0: number; x1: number; y1: number }) => {
    expect(b.x0).toBeGreaterThanOrEqual(-1e-6);
    expect(b.y0).toBeGreaterThanOrEqual(-1e-6);
    expect(b.x1).toBeLessThanOrEqual(PAGE.width + 1e-6);
    expect(b.y1).toBeLessThanOrEqual(PAGE.height + 1e-6);
  };

  it('keeps rotated bounds on the page', () => {
    const item = { x: -50, y: -50, width: 100, height: 100, rotation: 45 };
    inside(rotatedBounds({ ...item, ...clampItem(item, PAGE) }));
    const far = { x: 600, y: 790, width: 100, height: 100, rotation: 45 };
    inside(rotatedBounds({ ...far, ...clampItem(far, PAGE) }));
  });

  it('leaves an item that is already on the page alone', () => {
    const item = { x: 100, y: 100, width: 50, height: 50, rotation: 30 };
    expect(clampItem(item, PAGE)).toEqual({ x: 100, y: 100 });
  });

  it('centres an item whose rotated bounds exceed the page', () => {
    const big = { x: 0, y: 0, width: 900, height: 900, rotation: 45 };
    const at = clampItem(big, PAGE);
    const b = rotatedBounds({ ...big, ...at });
    near((b.x0 + b.x1) / 2, PAGE.width / 2);
    near((b.y0 + b.y1) / 2, PAGE.height / 2);
  });
});

describe('resizeFromCorner', () => {
  it('grows from the south-east corner, keeping the aspect ratio', () => {
    const o = { x: 20, y: 30, width: 100, height: 50, rotation: 0 };
    const r = resizeFromCorner(o, 'se', 50, 0);
    near(r.width, 150);
    near(r.height, 75);
    near(r.x, 20);
    near(r.y, 30);
  });

  it('keeps the opposite corner fixed from the north-west, also rotated', () => {
    for (const rotation of [0, 30, 200]) {
      const o = { x: 200, y: 300, width: 100, height: 50, rotation };
      const before = apply(itemMatrix(o), 1, 1);
      const r = resizeFromCorner(o, 'nw', -20, -10);
      const after = apply(itemMatrix({ ...o, ...r, rotation }), 1, 1);
      near(after[0], before[0]);
      near(after[1], before[1]);
      near(r.width / r.height, 2);
    }
  });

  it('keeps every other corner fixed too', () => {
    const o = { x: 200, y: 300, width: 100, height: 50, rotation: 30 };
    const cases = [
      ['ne', 0, 1],
      ['sw', 1, 0],
      ['se', 0, 0],
    ] as const;
    for (const [corner, u, v] of cases) {
      const before = apply(itemMatrix(o), u, v);
      const r = resizeFromCorner(o, corner, 12, -7);
      const after = apply(itemMatrix({ ...o, ...r }), u, v);
      near(after[0], before[0]);
      near(after[1], before[1]);
    }
  });

  it('stops at the minimum on the shorter side', () => {
    const o = { x: 20, y: 30, width: 100, height: 50, rotation: 0 };
    const r = resizeFromCorner(o, 'se', -500, -500);
    near(r.height, ITEM_MIN);
    near(r.width, ITEM_MIN * 2);
    expect(ITEM_MIN).toBe(12);
  });
});

describe('resizeFromCorner at the minimum', () => {
  it('never leaves the shorter side under ITEM_MIN, and the result stays a valid object', () => {
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const corners = ['nw', 'ne', 'sw', 'se'] as const;
    for (let i = 0; i < 5000; i++) {
      const o = {
        x: rand() * 500,
        y: rand() * 700,
        width: ITEM_MIN + rand() * 400,
        height: ITEM_MIN + rand() * 400,
        rotation: rand() * 360,
      };
      const r = resizeFromCorner(o, corners[i % 4], -1000 - rand() * 1000, -1000 - rand() * 1000);
      expect(Math.min(r.width, r.height)).toBeGreaterThanOrEqual(ITEM_MIN);
      const parsed = parseObject({ id: 'a', type: 'image', ...o, ...r, image: 'a'.repeat(64), signature: false });
      expect(parsed).not.toBeNull();
      // Also a plain shrink that lands near, not at, the floor.
      const near = resizeFromCorner(o, corners[i % 4], -(o.width - ITEM_MIN * 1.01) * rand(), -(o.height - ITEM_MIN * 1.01) * rand());
      expect(Math.min(near.width, near.height)).toBeGreaterThanOrEqual(ITEM_MIN);
    }
  });

  it('sets the shorter side to exactly ITEM_MIN at the floor, keeping the aspect ratio', () => {
    const r = resizeFromCorner({ x: 0, y: 0, width: 137.3, height: 61.9, rotation: 17 }, 'se', -900, -900);
    expect(r.height).toBe(ITEM_MIN);
    expect(r.width).toBeCloseTo((ITEM_MIN * 137.3) / 61.9, 9);
  });
});

describe('fitItemSize', () => {
  it('keeps the aspect ratio and fits within the maximum', () => {
    const r = fitItemSize(1200, 600, 306, 396);
    near(r.width, 306);
    near(r.height, 153);
    const tall = fitItemSize(600, 1200, 306, 396);
    near(tall.height, 396);
    near(tall.width, 198);
  });

  it('does not enlarge a small image', () => {
    expect(fitItemSize(100, 50, 306, 396)).toEqual({ width: 100, height: 50 });
  });

  it('raises the shorter side to ITEM_MIN when fitting would go below it', () => {
    const r = fitItemSize(1000, 5, 306, 396);
    expect(r.height).toBe(ITEM_MIN);
    near(r.width, 2400);
    const tiny = fitItemSize(5, 5, 306, 396);
    expect(tiny).toEqual({ width: ITEM_MIN, height: ITEM_MIN });
  });
});

describe('resizeFromCorner without the aspect lock', () => {
  it('moves each side along its own axis', () => {
    const o = { x: 0, y: 0, width: 100, height: 50, rotation: 0 };
    const r = resizeFromCorner(o, 'se', 20, 30, false);
    near(r.width, 120);
    near(r.height, 80);
    near(r.x, 0);
    near(r.y, 0);
  });

  it('keeps the opposite corner fixed in view space when rotated', () => {
    for (const rotation of [0, 90, 30, 200]) {
      const o = { x: 200, y: 300, width: 100, height: 50, rotation };
      for (const [corner, u, v] of [['nw', 1, 1], ['ne', 0, 1], ['sw', 1, 0], ['se', 0, 0]] as const) {
        const before = apply(itemMatrix(o), u, v);
        const r = resizeFromCorner(o, corner, 17, -9, false);
        const after = apply(itemMatrix({ ...o, ...r }), u, v);
        near(after[0], before[0]);
        near(after[1], before[1]);
      }
    }
  });

  it('turns the drag into the shape own axes when rotated 90 degrees', () => {
    // Dragging the se corner down 30 on a box turned 90 degrees clockwise widens it (its x axis points down).
    const o = { x: 100, y: 100, width: 100, height: 50, rotation: 90 };
    const r = resizeFromCorner(o, 'se', 0, 30, false);
    near(r.width, 130);
    near(r.height, 50);
  });

  it('never leaves a side under ITEM_MIN, each side on its own', () => {
    const o = { x: 20, y: 30, width: 100, height: 50, rotation: 0 };
    const r = resizeFromCorner(o, 'se', -500, 10, false);
    expect(r.width).toBe(ITEM_MIN);
    near(r.height, 60);
    const q = resizeFromCorner(o, 'se', 10, -500, false);
    near(q.width, 110);
    expect(q.height).toBe(ITEM_MIN);
  });

  it('is the locked behaviour by default', () => {
    const o = { x: 20, y: 30, width: 100, height: 50, rotation: 0 };
    expect(resizeFromCorner(o, 'se', 50, 0)).toEqual(resizeFromCorner(o, 'se', 50, 0, true));
    near(resizeFromCorner(o, 'se', 50, 0).height, 75);
  });
});

describe('dragBox', () => {
  const page = { width: 612, height: 792 };

  it('is the box between the two corners, whichever way the drag went', () => {
    expect(dragBox(100, 100, 220, 180, false, page)).toEqual({ x: 100, y: 100, width: 120, height: 80 });
    expect(dragBox(220, 180, 100, 100, false, page)).toEqual({ x: 100, y: 100, width: 120, height: 80 });
    expect(dragBox(100, 180, 220, 100, false, page)).toEqual({ x: 100, y: 100, width: 120, height: 80 });
  });

  it('is square with Shift, as large as the longer side, from the press point', () => {
    expect(dragBox(100, 100, 220, 180, true, page)).toEqual({ x: 100, y: 100, width: 120, height: 120 });
    expect(dragBox(100, 100, 40, 180, true, page)).toEqual({ x: 20, y: 100, width: 80, height: 80 });
  });

  it('stops at the page edge, a square staying square', () => {
    expect(dragBox(500, 700, 900, 900, false, page)).toEqual({ x: 500, y: 700, width: 112, height: 92 });
    const sq = dragBox(500, 700, 900, 900, true, page)!;
    expect(sq.width).toBe(sq.height);
    expect(sq.x + sq.width).toBeLessThanOrEqual(612);
    expect(sq.y + sq.height).toBeLessThanOrEqual(792);
  });

  it('is null when a side is under the minimum', () => {
    expect(dragBox(100, 100, 108, 300, false, page)).toBeNull();
    expect(dragBox(100, 100, 300, 105, false, page)).toBeNull();
    expect(dragBox(100, 100, 100, 100, false, page)).toBeNull();
    expect(dragBox(100, 100, 112, 112, false, page)).not.toBeNull();
  });
});

describe('dragBox min', () => {
  it('accepts a 5 by 5 drag with min 4 that the default refuses', () => {
    expect(dragBox(100, 100, 105, 105, false, PAGE)).toBeNull();
    expect(dragBox(100, 100, 105, 105, false, PAGE, 4)).toEqual({ x: 100, y: 100, width: 5, height: 5 });
  });

  it('still refuses a drag under min', () => {
    expect(dragBox(100, 100, 103, 150, false, PAGE, 4)).toBeNull();
    expect(dragBox(100, 100, 150, 103, false, PAGE, 4)).toBeNull();
  });

  it('squares with a min too', () => {
    expect(dragBox(100, 100, 105, 120, true, PAGE, 4)).toEqual({ x: 100, y: 100, width: 20, height: 20 });
  });
});

describe('clampBox', () => {
  const box = { x: 100, y: 100, width: 96, height: 16 };

  it('leaves a box on the page where it is', () => {
    expect(clampBox(box, PAGE)).toEqual({ x: 100, y: 100 });
  });

  it('shifts the least that keeps it on each edge', () => {
    expect(clampBox({ ...box, x: -10, y: -5 }, PAGE)).toEqual({ x: 0, y: 0 });
    expect(clampBox({ ...box, x: 600, y: 790 }, PAGE)).toEqual({ x: 612 - 96, y: 792 - 16 });
  });

  it('centres a side longer than the page', () => {
    expect(clampBox({ x: 5, y: 5, width: 700, height: 16 }, PAGE)).toEqual({ x: (612 - 700) / 2, y: 5 });
  });
});

describe('resizeBox', () => {
  const box = { x: 100, y: 200, width: 80, height: 40 };

  it('moves the dragged corner and fixes the opposite one, for each corner', () => {
    expect(resizeBox(box, 'se', 10, 5, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 200, width: 90, height: 45 });
    expect(resizeBox(box, 'nw', -10, -5, REDACT_MIN, PAGE)).toEqual({ x: 90, y: 195, width: 90, height: 45 });
    expect(resizeBox(box, 'ne', 10, -5, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 195, width: 90, height: 45 });
    expect(resizeBox(box, 'sw', -10, 5, REDACT_MIN, PAGE)).toEqual({ x: 90, y: 200, width: 90, height: 45 });
  });

  it('shrinks too', () => {
    expect(resizeBox(box, 'se', -30, -10, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 200, width: 50, height: 30 });
  });

  it('keeps the dragged corner on the page', () => {
    expect(resizeBox(box, 'se', 1000, 1000, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 200, width: 512, height: 592 });
    expect(resizeBox(box, 'nw', -1000, -1000, REDACT_MIN, PAGE)).toEqual({ x: 0, y: 0, width: 180, height: 240 });
  });

  it('stops at the minimum on each side and never flips', () => {
    expect(resizeBox(box, 'se', -500, -500, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 200, width: 4, height: 4 });
    expect(resizeBox(box, 'nw', 500, 500, REDACT_MIN, PAGE)).toEqual({ x: 176, y: 236, width: 4, height: 4 });
    expect(resizeBox(box, 'ne', -500, 500, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 236, width: 4, height: 4 });
    expect(resizeBox(box, 'sw', 500, -500, REDACT_MIN, PAGE)).toEqual({ x: 176, y: 200, width: 4, height: 4 });
  });

  it('works on one axis at a time', () => {
    expect(resizeBox(box, 'se', 20, -500, REDACT_MIN, PAGE)).toEqual({ x: 100, y: 200, width: 100, height: 4 });
  });
});
