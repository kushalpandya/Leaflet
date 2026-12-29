// SPDX-License-Identifier: AGPL-3.0-only
// Lays text out into lines from the fonts' own advance widths. The overlay draws these lines on
// screen and the engine writes the same lines into the PDF, so line breaks and positions match.
// Kerning and ligatures are off in both places, so a line's width is the sum of its advances.
import { FONT_MENU, fontInfo, fontKey, type FontFamilyId, type FontStyle } from './fonts';
import metricsJson from './metrics.json' with { type: 'json' };

export type TextStyle = {
  font: FontFamilyId;
  bold: boolean;
  italic: boolean;
  size: number;
  align: 'left' | 'center' | 'right';
  /** The whole box underlined. Objects stored before underline existed lack it: read as false. */
  underline: boolean;
};

/**
 * One laid out line. `text` is exactly `original.slice(start, start + text.length)`, untouched;
 * draw `drawableText(text)`. `x` is from the box's left edge, in points; `width` is the line's advance;
 * `inkWidth` the advance without trailing white space (how far an underline runs).
 */
export type LaidLine = { text: string; start: number; x: number; width: number; inkWidth: number };

/**
 * A laid out box, in points. Line `i`'s baseline is `i * lineHeight + ascent` below the box's top.
 * `font` is the font actually used (after fallback); `missing` lists characters no bundled font has.
 * `underline`, when the style is underlined, is a filled rectangle under each line with drawn text:
 * its top `offset` below the baseline, `thickness` tall (the font's, at least 0.04 em, centred on
 * the font's position), from `line.x` for `line.inkWidth`.
 */
export type Layout = {
  lines: LaidLine[];
  width: number;
  height: number;
  lineHeight: number;
  ascent: number;
  font: FontFamilyId;
  missing: string[];
  underline: { offset: number; thickness: number } | null;
  /**
   * An edited line drawn letter by letter in the document's own fonts (see `textLayout`). `fonts` lists each font the
   * line draws candidate glyphs from, once, in first-use order: a program's id (`kind` `'program'`) or a Type 3 part's
   * id (`'type3'`). Per character: its glyph id (a Type 3 part's character code), its `x` from the line's start in
   * points, the character, and `font`, an index into `fonts`, `-1` for a stand-in glyph (borrowed: drawn in `font`
   * above, its glyph id resolved at save) or `-2` for a gap (a space no candidate has, `gid` -1).
   */
  embedded?: { fonts: { id: string; kind: 'program' | 'type3' }[]; glyphs: { gid: number; x: number; ch: string; font: number }[] };
};

/** As written by scripts/font-metrics.mjs. Widths are in font units; `runs` are `[first, ...widths]`. */
/** The thinnest underline, in em: thin enough for any text, thick enough to show when printed. */
const UNDERLINE_MIN_EM = 0.04;

type RawMetrics = {
  upm: number;
  ascender: number;
  descender: number;
  underlinePosition: number;
  underlineThickness: number;
  notdef: number;
  runs: number[][];
};

type FontMetrics = Omit<RawMetrics, 'runs'> & { widths: Map<number, number> };

const RAW = metricsJson as Record<string, RawMetrics>;
const cache = new Map<string, FontMetrics>();

/** The metrics for a font file, with widths unpacked into a map on first use. */
function metricsFor(font: FontFamilyId, style: FontStyle): FontMetrics {
  const key = fontKey(font, style);
  let m = cache.get(key);
  if (!m) {
    const raw = RAW[key];
    if (!raw) throw new Error(`no metrics for ${key}`);
    const widths = new Map<number, number>();
    for (const run of raw.runs) {
      for (let i = 1; i < run.length; i++) widths.set(run[0] + i - 1, run[i]);
    }
    const { upm, ascender, descender, underlinePosition, underlineThickness, notdef } = raw;
    m = { upm, ascender, descender, underlinePosition, underlineThickness, notdef, widths };
    cache.set(key, m);
  }
  return m;
}

/**
 * The font's ascender and descender (both positive) as fractions of the em, from `hhea`. The overlay
 * gives these to the browser (FontFace overrides) so every platform matches `Layout.ascent`.
 */
export function verticalMetrics(font: FontFamilyId, style: FontStyle): { ascent: number; descent: number } {
  const m = metricsFor(font, style);
  return { ascent: m.ascender / m.upm, descent: -m.descender / m.upm };
}

