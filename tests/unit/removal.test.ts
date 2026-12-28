// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { rotatedBounds } from '../../src/engine/geometry';
import { commentHeight, layoutOf } from '../../src/engine/objects';
import { arrowHead } from '../../src/engine/shapes';
import { cutIds, objectBounds, overlaps, REDACT_FILL, REDACT_MIN, REDACT_PLACED, WHITEOUT_FILL } from '../../src/engine/removal';
import type { TextObject } from '../../src/engine/types';
import { commentObject, imageObject, lineObject, markupObject, penObject, redactObject, shapeObject } from './helpers';

const STYLE = { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false } as const;
const text = (o: Partial<TextObject> = {}): TextObject => ({ id: 't1', type: 'text', page: 0, x: 50, y: 60, width: null, text: 'Hello world', style: STYLE, color: '#2A1E17', ...o });

describe('constants', () => {
  it('are the values the plan names', () => {
    expect(REDACT_MIN).toBe(4);
    expect(REDACT_FILL).toBe('#000000');
    expect(WHITEOUT_FILL).toBe('#FFFFFF');
    expect(REDACT_PLACED).toEqual({ width: 96, height: 16 });
  });
});

describe('objectBounds', () => {
  it('is the layout box for a text box', () => {
    const o = text();
    const layout = layoutOf(o)!;
    expect(objectBounds(o)).toEqual({ x0: 50, y0: 60, x1: 50 + layout.width, y1: 60 + layout.height });
  });

  it('is the fixed width for a wrapped text box', () => {
    const o = text({ width: 40, text: 'Hello world again' });
    const layout = layoutOf(o)!;
    expect(layout.lines.length).toBeGreaterThan(1);
    expect(objectBounds(o)).toEqual({ x0: 50, y0: 60, x1: 90, y1: 60 + layout.height });
  });

  it('is a zero width box one line tall for empty text', () => {
    const b = objectBounds(text({ text: '' }));
    expect(b.x1 - b.x0).toBe(0);
    expect(b.y1 - b.y0).toBeCloseTo(12 * 1.2, 5);
  });

  it('is the bubble joined with the tail tip for a comment', () => {
    const o = commentObject({ x: 200, y: 300, width: 160, tailX: 150, tailY: 380 });
    const h = commentHeight(o, layoutOf(o));
    expect(objectBounds(o)).toEqual({ x0: 150, y0: 300, x1: 360, y1: Math.max(300 + h, 380) });
    const inside = commentObject({ x: 200, y: 300, width: 160, tailX: 210, tailY: 310 });
    expect(objectBounds(inside)).toEqual({ x0: 200, y0: 300, x1: 360, y1: 300 + commentHeight(inside, layoutOf(inside)) });
  });

  it('is the rotated bounds for a picture, ink and pen', () => {
    for (const o of [imageObject({ rotation: 30 }), penObject({ rotation: 90 })]) {
      const r = rotatedBounds(o);
      expect(objectBounds(o)).toEqual({ x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
    }
  });

  it('is the rotated bounds padded by half the thickness for a shape', () => {
    const o = shapeObject({ rotation: 45, thickness: 8 });
    const r = rotatedBounds(o);
    expect(objectBounds(o)).toEqual({ x0: r.x0 - 4, y0: r.y0 - 4, x1: r.x1 + 4, y1: r.y1 + 4 });
  });

  it('is the ends padded by half the thickness for a line', () => {
    const o = lineObject({ x1: 40, y1: 200, x2: 160, y2: 210, thickness: 4 });
    expect(objectBounds(o)).toEqual({ x0: 38, y0: 198, x1: 162, y1: 212 });
  });

  it('includes the head of an arrow', () => {
    const o = lineObject({ arrow: true, x1: 40, y1: 200, x2: 160, y2: 200, thickness: 2 });
    const head = arrowHead(o);
    const b = objectBounds(o);
    for (const [x, y] of [head.tip, head.left, head.right, head.base]) {
      expect(x).toBeGreaterThanOrEqual(b.x0);
      expect(x).toBeLessThanOrEqual(b.x1);
      expect(y).toBeGreaterThanOrEqual(b.y0);
      expect(y).toBeLessThanOrEqual(b.y1);
    }
    // The head is as wide as it is long (6 pt at least), so it reaches past the thin line.
    expect(b.y1 - b.y0).toBeGreaterThan(6);
  });

  it('is the quads bounds for a mark', () => {
    const o = markupObject({ quads: [[72, 96, 150, 97, 72, 111, 150, 112], [72, 120, 100, 120, 72, 135, 100, 135]] });
    expect(objectBounds(o)).toEqual({ x0: 72, y0: 96, x1: 150, y1: 135 });
  });

  it('is the box itself for a box', () => {
    expect(objectBounds(redactObject({ x: 10, y: 20, width: 30, height: 40 }))).toEqual({ x0: 10, y0: 20, x1: 40, y1: 60 });
  });
});

describe('overlaps', () => {
  const a = { x0: 0, y0: 0, x1: 10, y1: 10 };
  it('is false for boxes sharing an edge or a corner', () => {
    expect(overlaps(a, { x0: 10, y0: 0, x1: 20, y1: 10 })).toBe(false);
    expect(overlaps(a, { x0: 0, y0: 10, x1: 10, y1: 20 })).toBe(false);
    expect(overlaps(a, { x0: 10, y0: 10, x1: 20, y1: 20 })).toBe(false);
  });
  it('is true for 0.1 pt of overlap', () => {
    expect(overlaps(a, { x0: 9.9, y0: 0, x1: 20, y1: 10 })).toBe(true);
    expect(overlaps(a, { x0: 0, y0: 9.9, x1: 10, y1: 20 })).toBe(true);
  });
  it('is true for one inside the other, false when apart', () => {
    expect(overlaps(a, { x0: 2, y0: 2, x1: 3, y1: 3 })).toBe(true);
    expect(overlaps(a, { x0: 20, y0: 20, x1: 30, y1: 30 })).toBe(false);
  });
});

describe('cutIds', () => {
  const over = { x: 40, y: 50, width: 200, height: 30 };
  it('cuts an object under a later box on the same page', () => {
    expect(cutIds([text(), redactObject(over)])).toEqual(new Set(['t1']));
  });
  it('does not cut an object added after the box', () => {
    expect(cutIds([redactObject(over), text()])).toEqual(new Set());
  });
  it('never cuts for a box on another page', () => {
    expect(cutIds([text(), redactObject({ ...over, page: 1 })])).toEqual(new Set());
  });
  it('does not cut an object the box misses', () => {
    expect(cutIds([text({ y: 300 }), redactObject(over)])).toEqual(new Set());
  });
  it('does not cut a box', () => {
    expect(cutIds([redactObject({ ...over, id: 'rd0' }), redactObject({ ...over, id: 'rd1' })])).toEqual(new Set());
  });
  it('cuts several, each by any later box', () => {
    const objects = [text({ id: 'a' }), shapeObject({ id: 'b', x: 300, y: 300 }), redactObject({ ...over, id: 'r1' }), text({ id: 'c', x: 300, y: 300 }), redactObject({ id: 'r2', x: 290, y: 290, width: 50, height: 50 })];
    expect(cutIds(objects)).toEqual(new Set(['a', 'b', 'c']));
    // An object added after the last box, or missed by every later one, stays.
    expect(cutIds([...objects, text({ id: 'd', x: 300, y: 300 })])).toEqual(new Set(['a', 'b', 'c']));
  });
});
