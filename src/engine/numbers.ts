// SPDX-License-Identifier: AGPL-3.0-only
// Number rounding shared by the files that write coordinates (content streams, SVG paths, records).

/** `n` rounded to `digits` decimals. */
export const roundTo = (n: number, digits: number): number => {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
};

/** `n` to `digits` decimals as text, no exponent for the sizes a page has. */
export const fixed = (n: number, digits: number): string => String(roundTo(n, digits));