/**
 * Zero width format characters: soft hyphen, zero width space and joiners, direction marks, word
 * joiner and invisible operators, bidi isolates and the like, and the byte order mark. They take no
 * room, never pick a font, are never missing, and are not drawn.
 */
const INVISIBLE = /[\u00ad\u200b-\u200f\u2060-\u206f\ufeff]/g;

/** `text` without zero width format characters (see INVISIBLE). The engine draws text through this. */
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

/** Canonical composition (NFC), so `e` plus a combining acute is measured and drawn as `é`. Use at input too. */
export function normalizeText(text: string): string {
  return text.normalize('NFC');
}

/** A tab is drawn as four spaces (no tab stops). */
const TAB = '    ';

/**
 * Text as it is stored: composed (NFC) and with tabs as four spaces, so the box shows exactly what
 * is measured and drawn. Use for everything typed, pasted or read back from a file.
 */
export function inputText(text: string): string {
  return normalizeText(text).replaceAll('\t', TAB);
}

/** What a line's text looks like when drawn: invisible characters dropped, NFC, tabs as four spaces. */
export function drawableText(text: string): string {
  return normalizeText(stripInvisible(text)).replaceAll('\t', TAB);
}

const isNewLine = (cp: number) => cp === 0x0a || cp === 0x0d;

/** The advance of one character in 1/1000 em (the missing glyph's for characters the font lacks). */
export function advance(font: FontFamilyId, style: FontStyle, char: string): number {
  const m = metricsFor(font, style);
  const cp = char.codePointAt(0) ?? 0;
  return ((m.widths.get(cp) ?? m.notdef) * 1000) / m.upm;
}

/** Whether the font has every character `text` draws (new lines and invisible characters aside). */
export function hasGlyphs(font: FontFamilyId, style: FontStyle, text: string): boolean {
  const { widths } = metricsFor(font, style);
  for (const ch of drawableText(text)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (!isNewLine(cp) && !widths.has(cp)) return false;
  }
  return true;
}

/**
 * The font to draw with: the style's font if it has every character, else the first menu font of the
 * same kind that does, else the first of any kind. Characters no font has are left out of the check
 * (and reported as missing), so one unsupported character doesn't stop the fallback for the rest.
 */
export function chooseFont(text: string, style: TextStyle): { font: FontFamilyId; missing: string[] } {
  const chars = new Set<string>();
  for (const ch of drawableText(text)) if (!isNewLine(ch.codePointAt(0) ?? 0)) chars.add(ch);
  const missing = [...chars].filter((ch) => !FONT_MENU.some((f) => hasGlyphs(f.id, style, ch)));
  for (const ch of missing) chars.delete(ch);
  const needed = [...chars].join('');
  if (hasGlyphs(style.font, style, needed)) return { font: style.font, missing };
  const kind = fontInfo(style.font).kind;
  const fallback =
    FONT_MENU.find((f) => f.kind === kind && hasGlyphs(f.id, style, needed)) ??
    FONT_MENU.find((f) => hasGlyphs(f.id, style, needed));
  return { font: fallback?.id ?? style.font, missing };
}

/** A span of the original text: `[start, end)` as UTF-16 indices. */
type Span = { start: number; end: number };

/**
 * Lays `text` out in `style`. With `width` null the box grows: one line per paragraph, as wide as the
 * widest. Otherwise lines wrap at spaces and tabs (the white space at a wrap belongs to no line), and
 * a word wider than the box breaks between graphemes. Lines keep the original text, so `start` indexes
 * into it; measuring, font choice and `missing` use `drawableText`. Line height is 1.2 times the size.
 */
