// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { handleSpread, rotateHandleBelow } from '../../src/edit/gesture';
import { stepSize } from '../../src/edit/size';

describe('handleSpread', () => {
  it('is 0 for a box two targets across or more', () => {
    expect(handleSpread(44)).toBe(0);
    expect(handleSpread(200)).toBe(0);
  });

  it('moves each target out by 22 less half the side', () => {
    expect(handleSpread(20)).toBe(12);
    expect(handleSpread(4)).toBe(20);
    expect(handleSpread(0)).toBe(22);
  });

  it('keeps the two targets of a side apart', () => {
    for (const side of [4, 12, 30, 43.9, 44, 60]) {
      const d = handleSpread(side);
      // The first spans -22 - d .. 22 - d, the second side - 22 + d .. side + 22 + d.
      expect(side - 22 + d).toBeGreaterThanOrEqual(22 - d - 1e-9);
    }
  });
});

describe('rotateHandleBelow', () => {
  const item = (y: number, rotation = 0, height = 100) => ({ y, height, rotation });

  it('is false where there is room above, and always on a later page', () => {
    expect(rotateHandleBelow(item(200), 1, 16)).toBe(false);
    expect(rotateHandleBelow(item(0), 1, Infinity)).toBe(false);
  });

  it('is true when the handle target would pass the scroll content top', () => {
    expect(rotateHandleBelow(item(0), 1, 16)).toBe(true);
    // The target reaches 54 px above the item's top edge; the page has 16 px of room above it.
    expect(rotateHandleBelow(item(38), 1, 16)).toBe(false);
    expect(rotateHandleBelow(item(37.5), 1, 16)).toBe(true);
  });

  it('follows the item turned, in its own frame', () => {
    // Turned upside down the handle is below it: nothing above to clip.
    expect(rotateHandleBelow(item(0, 180), 1, 16)).toBe(false);
    // On its side the handle is level with the centre.
    expect(rotateHandleBelow(item(0, 90), 1, 16)).toBe(false);
  });

  it('scales with the zoom', () => {
    expect(rotateHandleBelow(item(30), 2, 16)).toBe(false);
    expect(rotateHandleBelow(item(10), 2, 16)).toBe(true);
    expect(rotateHandleBelow(item(30), 0.5, 16)).toBe(true);
  });
});

describe('stepSize', () => {
  it('steps to the whole size below and above', () => {
    expect(stepSize(12, -1, 6, 144)).toBe(11);
    expect(stepSize(12, 1, 6, 144)).toBe(13);
    expect(stepSize(9.96, -1, 6, 144)).toBe(9);
    expect(stepSize(9.96, 1, 6, 144)).toBe(10);
    expect(stepSize(10.2, -1, 6, 144)).toBe(10);
    expect(stepSize(10.2, 1, 6, 144)).toBe(11);
  });

  it('stays within the limits', () => {
    expect(stepSize(6, -1, 6, 144)).toBe(6);
    expect(stepSize(6.4, -1, 6, 144)).toBe(6);
    expect(stepSize(144, 1, 6, 144)).toBe(144);
    expect(stepSize(143.5, 1, 6, 144)).toBe(144);
  });
});
