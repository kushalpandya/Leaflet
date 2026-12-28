// SPDX-License-Identifier: AGPL-3.0-only
// What the boxes and the page layer share about pointer gestures.
import type { Corner } from '../engine/geometry';

/** Pointer travel before a press counts as a drag, in CSS pixels. */
export const DRAG_SLOP = 4;

/** The corners of a box that have a resize handle, in the order they are rendered. */
export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];

/** Enter or Space on the focused `box` itself runs `select` (focusing already selected it) and Space doesn't scroll the page. */
export function activateKey(e: KeyboardEvent, box: HTMLElement | null | undefined, select: () => void): void {
  if (e.target === box && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    select();
  }
}

/** Half of a 44 px handle target, in CSS pixels. */
export const HANDLE_HALF = 22;

/** How far past the top edge the rotate handle's centre sits, in CSS pixels (24 px of circle, 20 px of stem to the edge). */
export const ROTATE_STEM = 32;

/**
 * How far each of the two 44 px targets on a box's opposite sides moves outward, in CSS pixels, when the box is `side`
 * px across: centred on its corners they would overlap on a box under 44 px, so each moves out by what is missing
 * (22 less half the side, never below 0) and the two never meet.
 */
export function handleSpread(side: number): number {
  return Math.max(0, HANDLE_HALF - side / 2);
}

/**
 * Whether the rotate handle of an item goes below it instead of above (stem below, in the item's own rotated frame).
 * Above the first page there are only `roomAbove` CSS pixels before the scroll content's top edge (a later page has
 * room: pass Infinity), and a handle target that would reach past it is cut off, so it takes the opposite side.
 * `item` is in points on its page, `scale` CSS pixels per point; rotation is clockwise degrees about the centre.
 */
export function rotateHandleBelow(item: { y: number; height: number; rotation: number }, scale: number, roomAbove: number): boolean {
  if (!Number.isFinite(roomAbove)) return false;
  const rad = (item.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const centre = (item.y + item.height / 2) * scale;
  const reach = (item.height * scale) / 2 + ROTATE_STEM;
  // The handle's centre is `reach` px from the item's centre along its own up; its square target is turned with it.
  const top = centre - reach * cos - HANDLE_HALF * (Math.abs(cos) + Math.abs(sin));
  return top < -roomAbove;
}