export function layoutText(text: string, style: TextStyle, width: number | null): Layout {
  const { font, missing } = chooseFont(text, style);
  const m = metricsFor(font, style);
  const scale = style.size / m.upm;
  const measure = (s: string) => {
    let units = 0;
    for (const ch of drawableText(s)) units += m.widths.get(ch.codePointAt(0) ?? 0) ?? m.notdef;
    return units * scale;
  };

  const spans: Span[] = [];
  const breaks = /\r\n|\r|\n/g;
  let from = 0;
  for (;;) {
    const found = breaks.exec(text);
    const end = found ? found.index : text.length;
    if (width === null) spans.push({ start: from, end });
    else spans.push(...wrap(text, from, end, width, measure));
    if (!found) break;
    from = found.index + found[0].length;
  }

  const measured = spans.map(({ start, end }) => {
    const t = text.slice(start, end);
    return { text: t, start, width: measure(t), inkWidth: measure(drawableText(t).replace(/\s+$/u, '')) };
  });
  const boxWidth = width ?? Math.max(0, ...measured.map((l) => l.width));
  const lines = measured.map((l) => ({ ...l, x: alignX(style.align, boxWidth, l.width) }));

  const lineHeight = 1.2 * style.size;
  const asc = m.ascender * scale;
  const desc = -m.descender * scale;
  // Where CSS puts the baseline in a line box of this height: half the leading, then the ascender.
  const ascent = (lineHeight - asc - desc) / 2 + asc;
  // post's underline position is the centre of the stroke, above the baseline when positive. Some
  // fonts' strokes are hairlines (Playfair Display 0.02 em): at least 0.04 em, kept centred there.
  let underline: Layout['underline'] = null;
  if (style.underline === true) {
    const thickness = Math.max(m.underlineThickness * scale, UNDERLINE_MIN_EM * style.size);
    underline = { offset: -m.underlinePosition * scale - thickness / 2, thickness };
  }
  return { lines, width: boxWidth, height: lines.length * lineHeight, lineHeight, ascent, font, missing, underline };
}

function alignX(align: TextStyle['align'], boxWidth: number, lineWidth: number): number {
  if (align === 'right') return boxWidth - lineWidth;
  if (align === 'center') return (boxWidth - lineWidth) / 2;
  return 0;
}

/** Room for rounding when a line is exactly as wide as the box. */
const EPSILON = 1e-9;

let segmenter: Intl.Segmenter | undefined;

/** Splits text into user-perceived characters, so a break never splits an accent from its letter. */
function graphemes(text: string): { segment: string; index: number }[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text), ({ segment, index }) => ({ segment, index }));
}

/** Greedy wrapping of the paragraph `text.slice(start, end)` into line spans. */
function wrap(text: string, start: number, end: number, width: number, measure: (s: string) => number): Span[] {
  const out: Span[] = [];
  let line: Span | null = null;
  let lineWidth = 0;
  let space: Span | null = null;
  let spaceWidth = 0;
  // White space at the start of a paragraph is kept, as indentation; elsewhere a wrap consumes it.
  let atStart = true;

  /** Places a span on an empty line, breaking it between graphemes if it is wider than the box. */
  const place = (span: Span, spanWidth: number) => {
    if (spanWidth <= width + EPSILON) {
      line = span;
      lineWidth = spanWidth;
      return;
    }
    let chunk: Span | null = null;
    let chunkWidth = 0;
    for (const g of graphemes(text.slice(span.start, span.end))) {
      const at = span.start + g.index;
      const gw = measure(g.segment);
      if (chunk && chunkWidth + gw > width + EPSILON) {
        out.push(chunk);
        chunk = null;
      }
      if (!chunk) {
        chunk = { start: at, end: at };
        chunkWidth = 0;
      }
      chunk.end = at + g.segment.length;
      chunkWidth += gw;
    }
    line = chunk;
    lineWidth = chunkWidth;
  };

  const paragraph = text.slice(start, end);
  for (const match of paragraph.matchAll(/[ \t]+|[^ \t]+/g)) {
    const token: Span = { start: start + match.index, end: start + match.index + match[0].length };
    const tokenWidth = measure(match[0]);
    if (match[0][0] === ' ' || match[0][0] === '\t') {
      space = token;
      spaceWidth = tokenWidth;
      continue;
    }
    if (atStart) {
      if (space && spaceWidth + tokenWidth <= width + EPSILON) {
        place({ start: space.start, end: token.end }, spaceWidth + tokenWidth);
      } else {
        // Indentation that doesn't fit with the word gets a line of its own.
        if (space) {
          place(space, spaceWidth);
          if (line) out.push(line);
        }
        place(token, tokenWidth);
      }
      atStart = false;
    } else if (line && lineWidth + spaceWidth + tokenWidth <= width + EPSILON) {
      line = { start: line.start, end: token.end };
      lineWidth += spaceWidth + tokenWidth;
    } else {
      if (line) out.push(line);
      place(token, tokenWidth);
    }
    space = null;
    spaceWidth = 0;
  }
  if (space) {
    // White space ending the paragraph stays if it fits, as it would before the next word.
    if (atStart) place(space, spaceWidth);
    else if (line && lineWidth + spaceWidth <= width + EPSILON) line = { start: line.start, end: space.end };
  }
  out.push(line ?? { start, end: start });
  return out;
}
