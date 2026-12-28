// SPDX-License-Identifier: AGPL-3.0-only
// The format row's Smaller and Larger buttons, pure.

/**
 * The size one step from `size` in direction `by` (-1 or 1): the largest whole number below it for Smaller, the
 * smallest above it for Larger (so 9.96 goes to 9 or 10, and 12 to 11 or 13), kept between `min` and `max`.
 */
export function stepSize(size: number, by: -1 | 1, min: number, max: number): number {
  const next = by < 0 ? Math.ceil(size) - 1 : Math.floor(size) + 1;
  return Math.min(max, Math.max(min, next));
}
