// SPDX-License-Identifier: AGPL-3.0-only
// Page object helpers without MuPDF (the UI thread and the worker share them): text layout entry point, font and
// picture lists a save needs, and the strict parsers for objects, form values and edited-line sources.
import { newDocId } from '../recents/address';
import { FONT_MENU, fontFileUrl, fontKey } from '../text/fonts';
import { advance, chooseFont, drawableText, inputText, layoutText, verticalMetrics, type Layout, type TextStyle } from '../text/layout';
import { ITEM_MIN, normalizeRotation, REDACT_MIN } from './geometry';
import { MARKUP_QUADS_MAX } from './markup';
import { BUBBLE_PAD, LINE_MIN, THICKNESS_MAX, THICKNESS_MIN } from './shapes';
import type { CommentObject, EmbeddedFont, FormValue, MarkupKind, PageObject, Quad, ShapeKind, Stroke, TextAnchor, TextObject, TextRun, TextSource } from './types';

/** The smallest and largest text sizes, in points. */
export const SIZE_MIN = 6;
export const SIZE_MAX = 144;

/** The longest id and text `parseObject` accepts, in UTF-16 units. */
const ID_MAX = 64;
/** The most characters a text box or comment holds. */
export const TEXT_MAX = 100_000;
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

/** The layout of a text box's or comment's text, the one entry point for screen and save. An edited line (a box with a source) is one line that never wraps, drawn letter by letter in the document's own fonts, borrowing the stand-in font only for characters none has. */
export function textLayout(obj: TextObject | CommentObject): Layout {
  const style: TextStyle = { ...obj.style, underline: obj.style.underline === true };
  if (obj.type === 'comment') return layoutText(obj.text, style, textWidth(obj));
  if (!obj.source) return layoutText(obj.text, style, obj.width);
  return sourceLayout(obj.text, { ...style, underline: false, align: 'left' }, obj.source);
}

/** What lays one character of an edited line out: a candidate font's entry, a gap (a space no candidate has), or null (borrowed from the stand-in). */
type Pick = { font: EmbeddedFont; entry: EmbeddedFont['glyphs'][string] } | 'gap' | null;

/** The draw font of a candidate's glyph: a program's id, or the Type 3 part its entry names. */
function drawFont(font: EmbeddedFont, entry: EmbeddedFont['glyphs'][string]): { id: string; kind: 'program' | 'type3' } {
  if (font.kind === 'type3') return { id: font.parts![(entry as [number, number, number])[2]], kind: 'type3' };
  return { id: font.id, kind: 'program' };
}

/**
 * An edited line's layout (see `textLayout`). Each character comes from the first candidate font that has it (a space
 * from the first that has a space glyph, else a gap of `source.space`); one no candidate has is borrowed from a bundled
 * stand-in, at its metrics width plus tracking. Glyphs mode needs at least one non-space character from a candidate;
 * otherwise the line is laid out in the stand-in alone.
 */
function sourceLayout(raw: string, style: TextStyle, source: TextSource): Layout {
  // New lines become spaces one for one, so the line's `text` still indexes into the object's.
  const flat = raw.replace(/[\r\n]/g, ' ');
  const chars = [...drawableText(flat)];
  const size = style.size;
  const above = source.ascent * size;
  const picks: Pick[] = chars.map((ch) => {
    for (const font of source.fonts) if (Object.hasOwn(font.glyphs, ch)) return { font, entry: font.glyphs[ch] };
    return ch === ' ' ? 'gap' : null;
  });
  if (chars.some((ch, i) => ch !== ' ' && picks[i] !== null)) {
    const borrowed = chooseFont(chars.filter((_, i) => picks[i] === null).join(''), style);
    const fonts: { id: string; kind: 'program' | 'type3' }[] = [];
    const glyphs: { gid: number; x: number; ch: string; font: number }[] = [];
    let x = 0;
    let ink = 0;
    chars.forEach((ch, i) => {
      const pick = picks[i];
      if (pick === null) {
        glyphs.push({ gid: -1, x, ch, font: -1 });
        x += ((advance(borrowed.font, style, ch) + source.tracking) * size) / 1000;
        ink = x;
      } else if (pick === 'gap') {
        glyphs.push({ gid: -1, x, ch, font: -2 });
        x += (source.space * size) / 1000;
      } else {
        const draw = drawFont(pick.font, pick.entry);
        let index = fonts.findIndex((f) => f.id === draw.id && f.kind === draw.kind);
        if (index < 0) index = fonts.push(draw) - 1;
        glyphs.push({ gid: pick.entry[0], x, ch, font: index });
        if (ch === ' ') {
          x += (pick.entry[1] * size) / 1000;
        } else {
          x += ((pick.entry[1] + source.tracking) * size) / 1000;
          ink = x;
        }
      }
    });
    const lineHeight = (source.ascent + source.descent) * size;
    return {
      lines: [{ text: raw, start: 0, x: 0, width: x, inkWidth: ink }],
      width: x,
      height: lineHeight,
      lineHeight,
      ascent: above,
      font: borrowed.font,
      missing: borrowed.missing,
      underline: null,
      embedded: { fonts, glyphs },
    };
  }
  const base = layoutText(flat, style, null);
  // The stand-in's line box is made as tall as keeps the baseline `above` below its top: what CSS then does with that height.
  const vm = verticalMetrics(base.font, style);
  const asc = vm.ascent * size;
  const desc = vm.descent * size;
  const lineHeight = Math.max(0.2 * size, 2 * above - asc + desc);
  return { ...base, lineHeight, ascent: (lineHeight - asc - desc) / 2 + asc, height: base.lines.length * lineHeight };
}

