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
