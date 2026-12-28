// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { SNAP, snapDrop, snapPlacement } from '../../src/edit/snap';
import type { Rule } from '../../src/engine/types';

const LINE = 14.4;
const rule: Rule = { x0: 100, x1: 300, baseline: 200 };

describe('snapPlacement', () => {
  it('snaps a click on the line', () => {
    expect(snapPlacement([rule], 150, 200, LINE)).toBe(200);
  });

  it('snaps a click in the line of text above the rule', () => {
    expect(snapPlacement([rule], 150, 200 - LINE + 1, LINE)).toBe(200);
    expect(snapPlacement([rule], 150, 200 - LINE, LINE)).toBe(200);
  });

  it('does not snap a click too far above', () => {
    expect(snapPlacement([rule], 150, 200 - LINE - 0.1, LINE)).toBeNull();
  });

  it('snaps a click up to 4 pt below the baseline and not further', () => {
    expect(snapPlacement([rule], 150, 204, LINE)).toBe(200);
    expect(snapPlacement([rule], 150, 204.1, LINE)).toBeNull();
  });

  it('does not snap before the start of the rule (6 pt of slack)', () => {
    expect(snapPlacement([rule], 100 - SNAP, 200, LINE)).toBe(200);
    expect(snapPlacement([rule], 100 - SNAP - 0.1, 200, LINE)).toBeNull();
  });

  it('does not snap past the end of the rule minus 6 pt', () => {
    expect(snapPlacement([rule], 300 - SNAP, 200, LINE)).toBe(200);
    expect(snapPlacement([rule], 300 - SNAP + 0.1, 200, LINE)).toBeNull();
  });

  it('takes the first line at or below the click, never one above it', () => {
    const a: Rule = { x0: 100, x1: 300, baseline: 200 };
    const b: Rule = { x0: 100, x1: 300, baseline: 210 };
    expect(snapPlacement([a, b], 150, 207, LINE)).toBe(210);
    // 3 pt below a line and 7 above the next: the line below the click wins.
    expect(snapPlacement([a, b], 150, 203, LINE)).toBe(210);
    expect(snapPlacement([b, a], 150, 203, LINE)).toBe(210);
    // Only the line above is within reach: it is taken (4 pt).
    expect(snapPlacement([a], 150, 203, LINE)).toBe(200);
  });

  it('picks the first on a tie', () => {
    const a: Rule = { x0: 100, x1: 300, baseline: 200 };
    const b: Rule = { x0: 150, x1: 400, baseline: 200 };
    expect(snapPlacement([a, b], 200, 198, LINE)).toBe(200);
  });

  it('on stacked lines 20 pt apart picks the line at or below the click, or none', () => {
    const stack: Rule[] = [100, 120, 140, 160].map((baseline) => ({ x0: 100, x1: 300, baseline }));
    // 5 under the 120 line (out of its window) and 15 above the 140 line (more than a line height): nothing.
    expect(snapPlacement(stack, 150, 125, LINE)).toBeNull();
    // Within a line height above the 140 line: that line, the first at or below the click.
    expect(snapPlacement(stack, 150, 126, LINE)).toBe(140);
    expect(snapPlacement(stack, 150, 130, LINE)).toBe(140);
    expect(snapPlacement(stack, 150, 139, LINE)).toBe(140);
    expect(snapPlacement(stack, 150, 140, LINE)).toBe(140);
    // Just under a line (up to 4 pt) and more than a line height above the next: the line above, never skipping to a far one.
    expect(snapPlacement(stack, 150, 123, LINE)).toBe(120);
    expect(snapPlacement(stack, 150, 121, LINE)).toBe(120);
    // Too far above the next line (more than a line height) and more than 4 pt under the last one: nothing.
    expect(snapPlacement(stack, 150, 165, LINE)).toBeNull();
    expect(snapPlacement(stack, 150, 85, LINE)).toBeNull();
    // The top of the stack: a click a line above it takes it.
    expect(snapPlacement(stack, 150, 90, LINE)).toBe(100);
  });

  it('inside a stroked box a click near its top edge does not snap up to it, and a click near the bottom edge does', () => {
    // A 100 pt tall box from y 300 to 400: edges are rules with baselines 298 and 398.
    const box: Rule[] = [{ x0: 100, x1: 300, baseline: 298 }, { x0: 100, x1: 300, baseline: 398 }];
    // 6 pt under the top edge: more than 4 below the top rule, and the bottom rule is far: nothing.
    expect(snapPlacement(box, 150, 306, LINE)).toBeNull();
    // Just under the top rule's window it would snap up (302 is 4 below 298); that is the ruling's edge.
    expect(snapPlacement(box, 150, 302, LINE)).toBe(298);
    expect(snapPlacement(box, 150, 302.1, LINE)).toBeNull();
    // Near the bottom edge, above it: snaps to the bottom edge's line.
    expect(snapPlacement(box, 150, 390, LINE)).toBe(398);
    // Above the box, within a line height of the top edge: snaps to the top edge.
    expect(snapPlacement(box, 150, 290, LINE)).toBe(298);
  });

  it('gives null for no rules', () => {
    expect(snapPlacement([], 150, 200, LINE)).toBeNull();
  });
});

describe('snapDrop', () => {
  it('snaps a baseline within 6 pt and not beyond', () => {
    expect(snapDrop([rule], 150, 204)).toBe(200);
    expect(snapDrop([rule], 150, 194)).toBe(200);
    expect(snapDrop([rule], 150, 200 + SNAP)).toBe(200);
    expect(snapDrop([rule], 150, 200 - SNAP)).toBe(200);
    expect(snapDrop([rule], 150, 200 + SNAP + 0.1)).toBeNull();
    expect(snapDrop([rule], 150, 200 - SNAP - 0.1)).toBeNull();
  });

  it('uses the same horizontal test as placement', () => {
    expect(snapDrop([rule], 100 - SNAP, 200)).toBe(200);
    expect(snapDrop([rule], 100 - SNAP - 0.1, 200)).toBeNull();
    expect(snapDrop([rule], 300 - SNAP, 200)).toBe(200);
    expect(snapDrop([rule], 300 - SNAP + 0.1, 200)).toBeNull();
  });

  it('picks the nearest rule', () => {
    const b: Rule = { x0: 100, x1: 300, baseline: 208 };
    expect(snapDrop([rule, b], 150, 206)).toBe(208);
    expect(snapDrop([rule, b], 150, 202)).toBe(200);
  });

  it('gives null for no rules', () => {
    expect(snapDrop([], 150, 200)).toBeNull();
  });
});