/** The layout an object is drawn with, or null when it draws nothing. Stored objects may predate underline. */
export function layoutOf(obj: TextObject | CommentObject): Layout | null {
  if (drawableText(obj.text).replace(/[\r\n]/g, '') === '') return null;
  return textLayout(obj);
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
    // An edited line drawn in the document's own fonts needs a bundled one only for letters it borrows.
    if (!layout || (layout.embedded && !layout.embedded.glyphs.some((g) => g.font === -1))) continue;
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

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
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
  if (![x1, y1, x2, y2].every(within)) return null;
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
  if (![x, y, width, height].every(within)) return null;
  if (!isColour(fill)) return null;
  if (kind === 'whiteout' && fill.toUpperCase() !== '#FFFFFF') return null;
  return { id, type: 'redact', page: 0, kind, x, y, width, height, fill: kind === 'whiteout' ? '#FFFFFF' : fill };
}

/** An image, ink, shape or pen object: finite geometry, both sides at least `ITEM_MIN`, rotation normalised. */
function parseItem(value: Record<string, unknown>, id: string, x: number, y: number): PageObject | null {
  const { width, height, rotation } = value;
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || width < ITEM_MIN || height < ITEM_MIN) return null;
  if (!isFiniteNumber(rotation)) return null;
  if (![x, y, width, height].every(within)) return null;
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
  // A line (two ends) and a markup (quads) have no x and y, so they are parsed before the check.
  if (value.type === 'line') return parseLine(value, id);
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
  if (!isColour(color)) return null;
  if (!isRecord(style)) return null;
  const { font, bold, italic, size, align, underline } = style;
  const family = FONT_MENU.find((f) => f.id === font);
  if (!family) return null;
  if (typeof bold !== 'boolean' || typeof italic !== 'boolean') return null;
  if (!inRange(size, SIZE_MIN, SIZE_MAX)) return null;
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

const SOURCE_KEY_MAX = 64;
const SOURCE_TEXT_MAX = 10_000;
const SOURCE_TARGETS_MAX = 2000;
const SOURCE_FONTS_MAX = 8;
/** The most parts one Type 3 candidate face may list. */
const TYPE3_PARTS_MAX = 16;
const SOURCE_GLYPHS_MAX = 4096;
const FONT_NAME_MAX = 128;
const ANCHORS: readonly TextAnchor[] = ['left', 'center', 'right', 'decimal'];
const inRange = (v: unknown, lo: number, hi: number): v is number => isFiniteNumber(v) && v >= lo && v <= hi;
const within = (v: unknown): v is number => isFiniteNumber(v) && Math.abs(v) <= ITEM_LIMIT;

/**
 * One candidate font read from untrusted data: a 32 hex id, a name and at most 4,096 characters mapped to `[gid, advance]`
 * (a font program: no `kind`, no `parts`), or, with `kind: 'type3'`, 1 to 16 `parts` (32 lower case hex ids) and every
 * character mapped to `[code, advance, part]` (code an integer 0 to 255, part an index into `parts`). Unknown keys are dropped.
 */
