// SPDX-License-Identifier: AGPL-3.0-only
// What drawing page objects needs, without MuPDF: the UI thread uses this to fetch font files
// before a save, and draw.ts to lay the objects out.
import { FONT_MENU, fontFileUrl, fontKey } from '../text/fonts';
import { drawableText, inputText, layoutText, type Layout } from '../text/layout';
import { ITEM_MIN, normalizeRotation } from './geometry';
import type { PageObject, Stroke, TextObject } from './types';

/** The smallest and largest text sizes, in points. */
export const SIZE_MIN = 6;
export const SIZE_MAX = 144;

/** The longest id and text `parseObject` accepts, in UTF-16 units. */
const ID_MAX = 64;
const TEXT_MAX = 100_000;

/** The largest magnitude of an item's `x`, `y`, `width` and `height`, in points: a guard against overflow. */
export const ITEM_LIMIT = 100_000;

/** The most strokes, and points in all, an ink object may have. */
export const STROKES_MAX = 200;
export const POINTS_MAX = 20_000;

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
    if (obj.type !== 'text') continue;
    const layout = layoutOf(obj);
    if (!layout) continue;
    const key = fontKey(layout.font, obj.style);
    if (!files.has(key)) files.set(key, { key, url: fontFileUrl(layout.font, obj.style) });
  }
  return [...files.values()];
}

/** The hash of every image the objects draw, each once. */
export function imagesFor(objects: PageObject[]): string[] {
  const hashes = new Set<string>();
  for (const obj of objects) if (obj.type === 'image') hashes.add(obj.image);
  return [...hashes];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Strokes read from untrusted data: at least one and at most `STROKES_MAX`, `POINTS_MAX` points in all, each point `[x, y, pressure]` within 0..1, each stroke with a point. */
function parseStrokes(value: unknown): Stroke[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > STROKES_MAX) return null;
  const strokes: Stroke[] = [];
  let total = 0;
  for (const s of value) {
    if (!isRecord(s) || !Array.isArray(s.points) || s.points.length === 0) return null;
    total += s.points.length;
    if (total > POINTS_MAX) return null;
    const points: Stroke['points'] = [];
    for (const p of s.points) {
      if (!Array.isArray(p) || p.length !== 3) return null;
      const [px, py, pressure] = p;
      for (const n of [px, py, pressure]) if (!isFiniteNumber(n) || n < 0 || n > 1) return null;
      points.push([px, py, pressure]);
    }
    strokes.push({ points });
  }
  return strokes;
}

/** An image or ink object: finite geometry, both sides at least `ITEM_MIN`, rotation normalised. */
function parseItem(value: Record<string, unknown>, id: string, x: number, y: number): PageObject | null {
  const { width, height, rotation } = value;
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || width < ITEM_MIN || height < ITEM_MIN) return null;
  if (!isFiniteNumber(rotation)) return null;
  if ([x, y, width, height].some((n) => Math.abs(n) > ITEM_LIMIT)) return null;
  const base = { id, page: 0, x, y, width, height, rotation: normalizeRotation(rotation) };
  if (value.type === 'image') {
    const { image, signature } = value;
    if (typeof image !== 'string' || !/^[0-9a-f]{64}$/.test(image)) return null;
    if (typeof signature !== 'boolean') return null;
    return { ...base, type: 'image', image, signature };
  }
  const { color } = value;
  if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) return null;
  const strokes = parseStrokes(value.strokes);
  if (!strokes) return null;
  return { ...base, type: 'ink', color, strokes };
}

/**
 * A page object read from untrusted data (a record inside a PDF), or null when any field is missing
 * or out of range. Only known fields are kept. Text goes through `inputText`, and a missing
 * `underline` reads as false. `page` is 0: the caller knows which page the record belongs to.
 */
export function parseObject(value: unknown): PageObject | null {
  if (!isRecord(value)) return null;
  const { id, x, y } = value;
  if (typeof id !== 'string' || id.length < 1 || id.length > ID_MAX) return null;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  if (value.type === 'image' || value.type === 'ink') return parseItem(value, id, x, y);
  if (value.type !== 'text') return null;
  const { width, text, color, style } = value;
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
