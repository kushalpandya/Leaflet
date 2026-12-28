// SPDX-License-Identifier: AGPL-3.0-only
// What drawing page objects needs, without MuPDF: the UI thread uses this to fetch font files
// before a save, and draw.ts to lay the objects out.
import { FONT_MENU, fontFileUrl, fontKey } from '../text/fonts';
import { drawableText, inputText, layoutText, type Layout, type TextStyle } from '../text/layout';
import { ITEM_MIN, normalizeRotation, REDACT_MIN } from './geometry';
import { MARKUP_QUADS_MAX } from './markup';
import { BUBBLE_PAD, LINE_MIN, THICKNESS_MAX, THICKNESS_MIN } from './shapes';
import type { CommentObject, FormValue, MarkupKind, PageObject, Quad, ShapeKind, Stroke, TextObject } from './types';

/** The smallest and largest text sizes, in points. */
export const SIZE_MIN = 6;
export const SIZE_MAX = 144;

/** The longest id and text `parseObject` accepts, in UTF-16 units. */
const ID_MAX = 64;
const TEXT_MAX = 100_000;
const FIELD_NAME_MAX = 1000;
const FIELD_VALUE_MAX = 100_000;

/** The largest magnitude of an item's `x`, `y`, `width` and `height`, in points: a guard against overflow. */
export const ITEM_LIMIT = 100_000;

/** The most strokes, and points in all, an ink object may have. */
export const STROKES_MAX = 200;
export const POINTS_MAX = 20_000;

/** A font file a save needs: `key` names it (`fontKey`), `url` is relative to the page. */
export type FontFile = { key: string; url: string };

/** The width a comment's text is laid out at: the bubble's width less its padding on both sides. */
const textWidth = (obj: CommentObject): number => obj.width - 2 * BUBBLE_PAD;

/** The layout an object is drawn with, or null when it draws nothing. Stored objects may predate underline. A comment's text wraps inside its bubble's padding. */
export function layoutOf(obj: TextObject | CommentObject): Layout | null {
  if (drawableText(obj.text).replace(/[\r\n]/g, '') === '') return null;
  return layoutText(obj.text, { ...obj.style, underline: obj.style.underline === true }, obj.type === 'comment' ? textWidth(obj) : obj.width);
}

/** Where an object's text starts (the top-left of its first line's box): a text box's own `x, y`, a comment's inset by the bubble's padding. */
export function textOrigin(obj: TextObject | CommentObject): { x: number; y: number } {
  return obj.type === 'comment' ? { x: obj.x + BUBBLE_PAD, y: obj.y + BUBBLE_PAD } : { x: obj.x, y: obj.y };
}

/** A comment's bubble height: the padding twice and its lines, at least one (an empty comment is still a line tall). `layout` is `layoutOf(obj)`. */
export function commentHeight(obj: CommentObject, layout: Layout | null): number {
  const lineHeight = (layout ?? layoutText('', { ...obj.style, underline: false }, textWidth(obj))).lineHeight;
  return 2 * BUBBLE_PAD + Math.max(1, layout?.lines.length ?? 0) * lineHeight;
}

/** Every font file drawing `objects` needs (after fallback for missing characters), each once. */
export function fontsFor(objects: PageObject[]): FontFile[] {
  const files = new Map<string, FontFile>();
  for (const obj of objects) {
    if (obj.type !== 'text' && obj.type !== 'comment') continue;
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

const SHAPE_KINDS: readonly ShapeKind[] = ['rectangle', 'ellipse', 'triangle'];
const MARKUP_KINDS: readonly MarkupKind[] = ['highlight', 'underline', 'strikeout'];
const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v);
const isThickness = (v: unknown): v is number => isFiniteNumber(v) && v >= THICKNESS_MIN && v <= THICKNESS_MAX;

/** A line or arrow: finite ends within `ITEM_LIMIT`, at least `LINE_MIN` apart. */
function parseLine(value: Record<string, unknown>, id: string): PageObject | null {
  const { arrow, x1, y1, x2, y2, stroke, thickness } = value;
  if (typeof arrow !== 'boolean') return null;
  if (!isFiniteNumber(x1) || !isFiniteNumber(y1) || !isFiniteNumber(x2) || !isFiniteNumber(y2)) return null;
  if ([x1, y1, x2, y2].some((n) => Math.abs(n) > ITEM_LIMIT)) return null;
  if (Math.hypot(x2 - x1, y2 - y1) < LINE_MIN) return null;
  if (!isColour(stroke) || !isThickness(thickness)) return null;
  return { id, type: 'line', page: 0, arrow, x1, y1, x2, y2, stroke, thickness };
}

/** A text mark: a known kind, a colour, and at least one and at most `MARKUP_QUADS_MAX` quads of eight finite numbers within `ITEM_LIMIT`. */
function parseMarkup(value: Record<string, unknown>, id: string): PageObject | null {
  const { kind, color, quads } = value;
  if (!MARKUP_KINDS.includes(kind as MarkupKind) || !isColour(color)) return null;
  if (!Array.isArray(quads) || quads.length === 0 || quads.length > MARKUP_QUADS_MAX) return null;
  const out: Quad[] = [];
  for (const q of quads) {
    if (!Array.isArray(q) || q.length !== 8) return null;
    if (!q.every((n) => isFiniteNumber(n) && Math.abs(n) <= ITEM_LIMIT)) return null;
    out.push([...q] as Quad);
  }
  return { id, type: 'markup', page: 0, kind: kind as MarkupKind, color, quads: out };
}

/** A redaction or whiteout: both sides from `REDACT_MIN` to `ITEM_LIMIT`, `x, y` within it, a colour, and a whiteout is always white (normalised to upper case). */
function parseRedact(value: Record<string, unknown>, id: string, x: number, y: number): PageObject | null {
  const { kind, width, height, fill } = value;
  if (kind !== 'redact' && kind !== 'whiteout') return null;
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || width < REDACT_MIN || height < REDACT_MIN) return null;
  if ([x, y, width, height].some((n) => Math.abs(n) > ITEM_LIMIT)) return null;
  if (!isColour(fill)) return null;
  if (kind === 'whiteout' && fill.toUpperCase() !== '#FFFFFF') return null;
  return { id, type: 'redact', page: 0, kind, x, y, width, height, fill: kind === 'whiteout' ? '#FFFFFF' : fill };
}

