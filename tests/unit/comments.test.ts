// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { placeBubble } from '../../src/engine/geometry';

const A4 = { width: 595, height: 842 };
const SIZE = { width: 160, height: 30 };

describe('placeBubble', () => {
  it('puts the bubble above and right of a tip in the middle of the page', () => {
    // Bottom-left 12 pt right of and 12 pt above the tip.
    expect(placeBubble({ x: 300, y: 400 }, SIZE, A4)).toEqual({ x: 312, y: 400 - 12 - 30 });
  });

  it('puts the bubble below the tip when there is no room above', () => {
    // Above would start at y = 20 - 42 = -22: the top-left goes 12 pt below the tip.
    expect(placeBubble({ x: 300, y: 20 }, SIZE, A4)).toEqual({ x: 312, y: 32 });
  });

  it('puts the bubble left of the tip when there is no room on the right', () => {
    // Right of it would end at 580 + 12 + 160: its right edge goes 12 pt left of the tip.
    expect(placeBubble({ x: 580, y: 400 }, SIZE, A4)).toEqual({ x: 580 - 12 - 160, y: 358 });
  });

  it('flips both ways in the top-right corner', () => {
    expect(placeBubble({ x: 590, y: 5 }, SIZE, A4)).toEqual({ x: 590 - 12 - 160, y: 17 });
  });

  it('puts the bubble below a tip at the very top, as the page allows', () => {
    expect(placeBubble({ x: 0, y: 0 }, SIZE, A4)).toEqual({ x: 12, y: 12 });
  });

  it('clamps onto the page when neither side has room', () => {
    // A short, narrow page: above, below, right and left all pass an edge, so it is clamped.
    const small = { width: 200, height: 40 };
    expect(placeBubble({ x: 100, y: 20 }, SIZE, small)).toEqual({ x: 0, y: 10 });
    // Wider than the page: the left edge wins.
    expect(placeBubble({ x: 10, y: 400 }, { width: 300, height: 30 }, { width: 200, height: 842 })).toEqual({ x: 0, y: 358 });
  });
});
