// SPDX-License-Identifier: AGPL-3.0-only
// What drawing page objects needs, without MuPDF: the UI thread uses this to fetch font files
// before a save, and draw.ts to lay the objects out.
import { FONT_MENU, fontFileUrl, fontKey } from '../text/fonts';
import { drawableText, inputText, layoutText, type Layout } from '../text/layout';
import type { PageObject, TextObject } from './types';

/** The smallest and largest text sizes, in points. */
export const SIZE_MIN = 6;
export const SIZE_MAX = 144;

/** The longest id and text `parseObject` accepts, in UTF-16 units. */
const ID_MAX = 64;
const TEXT_MAX = 100_000;

/** A font file a save needs: `key` names it (`fontKey`), `url` is relative to the page. */
export type FontFile = { key: string; url: string };

/** The layout an object is drawn with, or null when it draws nothing. Stored objects may predate underline. */
export function layoutOf(obj: TextObject): Layout | null {
  if (drawableText(obj.text).replace(/[\r\n]/g, '') === '') return null;
  return layoutText(obj.text, { ...obj.style, underline: obj.style.underline === true }, obj.width);
}

/** Every font file drawing `objects` needs (after fallback for missing characters), each once. */
export function fontsFor(objects: PageObject[]): FontFile[] {
  const files = new Map<string, FontFile>();
  for (const obj of objects) {
    const layout = layoutOf(obj);
    if (!layout) continue;
    const key = fontKey(layout.font, obj.style);
    if (!files.has(key)) files.set(key, { key, url: fontFileUrl(layout.font, obj.style) });
  }
  return [...files.values()];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A page object read from untrusted data (a record inside a PDF), or null when any field is missing
 * or out of range. Only known fields are kept. Text goes through `inputText`, and a missing
 * `underline` reads as false. `page` is 0: the caller knows which page the record belongs to.
 */
export function parseObject(value: unknown): PageObject | null {
  if (!isRecord(value) || value.type !== 'text') return null;
  const { id, x, y, width, text, color, style } = value;
  if (typeof id !== 'string' || id.length < 1 || id.length > ID_MAX) return null;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  if (width !== null && !isFiniteNumber(width)) return null;
  if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
  if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) return null;
  if (!isRecord(style)) return null;
  const { font, bold, italic, size, align, underline } = style;
  const family = FONT_MENU.find((f) => f.id === font);
  if (!family) return null;
  if (typeof bold !== 'boolean' || typeof italic !== 'boolean') return null;
  if (!isFiniteNumber(size) || size < SIZE_MIN || size > SIZE_MAX) return null;
  if (align !== 'left' && align !== 'center' && align !== 'right') return null;
  // The editor never makes a fixed width narrower than the size.
  if (width !== null && width < size) return null;
  return {
    id,
    type: 'text',
    page: 0,
    x,
    y,
    width,
    text: inputText(text),
    style: { font: family.id, bold, italic, size, align, underline: underline === true },
    color,
  };
}
