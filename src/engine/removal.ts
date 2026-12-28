// SPDX-License-Identifier: AGPL-3.0-only
// What a redaction or whiteout cuts, without MuPDF: the UI thread uses this for the warning before a
// save, and the save uses it to decide which added items are drawn into the page before the removal.
import { layoutText } from '../text/layout';
import { rotatedBounds } from './geometry';
import { commentHeight, layoutOf } from './objects';
import { arrowHead } from './shapes';
import type { PageObject } from './types';

// The constants live in geometry.ts, which objects.ts imports too, so the two files don't import each other.
export { REDACT_FILL, REDACT_MIN, REDACT_PLACED, WHITEOUT_FILL } from './geometry';

/** A rectangle in page view space: `x0, y0` the top-left, `x1, y1` the bottom-right. */
export type Bounds = { x0: number; y0: number; x1: number; y1: number };

const around = (xs: number[], ys: number[], pad = 0): Bounds => ({
  x0: Math.min(...xs) - pad,
  y0: Math.min(...ys) - pad,
  x1: Math.max(...xs) + pad,
  y1: Math.max(...ys) + pad,
});

/**
 * The box an object covers on its page, in view space, with everything that is drawn: a text box's
 * laid out box (white space only counts as one empty line, a zero width box), a comment's bubble with
 * its tail tip, an item's rotated bounds (a shape padded by half its line weight), a line's ends and
 * arrow head padded by half its thickness, a mark's quads, a box itself.
 */
export function objectBounds(obj: PageObject): Bounds {
  switch (obj.type) {
    case 'text': {
      const layout = layoutOf(obj) ?? layoutText('', { ...obj.style, underline: false }, obj.width);
      return { x0: obj.x, y0: obj.y, x1: obj.x + layout.width, y1: obj.y + layout.height };
    }
    case 'comment': {
      const bubble = { x0: obj.x, y0: obj.y, x1: obj.x + obj.width, y1: obj.y + commentHeight(obj, layoutOf(obj)) };
      return around([bubble.x0, bubble.x1, obj.tailX], [bubble.y0, bubble.y1, obj.tailY]);
    }
    case 'image':
    case 'ink':
    case 'pen':
      return rotatedBounds(obj);
    case 'shape': {
      const r = rotatedBounds(obj);
      const pad = obj.thickness / 2;
      return { x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad, y1: r.y1 + pad };
    }
    case 'line': {
      const xs = [obj.x1, obj.x2];
      const ys = [obj.y1, obj.y2];
      if (obj.arrow) {
        const head = arrowHead(obj);
        for (const [x, y] of [head.tip, head.left, head.right, head.base]) {
          xs.push(x);
          ys.push(y);
        }
      }
      return around(xs, ys, obj.thickness / 2);
    }
    case 'markup':
      return around(
        obj.quads.flatMap((q) => [q[0], q[2], q[4], q[6]]),
        obj.quads.flatMap((q) => [q[1], q[3], q[5], q[7]]),
      );
    case 'redact':
      return { x0: obj.x, y0: obj.y, x1: obj.x + obj.width, y1: obj.y + obj.height };
  }
}

/** True when the two boxes share area: boxes that only touch along an edge or at a corner don't overlap. */
export function overlaps(a: Bounds, b: Bounds): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * The ids of the added items a save draws into the page and then removes under: every object that is
 * not a box and has a box after it in the array (drawn later, so on top) on the same page whose area
 * it overlaps. Items added after the box, such as text typed over a whiteout, are never cut.
 */
export function cutIds(objects: PageObject[]): Set<string> {
  const cut = new Set<string>();
  objects.forEach((obj, i) => {
    if (obj.type === 'redact') return;
    const bounds = objectBounds(obj);
    for (let j = i + 1; j < objects.length; j++) {
      const later = objects[j];
      if (later.type === 'redact' && later.page === obj.page && overlaps(bounds, objectBounds(later))) {
        cut.add(obj.id);
        return;
      }
    }
  });
  return cut;
}
