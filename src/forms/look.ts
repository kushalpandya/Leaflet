// SPDX-License-Identifier: AGPL-3.0-only
// How a field's control looks on the page: sizes and families picked from the field's own settings. Pure.
import type { FormField } from '../engine/types';

/** The size of a multi-line field's text when the file leaves it to the viewer (`/DA` size 0), in points. */
const AUTO_MULTILINE = 10;

/**
 * The text size of a widget `height` points tall, in points: the field's own when it has one, else a single
 * line fits its box (`(height - 4) / 1.15`, from 4 to 12) and a multi-line field uses 10.
 */
export function fieldFontSize(field: Pick<FormField, 'size' | 'multiline'>, height: number): number {
  if (field.size > 0) return field.size;
  if (field.multiline) return AUTO_MULTILINE;
  return Math.min(12, Math.max(4, (height - 4) / 1.15));
}

/** A CSS font stack of fonts the system already has (nothing is fetched). */
export function fontFamily(font: FormField['font']): string {
  switch (font) {
    case 'serif':
      return "'Times New Roman', Times, serif";
    case 'mono':
      return "'Courier New', Courier, monospace";
    default:
      return 'Helvetica, Arial, sans-serif';
  }
}

/** The width of one cell of a comb field `width` points wide with `maxLen` cells, in points (the whole width with no cells). */
export function combStyle(width: number, maxLen: number): number {
  return maxLen > 0 ? width / maxLen : width;
}

/** How many rows a list box `height` points tall shows at text size `size`: at least 2. */
export function listRows(height: number, size: number): number {
  return Math.max(2, Math.floor(height / (size * 1.2)));
}