/** An image, ink, shape or pen object: finite geometry, both sides at least `ITEM_MIN`, rotation normalised. */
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
  if (value.type === 'shape') {
    const { kind, stroke, thickness, fill } = value;
    if (!SHAPE_KINDS.includes(kind as ShapeKind)) return null;
    if (!isColour(stroke) || !isThickness(thickness)) return null;
    if (fill !== null && !isColour(fill)) return null;
    return { ...base, type: 'shape', kind: kind as ShapeKind, stroke, thickness, fill };
  }
  const { color } = value;
  if (!isColour(color)) return null;
  const strokes = parseStrokes(value.strokes);
  if (!strokes) return null;
  if (value.type === 'pen') {
    const { highlighter, thickness } = value;
    if (typeof highlighter !== 'boolean' || !isThickness(thickness)) return null;
    return { ...base, type: 'pen', highlighter, color, thickness, strokes };
  }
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
  // A line has two ends, no x and y.
  if (value.type === 'line') return parseLine(value, id);
  // So has a markup: its quads are its place.
  if (value.type === 'markup') return parseMarkup(value, id);
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  if (value.type === 'redact') return parseRedact(value, id, x, y);
  if (value.type === 'image' || value.type === 'ink' || value.type === 'shape' || value.type === 'pen') return parseItem(value, id, x, y);
  if (value.type !== 'text' && value.type !== 'comment') return null;
  const comment = value.type === 'comment';
  const { width, text, color, style } = value;
  if (width !== null && !isFiniteNumber(width)) return null;
  if (comment && width === null) return null;
  if (typeof text !== 'string' || text.length > TEXT_MAX) return null;
  if (typeof color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(color)) return null;
  if (!isRecord(style)) return null;
  const { font, bold, italic, size, align, underline } = style;
  const family = FONT_MENU.find((f) => f.id === font);
  if (!family) return null;
  if (typeof bold !== 'boolean' || typeof italic !== 'boolean') return null;
  if (!isFiniteNumber(size) || size < SIZE_MIN || size > SIZE_MAX) return null;
  if (align !== 'left' && align !== 'center' && align !== 'right') return null;
  const cleaned: TextStyle = { font: family.id, bold, italic, size, align, underline: underline === true };
  if (comment) {
    // The bubble holds at least a character's width of text inside its padding.
    const { tailX, tailY, fill } = value;
    if (!isFiniteNumber(width) || width < size + 2 * BUBBLE_PAD || width > ITEM_LIMIT) return null;
    if (Math.abs(x) > ITEM_LIMIT || Math.abs(y) > ITEM_LIMIT) return null;
    if (!isFiniteNumber(tailX) || !isFiniteNumber(tailY) || Math.abs(tailX) > ITEM_LIMIT || Math.abs(tailY) > ITEM_LIMIT) return null;
    if (!isColour(fill)) return null;
    return { id, type: 'comment', page: 0, x, y, width, text: inputText(text), style: cleaned, color, fill, tailX, tailY };
  }
  // The editor never makes a fixed width narrower than the size.
  if (width !== null && width < size) return null;
  return { id, type: 'text', page: 0, x, y, width, text: inputText(text), style: cleaned, color };
}

/**
 * A form field's value as the edits hold it: `name` a non-empty string of at most 1,000 characters,
 * `value` a string of at most 100,000 (CR LF and CR read as LF). The id is derived (`field:<name>`),
 * unknown fields are dropped; anything else is null.
 */
export function parseFormValue(raw: unknown): FormValue | null {
  if (!isRecord(raw)) return null;
  const { name, value } = raw;
  if (typeof name !== 'string' || name.length < 1 || name.length > FIELD_NAME_MAX) return null;
  if (typeof value !== 'string' || value.length > FIELD_VALUE_MAX) return null;
  return { id: `field:${name}`, type: 'field', name, value: value.replace(/\r\n?/g, '\n') };
}