function parseEmbeddedFont(value: unknown): EmbeddedFont | null {
  if (!isRecord(value)) return null;
  const { id, name, kind, parts, glyphs } = value;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return null;
  if (typeof name !== 'string' || name.length > FONT_NAME_MAX) return null;
  if (kind !== undefined && kind !== 'type3') return null;
  const type3 = kind === 'type3';
  let cleanParts: string[] | undefined;
  if (type3) {
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > TYPE3_PARTS_MAX) return null;
    if (!parts.every((p) => typeof p === 'string' && /^[0-9a-f]{32}$/.test(p))) return null;
    cleanParts = [...parts];
  } else if (parts !== undefined) return null;
  if (!isRecord(glyphs)) return null;
  const entries = Object.entries(glyphs);
  if (entries.length > SOURCE_GLYPHS_MAX) return null;
  const out: EmbeddedFont['glyphs'] = {};
  for (const [ch, entry] of entries) {
    if ([...ch].length !== 1) return null;
    if (!Array.isArray(entry) || entry.length !== (type3 ? 3 : 2)) return null;
    const [gid, adv, part] = entry;
    if (!Number.isInteger(gid) || gid < 0 || gid > (type3 ? 255 : 65_535)) return null;
    if (!inRange(adv, 0, 10_000)) return null;
    if (type3) {
      if (!Number.isInteger(part) || part < 0 || part >= cleanParts!.length) return null;
      out[ch] = [gid, adv, part];
    } else out[ch] = [gid, adv];
  }
  return cleanParts ? { id, name, kind: 'type3', parts: cleanParts, glyphs: out } : { id, name, glyphs: out };
}

/**
 * The source of an edited line read from untrusted data (stored edits, another tab), or null when anything is out of
 * range: key 1 to 64 characters, text at most 10,000, a box of finite ordered numbers within `ITEM_LIMIT`, a colour, 1 to
 * 2,000 targets, ascent and descent in 0 to 2 with a positive sum, a known anchor and point, at most 8 fonts of at most
 * 4,096 glyphs each (see `parseEmbeddedFont`), space 0 to 2,000, tracking -500 to 500 and a boolean `standIn`. Unknown
 * fields are dropped.
 */
export function parseSource(value: unknown): TextSource | null {
  if (!isRecord(value)) return null;
  const { key, text, box, mask, targets, ascent, descent, anchor, point, fonts, space, tracking, standIn } = value;
  if (typeof key !== 'string' || key.length < 1 || key.length > SOURCE_KEY_MAX) return null;
  if (typeof text !== 'string' || text.length > SOURCE_TEXT_MAX) return null;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(within) || box[0] > box[2] || box[1] > box[3]) return null;
  if (!isColour(mask)) return null;
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > SOURCE_TARGETS_MAX) return null;
  const cleanTargets: [number, number][] = [];
  for (const t of targets) {
    if (!Array.isArray(t) || t.length !== 2 || !within(t[0]) || !within(t[1])) return null;
    cleanTargets.push([t[0], t[1]]);
  }
  if (!inRange(ascent, 0, 2) || !inRange(descent, 0, 2) || ascent + descent <= 0) return null;
  if (!ANCHORS.includes(anchor as TextAnchor)) return null;
  if (point !== '.' && point !== ',' && point !== null) return null;
  if (!Array.isArray(fonts) || fonts.length > SOURCE_FONTS_MAX) return null;
  const cleanFonts: EmbeddedFont[] = [];
  for (const f of fonts) {
    const font = parseEmbeddedFont(f);
    if (!font) return null;
    cleanFonts.push(font);
  }
  if (!inRange(space, 0, 2000) || !inRange(tracking, -500, 500)) return null;
  if (typeof standIn !== 'boolean') return null;
  return {
    key,
    text,
    box: [box[0], box[1], box[2], box[3]],
    mask,
    targets: cleanTargets,
    ascent,
    descent,
    anchor: anchor as TextAnchor,
    point,
    fonts: cleanFonts,
    space,
    tracking,
    standIn,
  };
}

/** What an edit of `run` records of it: the run's own geometry, spacing and the candidate fonts (those of `fonts`, the page's `PageRuns.fonts`, it names). */
export function sourceFromRun(run: TextRun, fonts: Record<string, EmbeddedFont>): TextSource {
  return {
    key: run.key,
    text: run.text,
    box: [...run.box],
    mask: run.mask,
    targets: run.targets.map(([x, y]) => [x, y]),
    ascent: run.ascent,
    descent: run.descent,
    anchor: run.anchor,
    point: run.point,
    fonts: run.fonts.flatMap((id) => fonts[id] ?? []),
    space: run.space,
    tracking: run.tracking,
    standIn: !run.standIn.embedded,
  };
}

/**
 * The text box that edits `run` on `page` (0-based): its top-left at the run's `x` and the baseline minus the run's ascent,
 * a growing width, the stand-in family with the run's bold and italic, the run's size and colour, left aligned, not
 * underlined, the run's text, and the source that says what it replaces.
 */
export function editedTextObject(page: number, run: TextRun, fonts: Record<string, EmbeddedFont>): TextObject {
  return {
    id: newDocId(),
    type: 'text',
    page,
    x: run.x,
    y: run.baseline - run.ascent * run.size,
    width: null,
    text: run.text,
    style: { font: run.standIn.font, bold: run.standIn.bold, italic: run.standIn.italic, size: run.size, align: 'left', underline: false },
    color: run.color,
    source: sourceFromRun(run, fonts),
  };
}
