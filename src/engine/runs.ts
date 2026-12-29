// SPDX-License-Identifier: AGPL-3.0-only
// The page's own text as runs a person can pick and edit, and the embedded fonts that can draw new text in
// the same face. Worker side: everything MuPDF made lives only for the call, except the document's font index
// and the `Font`s made from its programs (`TextFonts`, freed when the document closes).
//
// A run is read from a walk of the page's drawing (glyph ids, fonts, exact positions) joined with MuPDF's structured
// text (boxes and colours). The grouping, spacing, alignment and colour rules are pure functions over plain data.
import { Buffer, ColorSpace, Device, DocumentWriter, Font, Matrix, Text, type PDFDocument, type PDFObject } from 'mupdf';
import { fontInfo, type FontFamilyId } from '../text/fonts';
import { direct, numberOf, release, subtypeOf } from './pdfobj';
import { boundedDecode } from './record';
import { renderPage } from './render';
import { sha256Hex } from './sha256';
import { CHARPROC_MAX, TYPE3_MAX, fontMatrixOk, readCharProc } from './type3';
import { PAGE_GLYPHS_MAX, type EmbeddedFont, type PageRuns, type TextAnchor, type TextRun } from './types';

/** Runs at most this wide between one glyph's advance end and the next origin (em), ... */
export const RUN_GAP_EM = 1;
/** ... and at most this far back (em). */
export const RUN_BACK_EM = 0.25;
/** A gap of at least this (em) with no space glyph is a space in the text. */
export const SPACE_GAP_EM = 0.15;
/** The most glyphs in one run (a longer line is split). */
export const RUN_GLYPHS_MAX = 2000;
/** The most runs a page gives. */
export const RUNS_MAX = 4000;
/** The first this many pages' fonts and glyphs are read for coverage. */
export const SCAN_PAGES = 300;
/** Form XObjects are followed this deep when looking for fonts. */
export const FONT_DEPTH = 8;
/** At most this many candidate fonts per run. */
export const CANDIDATES_MAX = 8;
/** At most this many characters in one font's map. */
export const MAP_GLYPHS_MAX = 4096;
/** The most glyph ids one outline request may name. */
export const OUTLINES_MAX = 4096;
/** A target sits this far above the baseline (em). */
const TARGET_EM = 0.25;
/** Used when the structured text has no character for a glyph: its box runs this far above and below the baseline (em). */
const FALLBACK_ASCENT = 0.8;
const FALLBACK_DESCENT = 0.2;
/** Font names are cut to this many characters (MuPDF's `Font.getName`). */
const NAME_MAX = 31;
/** The most pixels sampled from a run's box for its mask colour. */
const MASK_SAMPLES = 40_000;
/** A pair of glyphs deviating more than this (1/1000 em) from its nominal advance says nothing about tracking. */
const TRACKING_PAIR_MAX = 100;
/** A font program decoded larger than this (bytes) is not reused. */
export const PROGRAM_MAX = 16 * 1024 * 1024;
/** At most this many distinct fonts in one page's answer. */
export const FONTS_MAX = 64;
/** A Type 3 face lists at most this many parts (what `parseSource` accepts). */
export const FACE_PARTS_MAX = 16;
/** Most bytes all the Type 3 char procs of one document decode to, in all; once spent, further parts are not eligible. */
export const TYPE3_DOC_MAX = 64 * 1024 * 1024;
/** A Type 3 font has codes 0 to 255. */
const CODES_MAX = 256;
/** Float noise allowed in comparisons. */
const EPS = 1e-9;

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers

/** One glyph of the page's drawing, in view space. `advance` is in em, `text` the characters it stands for (a ligature has several). */
export type RunGlyph = {
  font: string;
  x: number;
  baseline: number;
  size: number;
  advance: number;
  gid: number;
  text: string;
  color: string | null;
  upright: boolean;
};

const isSpace = (g: RunGlyph): boolean => g.text.trim() === '';

/** True when two glyphs have one size (within 0.1%) and one baseline (within `max(0.01, 0.005 * size)`). */
function sameLine(a: RunGlyph, b: RunGlyph): boolean {
  return Math.abs(b.size - a.size) <= 0.001 * a.size && Math.abs(b.baseline - a.baseline) <= Math.max(0.01, 0.005 * a.size);
}

function joins(prev: RunGlyph, cur: RunGlyph): boolean {
  if (prev.font !== cur.font || prev.color !== cur.color || !sameLine(prev, cur)) return false;
  const gap = cur.x - (prev.x + prev.advance * prev.size);
  return gap <= RUN_GAP_EM * prev.size + EPS && gap >= -RUN_BACK_EM * prev.size - EPS;
}

/**
 * Groups glyphs, in content order, into runs: the same font, size, colour and baseline, no gap wider than 1 em and
 * no step back of more than 0.25 em. A glyph that isn't upright breaks the run and is left out. A run is at most
 * `RUN_GLYPHS_MAX` glyphs (a longer one is split), its leading and trailing space glyphs are cut, a run of only white
 * space is dropped, and at most `maxRuns` come back.
 */
export function groupGlyphs<T extends RunGlyph>(glyphs: T[], maxRuns = RUNS_MAX): T[][] {
  const runs: T[][] = [];
  let run: T[] = [];
  const flush = (): void => {
    // Leading and trailing space glyphs are blank: the run (its x, width, key and targets) starts and ends at ink.
    let from = 0;
    let to = run.length;
    while (from < to && isSpace(run[from])) from++;
    while (to > from && isSpace(run[to - 1])) to--;
    if (to > from) runs.push(run.slice(from, to));
    run = [];
  };
  for (const g of glyphs) {
    if (runs.length >= maxRuns) break;
    if (!g.upright) {
      flush();
      continue;
    }
    if (run.length > 0 && (run.length >= RUN_GLYPHS_MAX || !joins(run[run.length - 1], g))) flush();
    run.push(g);
  }
  if (runs.length < maxRuns) flush();
  return runs.slice(0, maxRuns);
}

/**
 * A run's text, and the x of each of its characters (one per code point, view space): a ligature's characters
 * share its glyph's x, and a space is inserted, at the end of the glyph before it, where a gap of 0.15 em or more
 * has no space glyph.
 */
export function runText(glyphs: RunGlyph[]): { text: string; xs: number[] } {
  let text = '';
  const xs: number[] = [];
  glyphs.forEach((g, i) => {
    if (i > 0) {
      const prev = glyphs[i - 1];
      const end = prev.x + prev.advance * prev.size;
      if (g.x - end >= SPACE_GAP_EM * g.size - EPS && !isSpace(prev) && !isSpace(g)) {
        text += ' ';
        xs.push(end);
      }
    }
    for (const ch of g.text) {
      text += ch;
      xs.push(g.x);
    }
  });
  return { text, xs };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * `space` and `tracking`, in 1/1000 em. Space: the median advance of the run's space glyphs, else the median of its
 * gaps of at least 0.15 em, else `fontSpace` (the font's space glyph as the document draws it), else 250. Tracking: the
 * median of actual minus nominal advance between consecutive glyphs that are not spaces, clamped to -200..200 and
 * rounded (0 under one unit, which is rounding in the PDF's widths), 0 when there are fewer than two such pairs.
 */
export function spacingOf(glyphs: RunGlyph[], fontSpace: number | null): { space: number; tracking: number } {
  const spaces = glyphs.filter(isSpace).map((g) => g.advance * 1000);
  const gaps: number[] = [];
  const deltas: number[] = [];
  for (let i = 1; i < glyphs.length; i++) {
    const prev = glyphs[i - 1];
    const cur = glyphs[i];
    const gap = (cur.x - (prev.x + prev.advance * prev.size)) / prev.size;
    if (gap >= SPACE_GAP_EM - EPS) gaps.push(gap * 1000);
    if (!isSpace(prev) && !isSpace(cur)) {
      // A pair that is off by more than 0.1 em is a word gap or a kerning jump, not tracking.
      const delta = ((cur.x - prev.x) / prev.size - prev.advance) * 1000;
      if (Math.abs(delta) <= TRACKING_PAIR_MAX + EPS) deltas.push(delta);
    }
  }
  const raw = spaces.length > 0 ? median(spaces) : gaps.length > 0 ? median(gaps) : (fontSpace ?? 250);
  const space = clamp(Math.round(raw * 100) / 100, 0, 2000);
  // Under one unit is the rounding of PDF widths (to whole 1/1000 em) against the font's own, not tracking.
  const typical = deltas.length >= 2 ? clamp(median(deltas), -200, 200) : 0;
  const tracking = Math.abs(typical) < 1 ? 0 : Math.round(typical);
  return { space, tracking };
}

/** The decimal separator of a number a run ends in (one to four digits after it, white space at the end ignored), and the x of that character. */
export function separatorOf(text: string, xs: number[]): { point: '.' | ','; x: number } | null {
  const trimmed = text.trimEnd();
  const match = /[.,]\d{1,4}$/.exec(trimmed);
  if (!match) return null;
  const x = xs[Array.from(trimmed.slice(0, match.index)).length];
  return x === undefined ? null : { point: match[0][0] as '.' | ',', x };
}

/** What alignment needs of a run (all in view space). */
export type AnchorItem = { text: string; x: number; width: number; baseline: number; size: number; point: '.' | ',' | null; pointX: number | null };

/**
 * The edge each run keeps when its width changes. Neighbours are the up to two nearest runs above and two below (by
 * baseline, more than half an em off so a run on the same line is no neighbour) within 3 em, of a size within 30%
 * and whose extent overlaps or touches the run's, all within the tolerance `max(0.5, 0.05 * size)`.
 * Decimal: the run ends in a number and a neighbour's separator lines up while that neighbour's own edges do not
 * (columns whose right or left edges line up are right or left). Right: a neighbour's right edge matches and none
 * of the left edges do. Centre: a neighbour's centre matches and no left or right edge does, or there are no
 * neighbours and the run's centre is within 1 pt of the page's. Left otherwise.
 */
export function inferAnchors(items: AnchorItem[], pageWidth: number): { anchor: TextAnchor; point: '.' | ',' | null }[] {
  const order = items.map((_, i) => i).sort((a, b) => items[a].baseline - items[b].baseline);
  const at = new Array<number>(items.length);
  order.forEach((index, position) => (at[index] = position));
  return items.map((item, i) => {
    const tol = Math.max(0.5, 0.05 * item.size);
    const right = item.x + item.width;
    const neighbours: AnchorItem[] = [];
    const consider = (step: 1 | -1): void => {
      let found = 0;
      for (let p = at[i] + step; p >= 0 && p < order.length && found < 2; p += step) {
        const other = items[order[p]];
        const dy = Math.abs(other.baseline - item.baseline);
        if (dy > 3 * item.size) break;
        if (dy <= 0.5 * item.size) continue;
        if (Math.abs(other.size - item.size) > 0.3 * Math.max(other.size, item.size)) continue;
        if (other.x - tol > right || other.x + other.width + tol < item.x) continue;
        neighbours.push(other);
        found++;
      }
    };
    consider(-1);
    consider(1);
    const leftOf = (n: AnchorItem): boolean => Math.abs(n.x - item.x) <= tol;
    const rightOf = (n: AnchorItem): boolean => Math.abs(n.x + n.width - right) <= tol;
    const left = neighbours.some(leftOf);
    const rightMatch = neighbours.some(rightOf);
    const decimal =
      item.point !== null &&
      item.pointX !== null &&
      neighbours.some((n) => n.point === item.point && n.pointX !== null && Math.abs(n.pointX - item.pointX!) <= tol && !leftOf(n) && !rightOf(n));
    if (decimal) return { anchor: 'decimal', point: item.point };
    if (rightMatch && !left) return { anchor: 'right', point: null };
    const centre = item.x + item.width / 2;
    const centred = neighbours.some((n) => Math.abs(n.x + n.width / 2 - centre) <= tol);
    if ((centred && !left && !rightMatch) || (neighbours.length === 0 && Math.abs(centre - pageWidth / 2) <= 1)) return { anchor: 'center', point: null };
    return { anchor: 'left', point: null };
  });
}

const hex2 = (v: number): string => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0').toUpperCase();
const hexOf = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** `#RRGGBB` for a device colour of 1 (grey), 3 (RGB) or 4 (CMYK, converted naively) components; null for anything else. */
export function deviceHex(color: ArrayLike<number>): string | null {
  const c = Array.from(color);
  if (c.some((v) => !Number.isFinite(v))) return null;
  if (c.length === 1) return hexOf(c[0] * 255, c[0] * 255, c[0] * 255);
  if (c.length === 3) return hexOf(c[0] * 255, c[1] * 255, c[2] * 255);
  if (c.length === 4) return hexOf((1 - c[0]) * (1 - c[3]) * 255, (1 - c[1]) * (1 - c[3]) * 255, (1 - c[2]) * (1 - c[3]) * 255);
  return null;
}

/**
 * The paper under a box: the most common colour among the render's pixels inside it (view-space `box`, `scale` pixels
 * per point), colours grouped at 5 bits per channel, the mean of the winning group returned. At most about
 * `MASK_SAMPLES` pixels are looked at. White for an empty box.
 */
export function modeColor(data: Uint8ClampedArray, width: number, height: number, box: [number, number, number, number], scale: number): string {
  const x0 = Math.max(0, Math.floor(box[0] * scale));
  const y0 = Math.max(0, Math.floor(box[1] * scale));
  const x1 = Math.min(width, Math.ceil(box[2] * scale));
  const y1 = Math.min(height, Math.ceil(box[3] * scale));
  if (!(x1 > x0 && y1 > y0)) return '#FFFFFF';
  const stride = Math.max(1, Math.ceil(Math.sqrt(((x1 - x0) * (y1 - y0)) / MASK_SAMPLES)));
  const groups = new Map<number, { n: number; r: number; g: number; b: number }>();
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { n: 0, r: 0, g: 0, b: 0 }));
      group.n++;
      group.r += r;
      group.g += g;
      group.b += b;
      if (!best || group.n > best.n) best = group;
    }
  }
  return best ? hexOf(best.r / best.n, best.g / best.n, best.b / best.n) : '#FFFFFF';
}

/** Bundled families by name, in the order they are looked for (the longer name first). Names are compared lower case without spaces or hyphens. */
const FAMILIES: readonly [string, FontFamilyId][] = [
  ['inter', 'inter'],
  ['robotomono', 'roboto-mono'],
  ['roboto', 'roboto'],
  ['opensans', 'open-sans'],
  ['lora', 'lora'],
  ['merriweather', 'merriweather'],
  ['playfairdisplay', 'playfair-display'],
  ['caveat', 'caveat'],
  ['arimo', 'arimo'],
  ['tinos', 'tinos'],
  ['cousine', 'cousine'],
];

const SUBSET_TAG = /^[A-Z]{6}\+/;
/** Names (lower case, no spaces) of Apple's system fonts: San Francisco in its text, display, UI and compact cuts. */
const APPLE_SYSTEM = /^(\.?sfns|sfpro|sfui|sfcompact|\.applesystemuifont|-apple-?system|system-ui|sanfrancisco)/;
const stripTag = (name: string): string => name.replace(SUBSET_TAG, '');

/**
 * The bundled family and style closest to a font: by name first (Apple's system font names, `.SFNS`, `SFPro`, `SFUI`,
 * `SFCompact`, `.AppleSystemUIFont`, `-apple-system`, `system-ui` and `SanFrancisco`, are Inter and `SFMono` Roboto Mono;
 * otherwise a name that starts with a bundled family's name, which then ends at punctuation or a capital), else by kind
 * (monospace is Cousine, serif Tinos, anything else Arimo, metric-compatible with Helvetica and Arial); bold and
 * italic from the descriptor's `/Flags` (ForceBold bit 19, Italic bit 7) or the name. A family without italic gets none.
 */
export function standInFor(names: string[], flags: number): { font: FontFamilyId; bold: boolean; italic: boolean } {
  const cleaned = names.map(stripTag);
  let font: FontFamilyId | null = null;
  for (const name of cleaned.map((n) => n.replace(/\s/g, ''))) {
    const lower = name.toLowerCase();
    // Apple's system font (what Chrome writes as Type 3 fonts) is Inter's nearest relative, its monospace Roboto Mono.
    if (/^\.?sfmono/.test(lower)) font = 'roboto-mono';
    else if (APPLE_SYSTEM.test(lower)) font = 'inter';
    if (font) break;
    // The name starts with the family's, which then ends there, at a punctuation mark or at a capital (`Interstate` is no Inter).
    font = FAMILIES.find(([part]) => lower.startsWith(part) && !/[a-z0-9]/.test(name[part.length] ?? ' '))?.[1] ?? null;
    if (font) break;
  }
  if (!font) {
    const lower = cleaned.map((n) => n.toLowerCase());
    const mono =
      (flags & 1) !== 0 || lower.some((n) => /courier|consol|menlo|monospace/.test(n)) || cleaned.some((n) => /Mono(?![a-z])|(?<![A-Za-z])mono(?![a-z])/.test(n));
    const serif =
      (flags & 2) !== 0 || lower.some((n) => /times|georgia|garamond|cambria|book|minion|palatino|baskerville/.test(n) || (/serif/.test(n) && !/sans/.test(n)));
    font = mono ? 'cousine' : serif ? 'tinos' : 'arimo';
  }
  const lower = cleaned.map((n) => n.toLowerCase());
  const bold = (flags & (1 << 18)) !== 0 || lower.some((n) => /bold|black|heavy|semibold|demi/.test(n));
  const italic = ((flags & (1 << 6)) !== 0 || lower.some((n) => /italic|oblique/.test(n))) && fontInfo(font).hasItalic;
  return { font, bold, italic };
}

/**
 * What a document's drawing teaches about a font: `[character, glyph id, advance in 1/1000 em]` for every glyph that
 * is exactly one character (a ligature, or a glyph with no known character, teaches nothing). `advance` is in em.
 * A glyph whose advance is not within 0 to 10,000 (a negative CFF width, a hostile hmtx) teaches nothing either: a
 * source holding it would fail `parseSource`, and one bad entry must not make every line of its font uneditable.
 */
export function mapEntries(glyphs: { gid: number; text: string; advance: number }[]): [string, number, number][] {
  const out: [string, number, number][] = [];
  for (const g of glyphs) {
    if (g.gid < 0 || g.text === '\uFFFD' || Array.from(g.text).length !== 1) continue;
    const advance = Math.round(g.advance * 100_000) / 100;
    if (!(advance >= 0 && advance <= 10_000)) continue;
    out.push([g.text, g.gid, advance]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The font index

type FontKind = 'truetype' | 'cff' | 'opentype' | 'type1' | 'type3' | 'none';

/** One font dictionary: the names MuPDF may call it (cut to 31 characters), what its program is, and the descriptor's flags. */
type FontEntry = {
  name: string;
  names: string[];
  kind: FontKind;
  flags: number;
  program: PDFObject | null;
  programNumber: number | null;
  /** The font dictionary and, when it is an indirect object, its number (what a Type 3 part is found by). */
  dict: PDFObject;
  number: number | null;
};

/** What the document draws with a font, learnt from its glyphs: shared by programs and Type 3 faces. */
type Mapped = {
  /** Character to `[gid, advance]` (a Type 3 face: `[code, advance, part]`, the part's object number), the advance in 1/1000 em as the document draws it (learnt from pitches, else the font's). */
  glyphs: Map<string, number[]>;
  /** The font's own advance per character (1/1000 em): what pitches are judged against. */
  base: Map<string, number>;
  /** The pitches seen after each character (1/1000 em, rounded) and how often. */
  pitches: Map<string, Map<number, number>>;
  /** Its names (no subset tag, lower case). */
  names: Set<string>;
};

/** An embedded font program in this document, by id: its names (no subset tag, lower case) and what the document draws with it. */
type Program = Mapped & { id: string; program: PDFObject; name: string };

/**
 * A Type 3 face: the eligible parts (font dictionaries) that share one full descriptor `/FontName` (or one dictionary
 * with none), by key `type3:<FontName>` or `type3:#<object number>`. Its map is as a program's, but a character's entry
 * also names the part its code lives in: a code means a letter only within its part.
 */
type Face = Mapped & { key: string; name: string };

/**
 * What a glyph's font turned out to be, found by name among the page's font dictionaries. `face`: a key for glyphs of one
 * face drawn through several font dictionaries (see `type3Resolved`), else absent; `program` is then that key too.
 */
type Resolved = { names: string[]; flags: number; embedded: boolean; program: string | null; skip: boolean; face?: string };
/** A glyph's font found as one dictionary of a Type 3 face; `part`: its object number when it is an eligible part. */
type SplitResolved = Resolved & { part: number | null };

/** One eligible Type 3 font dictionary ("part"): see `readType3Part`. `procs`: code to decoded char proc bytes, eligible codes only. */
export type Type3Part = {
  id: string;
  number: number;
  dict: PDFObject;
  matrix: number[];
  firstChar: number;
  widths: number[];
  procs: Map<number, Uint8Array>;
};

const textOf = (obj: PDFObject): string | null => {
  const d = direct(obj);
  return d.isName() ? d.asName() : d.isString() ? d.asString() : null;
};

function readEntry(ref: PDFObject): FontEntry | null {
  const font = direct(ref);
  if (!font.isDictionary()) return null;
  const subtype = subtypeOf(font);
  let face = font;
  if (subtype === 'Type0') {
    const kids = direct(font.get('DescendantFonts'));
    const first = kids.isArray() && kids.length > 0 ? direct(kids.get(0)) : null;
    if (first?.isDictionary()) face = first;
  }
  const descriptor = direct(face.get('FontDescriptor'));
  const described = descriptor.isDictionary() ? textOf(descriptor.get('FontName')) : null;
  const base = textOf(font.get('BaseFont'));
  const faceBase = textOf(face.get('BaseFont'));
  const names: string[] = [];
  for (const n of [described, base, faceBase]) if (n && !names.includes(n.slice(0, NAME_MAX))) names.push(n.slice(0, NAME_MAX));
  let kind: FontKind = 'none';
  let program: PDFObject | null = null;
  if (subtype === 'Type3') kind = 'type3';
  else if (descriptor.isDictionary()) {
    const f2 = descriptor.get('FontFile2');
    const f3 = descriptor.get('FontFile3');
    const f1 = descriptor.get('FontFile');
    if (!f2.isNull()) [kind, program] = ['truetype', f2];
    else if (!f3.isNull()) {
      const st = subtypeOf(direct(f3));
      [kind, program] = [st === 'OpenType' ? 'opentype' : st === 'Type1C' || st === 'CIDFontType0C' ? 'cff' : 'type1', f3];
    } else if (!f1.isNull()) [kind, program] = ['type1', f1];
  }
  const flags = descriptor.isDictionary() && direct(descriptor.get('Flags')).isNumber() ? direct(descriptor.get('Flags')).asNumber() : 0;
  return { name: described ?? faceBase ?? base ?? '', names, kind, flags, program, programNumber: program ? numberOf(program) : null, dict: font, number: numberOf(ref) };
}

const reusable = (e: FontEntry): boolean => (e.kind === 'truetype' || e.kind === 'cff' || e.kind === 'opentype') && e.programNumber !== null;

/** The decoded bytes of a font program stream; throws `program-too-large` past `max` bytes decoded. */
export function readProgram(program: PDFObject, max = PROGRAM_MAX): Uint8Array {
  const buffer = program.readStream();
  try {
    if (buffer.getLength() > max) throw new Error('program-too-large');
    return buffer.asUint8Array().slice();
  } finally {
    buffer.destroy();
  }
}

/**
 * Per open document: the font index (the font dictionaries of the first 300 pages, found when first needed), each
 * program's id and the characters the document draws with it, and the `Font`s made from programs. `destroy` frees
 * the `Font`s; call it when the document closes.
 */
export class TextFonts {
  /** Font dictionaries by object number (null: not a usable font). */
  readonly entries = new Map<number, FontEntry | null>();
  /** The font dictionaries each page reaches, by page index. */
  readonly pages = new Map<number, FontEntry[]>();
  /** Program ids by the program's object number (null: unreadable). */
  readonly ids = new Map<number, string | null>();
  /** Programs by id. */
  readonly programs = new Map<string, Program>();
  /** Type 3 parts by object number (null: not eligible). */
  readonly parts = new Map<number, Type3Part | null>();
  /** Eligible Type 3 parts by id. */
  readonly partsById = new Map<string, Type3Part>();
  /** The char procs of every Type 3 dictionary, decoded once each, and the document's decoding budget. */
  readonly type3: Type3Cache = newType3Cache();
  /** Type 3 faces by key. */
  readonly faces = new Map<string, Face>();
  /** What each MuPDF name of a Type 3 font (`Type3 (<n> 0 R)`) resolved to (`type3Resolved`). */
  readonly type3Names = new Map<string, SplitResolved | null>();
  /** `Font`s made from programs, by id. */
  readonly loaded = new Map<string, Font>();
  /** Pages whose glyphs are in the maps. */
  readonly mapped = new Set<number>();
  othersMapped = false;
  indexed = false;
  /** Every page past the first 300 has had its fonts made known (the last resort of `fontFor`). */
  fullyIndexed = false;
  /** The same two steps for Type 3 parts (`type3PartFor`). */
  partsIndexed = false;
  partsFullyIndexed = false;

  constructor(readonly doc: PDFDocument) {}

  destroy(): void {
    const fonts = [...this.loaded.values()];
    this.loaded.clear();
    this.entries.clear();
    this.pages.clear();
    this.ids.clear();
    this.programs.clear();
    this.parts.clear();
    this.partsById.clear();
    this.type3.procs.clear();
    this.faces.clear();
    this.type3Names.clear();
    this.mapped.clear();
    release(...fonts);
  }
}

/** The font dictionaries page `index` reaches through its resources (inherited ones included) and, to depth 8, those of its form XObjects. */
function pageFontEntries(fonts: TextFonts, index: number): FontEntry[] {
  const known = fonts.pages.get(index);
  if (known) return known;
  const out: FontEntry[] = [];
  const seenFonts = new Set<number>();
  const seenForms = new Set<number>();
  const visit = (resources: PDFObject, depth: number): void => {
    const r = direct(resources);
    if (!r.isDictionary()) return;
    const list = direct(r.get('Font'));
    if (list.isDictionary()) {
      list.forEach((ref) => {
        const n = numberOf(ref);
        if (n !== null) {
          if (seenFonts.has(n)) return;
          seenFonts.add(n);
        }
        let entry: FontEntry | null | undefined = n === null ? undefined : fonts.entries.get(n);
        if (entry === undefined) {
          try {
            entry = readEntry(ref);
          } catch {
            entry = null;
          }
          if (n !== null) fonts.entries.set(n, entry);
        }
        if (entry) out.push(entry);
      });
    }
    const forms = direct(r.get('XObject'));
    if (depth < FONT_DEPTH && forms.isDictionary()) {
      forms.forEach((ref) => {
        const n = numberOf(ref);
        if (n !== null) {
          if (seenForms.has(n)) return;
          seenForms.add(n);
        }
        const form = direct(ref);
        if (form.isDictionary() && subtypeOf(form) === 'Form') visit(form.get('Resources'), depth + 1);
      });
    }
  };
  const page = fonts.doc.findPage(index);
  visit(page.getInheritable('Resources'), 0);
  fonts.pages.set(index, out);
  return out;
}

/** The id of a program: the first 32 hex characters of the SHA-256 of its decoded bytes, computed once; null when it can't be read. */
function programId(fonts: TextFonts, entry: FontEntry): string | null {
  const number = entry.programNumber;
  if (number === null || !entry.program) return null;
  if (fonts.ids.has(number)) return fonts.ids.get(number)!;
  let id: string | null = null;
  try {
    const bytes = readProgram(entry.program);
    if (bytes.length > 0) id = sha256Hex(bytes).slice(0, 32);
  } catch {
    id = null;
  }
  fonts.ids.set(number, id);
  return id;
}

const nameKey = (name: string): string => stripTag(name).toLowerCase();

/** The program of a reusable font dictionary (made known on first use), null when it has none or can't be read. */
function programOf(fonts: TextFonts, entry: FontEntry): Program | null {
  if (!reusable(entry)) return null;
  const id = programId(fonts, entry);
  if (id === null) return null;
  let program = fonts.programs.get(id);
  if (!program) {
    program = { id, program: entry.program!, name: entry.name, names: new Set(), glyphs: new Map(), base: new Map(), pitches: new Map() };
    fonts.programs.set(id, program);
  }
  for (const n of entry.names) program.names.add(nameKey(n));
  return program;
}

/**
 * A Type 3 font dictionary of the page's drawing. Chrome's Save as PDF writes a font it may not embed (Apple's system
 * font) as Type 3 fonts of about 250 glyphs each, one face split across several dictionaries that share the descriptor's
 * `/FontName`, and a word's letters move between them. MuPDF names such a font `Type3 (<n> 0 R)`; the full `/FontName`
 * (subset tag included) joins the glyphs into one face (a dictionary with none is a face of its own, `type3:#<n>`).
 * An eligible dictionary (`readType3Part`) is a part of that face and its glyphs can be drawn again; `part` is its
 * object number, null for one that is not eligible (its glyphs still make runs, but belong to no candidate).
 * Null for any other name.
 */
function type3Resolved(fonts: TextFonts, name: string): SplitResolved | null {
  const ref = /^Type3 \((\d+) 0 R\)$/.exec(name);
  if (!ref) return null;
  const known = fonts.type3Names.get(name);
  if (known !== undefined) return known;
  const resolved = readType3Resolved(fonts, name, Number(ref[1]));
  fonts.type3Names.set(name, resolved);
  return resolved;
}

function readType3Resolved(fonts: TextFonts, name: string, number: number): SplitResolved | null {
  try {
    const font = direct(fonts.doc.newIndirect(number));
    if (!font.isDictionary() || subtypeOf(font) !== 'Type3') return null;
    const descriptor = direct(font.get('FontDescriptor'));
    const described = descriptor.isDictionary() ? textOf(descriptor.get('FontName')) : null;
    const flags = descriptor.isDictionary() ? direct(descriptor.get('Flags')) : null;
    const key = described ? `type3:${described}` : `type3:#${number}`;
    const part = partOf(fonts, number, font);
    if (part && !fonts.faces.has(key)) {
      fonts.faces.set(key, { key, name: described ?? 'Type 3', names: new Set(), glyphs: new Map(), base: new Map(), pitches: new Map() });
    }
    if (part && described) fonts.faces.get(key)!.names.add(nameKey(described.slice(0, NAME_MAX)));
    return {
      names: [described ? described.slice(0, NAME_MAX) : name],
      flags: flags?.isNumber() ? flags.asNumber() : 0,
      embedded: true,
      program: key,
      skip: false,
      face: key,
      part: part ? number : null,
    };
  } catch {
    return null;
  }
}

/** Finds a walked font among a page's dictionaries by its name. A name two programs share, or none, has no program. */
function resolveFont(fonts: TextFonts, entries: FontEntry[], name: string): Resolved & { part?: number | null } {
  const split = type3Resolved(fonts, name);
  if (split) return split;
  const matches = entries.filter((e) => e.names.includes(name.slice(0, NAME_MAX)));
  if (matches.length === 0) return { names: [name], flags: 0, embedded: true, program: null, skip: false };
  const ids = new Set(matches.map((e) => programOf(fonts, e)?.id ?? null));
  const only = ids.size === 1 ? [...ids][0] : null;
  const names = [...new Set(matches.flatMap((e) => e.names))];
  return { names, flags: matches[0].flags, embedded: matches[0].kind !== 'none', program: only, skip: matches.every((e) => e.kind === 'type3') };
}

// ---------------------------------------------------------------------------------------------------------------
// Type 3 parts

/** The numbers of an array object (null when it isn't an array of numbers, or is longer than `max`). */
function numbersOf(obj: PDFObject, max: number): number[] | null {
  const a = direct(obj);
  if (!a.isArray() || a.length > max) return null;
  const out: number[] = [];
  for (let i = 0; i < a.length; i++) {
    const n = direct(a.get(i));
    if (!n.isNumber() || !Number.isFinite(n.asNumber())) return null;
    out.push(n.asNumber());
  }
  return out;
}

/** The codes `/Differences` gives names to, and those names (a later entry for a code wins); null when it can't be read. */
function differencesOf(encoding: PDFObject): Map<number, string> | null {
  const list = direct(encoding.get('Differences'));
  if (!list.isArray() || list.length > 4 * CODES_MAX) return null;
  const out = new Map<number, string>();
  let code = -1;
  for (let i = 0; i < list.length; i++) {
    const item = direct(list.get(i));
    if (item.isNumber()) {
      code = item.asNumber();
      if (!Number.isInteger(code)) return null;
    } else if (item.isName()) {
      if (code < 0) return null;
      if (code < CODES_MAX) out.set(code, item.asName());
      code++;
    } else return null;
  }
  return out;
}

const encoder = new TextEncoder();

/** One decoded Type 3 char proc: its bytes, their SHA-256 (hex) and whether `readCharProc` accepts it. */
type ProcRead = { bytes: Uint8Array; hash: string; ok: boolean };

/**
 * What reading Type 3 parts shares: each char proc stream decoded, hashed and checked once by object number (null: refused,
 * too large, not plainly encoded or over the budget), however many dictionaries list it. `spent` counts the decoded bytes
 * so far against `max`, `decodes` the streams actually decoded.
 */
export type Type3Cache = { procs: Map<number, ProcRead | null>; spent: number; max: number; decodes: number };

export const newType3Cache = (max = TYPE3_DOC_MAX): Type3Cache => ({ procs: new Map(), spent: 0, max, decodes: 0 });

/** The char proc stream `entry` (a reference) read through `cache`; null when it is not eligible. Nothing is decoded before it is known to be at most `CHARPROC_MAX` bytes. */
function procOf(entry: PDFObject, matrix: number[], cache: Type3Cache): ProcRead | null {
  const number = numberOf(entry);
  const known = number === null ? undefined : cache.procs.get(number);
  if (known !== undefined) return known;
  let read: ProcRead | null = null;
  if (cache.spent < cache.max) {
    const bytes = boundedDecode(entry, CHARPROC_MAX);
    if (bytes) {
      cache.decodes++;
      cache.spent += bytes.length;
      read = { bytes, hash: sha256Hex(bytes), ok: readCharProc(bytes, matrix) !== null };
    }
  }
  if (number !== null) cache.procs.set(number, read);
  return read;
}

/**
 * A Type 3 font dictionary as a part that Edit text can redraw, with its id; null when it is not eligible (never
 * throws). Eligible: `/Subtype /Type3`; `/FontMatrix` with no skew; `/Resources` absent or empty; `/CharProcs` a dictionary;
 * `/Encoding` a dictionary whose `/Differences` names the codes (a code whose name has no char proc is skipped);
 * `/FirstChar` an integer and `/Widths` numbers; every char proc of the used codes decoding (bounded, see `procOf`) to at
 * most `CHARPROC_MAX` bytes (all of them at most `TYPE3_MAX`) and passing `readCharProc`, within the document's decoding
 * budget (`cache`). The id is the first 32 hex characters of the SHA-256 of a canonical header (matrix, first char, widths)
 * and, for each used code ascending, its length and the SHA-256 of its char proc, so it survives a re-save and renumbering.
 */
export function readType3Part(dict: PDFObject, number: number, cache: Type3Cache = newType3Cache()): Type3Part | null {
  try {
    const font = direct(dict);
    if (!font.isDictionary() || subtypeOf(font) !== 'Type3') return null;
    const matrix = numbersOf(font.get('FontMatrix'), 6);
    if (!matrix || !fontMatrixOk(matrix)) return null;
    const resources = direct(font.get('Resources'));
    if (!resources.isNull()) {
      if (!resources.isDictionary()) return null;
      let any = false;
      resources.forEach(() => (any = true));
      if (any) return null;
    }
    const procDict = direct(font.get('CharProcs'));
    if (!procDict.isDictionary()) return null;
    const encoding = direct(font.get('Encoding'));
    if (!encoding.isDictionary()) return null;
    const names = differencesOf(encoding);
    if (!names) return null;
    const first = direct(font.get('FirstChar'));
    if (!first.isNumber() || !Number.isInteger(first.asNumber())) return null;
    const widths = numbersOf(font.get('Widths'), CODES_MAX);
    if (!widths) return null;
    const procs = new Map<number, Uint8Array>();
    const hashes = new Map<number, string>();
    let total = 0;
    for (const code of [...names.keys()].sort((a, b) => a - b)) {
      const entry = procDict.get(names.get(code)!);
      if (entry.isNull()) continue;
      // Asked of the reference: a resolved stream is only its dictionary.
      if (!entry.isStream()) return null;
      const proc = procOf(entry, matrix, cache);
      if (!proc?.ok) return null;
      total += proc.bytes.length;
      if (total > TYPE3_MAX) return null;
      procs.set(code, proc.bytes);
      hashes.set(code, proc.hash);
    }
    if (procs.size === 0) return null;
    const num = (n: number): string => String(Math.fround(n));
    let header = `FM:${matrix.map(num).join(',')}\nFC:${first.asNumber()}\nW:${widths.map(num).join(',')}\n`;
    for (const [code, bytes] of procs) header += `C${code}:${bytes.length}:${hashes.get(code)}\n`;
    return { id: sha256Hex(encoder.encode(header)).slice(0, 32), number, dict: font, matrix, firstChar: first.asNumber(), widths, procs };
  } catch {
    return null;
  }
}

/** The part of the Type 3 dictionary with object number `number` (read once, then remembered; null when it is not eligible). */
function partOf(fonts: TextFonts, number: number, dict: PDFObject): Type3Part | null {
  if (fonts.parts.has(number)) return fonts.parts.get(number)!;
  const part = readType3Part(dict, number, fonts.type3);
  fonts.parts.set(number, part);
  if (part && !fonts.partsById.has(part.id)) fonts.partsById.set(part.id, part);
  return part;
}

/** A Type 3 dictionary made known as a part (`partOf`); anything else is ignored. */
const usePart = (fonts: TextFonts, entry: FontEntry): void => {
  if (entry.kind === 'type3' && entry.number !== null) partOf(fonts, entry.number, entry.dict);
};

/**
 * The Type 3 part with id `partId` in this document, whose id is computed again from the dictionary as it is now; null
 * when there is none. Found as `fontFor` finds programs (`lookUp`).
 */
export function type3PartFor(fonts: TextFonts, partId: string, page?: number): Type3Part | null {
  return lookUp(fonts, () => fonts.partsById.get(partId), usePart, page, ['partsIndexed', 'partsFullyIndexed']) ?? null;
}

/** Calls `use` on every font dictionary pages `from` to `to` (exclusive) reach. */
function visitEntries(fonts: TextFonts, from: number, to: number, use: (fonts: TextFonts, entry: FontEntry) => void): void {
  for (let i = from; i < to; i++) {
    try {
      for (const entry of pageFontEntries(fonts, i)) use(fonts, entry);
    } catch {
      // A page that can't be read has no fonts here.
    }
  }
}

type IndexSteps = ['indexed', 'fullyIndexed'] | ['partsIndexed', 'partsFullyIndexed'];

/**
 * `find()`, making more font dictionaries known with `use` while it misses: those of the first 300 pages (once, the
 * first of `steps`), then those of `page` (0-based, the edited line's own page), then those of every later page (once,
 * the second of `steps`), for an id an earlier session found on a page of its own past the 300th (a name two subsets
 * share is offered across pages).
 */
function lookUp<T>(fonts: TextFonts, find: () => T | undefined, use: (fonts: TextFonts, entry: FontEntry) => void, page: number | undefined, [first, all]: IndexSteps): T | undefined {
  let found = find();
  if (found !== undefined) return found;
  const count = fonts.doc.countPages();
  if (!fonts[first]) {
    fonts[first] = true;
    visitEntries(fonts, 0, Math.min(count, SCAN_PAGES), use);
    if ((found = find()) !== undefined) return found;
  }
  if (page !== undefined && Number.isInteger(page) && page >= 0 && page < count) {
    visitEntries(fonts, page, page + 1, use);
    if ((found = find()) !== undefined) return found;
  }
  if (!fonts[all]) {
    fonts[all] = true;
    visitEntries(fonts, SCAN_PAGES, count, use);
  }
  return find();
}

/** A font dictionary's program made known (`programOf`). */
const useProgram = (fonts: TextFonts, entry: FontEntry): void => void programOf(fonts, entry);

/**
 * The `Font` for a program id, made once from its bytes in this document; null when the id isn't in it. The program is
 * found by `lookUp`, so a fresh session (an id from stored edits) finds one used only past page 300 too.
 */
export function fontFor(fonts: TextFonts, id: string, page?: number): Font | null {
  const made = fonts.loaded.get(id);
  if (made) return made;
  const program = lookUp(fonts, () => fonts.programs.get(id), useProgram, page, ['indexed', 'fullyIndexed']);
  if (!program) return null;
  const font = new Font(id, readProgram(program.program));
  fonts.loaded.set(id, font);
  return font;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a page

/** `program`: the program's id or the Type 3 face's key whose map this glyph teaches; `part`: for a face, the object number of the part its code lives in. */
type ScanGlyph = RunGlyph & { program: string | null; part: number | null };
type Stext = { quad: number[]; color: number[] };
type Scan = { glyphs: ScanGlyph[]; resolved: Map<string, Resolved>; stext: Map<string, Stext[]> | null; width: number };

const originKey = (x: number, y: number): string => `${x.toFixed(3)}:${y.toFixed(3)}`;
const charOf = (unicode: number): string => (unicode > 0 && unicode !== 0xfffd && unicode <= 0x10ffff && !(unicode >= 0xd800 && unicode <= 0xdfff) ? String.fromCodePoint(unicode) : '\uFFFD');

/**
 * Walks page `index` with a device (its contents only, as `pageRules`) and lists its filled glyphs in content
 * order; with `withText`, also reads the structured text (boxes and colours by origin). Adds the glyphs to the
 * font maps the first time the page is read.
 */
function scanPage(fonts: TextFonts, doc: PDFDocument, index: number, withText: boolean): Scan {
  const entries = pageFontEntries(fonts, index);
  const page = doc.loadPage(index);
  let device: Device | null = null;
  let stext: ReturnType<typeof page.toStructuredText> | null = null;
  try {
    const [left, , right] = page.getBounds();
    const glyphs: ScanGlyph[] = [];
    const resolved = new Map<string, Resolved>();
    const byPointer = new Map<number, { key: string; part: number | null }>();
    device = new Device({
      fillText(text, ctm, colorspace, color) {
        try {
          if (glyphs.length >= PAGE_GLYPHS_MAX) return;
          // A pointer names a font only while MuPDF holds it, so the cache lasts one `Text`.
          byPointer.clear();
          const fill = deviceHex(color);
          text.walk({
            showGlyph(font, trm, gid, unicode, wmode) {
              if (glyphs.length >= PAGE_GLYPHS_MAX) return;
              // A ligature's later characters arrive with no glyph of their own.
              if (gid < 0) {
                const last = glyphs[glyphs.length - 1];
                if (last) last.text += charOf(unicode);
                return;
              }
              let seen = byPointer.get(font.pointer);
              if (seen === undefined) {
                const name = font.getName();
                const found = resolveFont(fonts, entries, name);
                // One face split across fonts shares a key, so its glyphs join one run.
                const key = found.face ?? `${font.pointer}:${name}`;
                seen = { key, part: found.part ?? null };
                byPointer.set(font.pointer, seen);
                if (!resolved.has(key)) resolved.set(key, found);
              }
              const { key, part } = seen;
              const info = resolved.get(key)!;
              if (info.skip) return;
              const m = Matrix.concat(trm, ctm);
              const upright = wmode === 0 && m[0] > 0 && m[3] < 0 && Math.abs(m[1]) <= 0.001 * m[0] && Math.abs(m[2]) <= 0.001 * m[0] && Math.abs(m[0] + m[3]) <= 0.01 * m[0];
              const advance = font.advanceGlyph(gid);
              glyphs.push({
                font: key,
                x: m[4],
                baseline: m[5],
                size: m[0],
                advance: Number.isFinite(advance) ? advance : 0,
                gid,
                text: charOf(unicode),
                color: fill,
                upright,
                program: info.program,
                part,
              });
            },
          });
        } finally {
          release(text, colorspace);
        }
      },
    });
    page.runPageContents(device, Matrix.identity);

    let chars: Map<string, Stext[]> | null = null;
    // A page that hit the glyph cap is hostile or huge: its structured text isn't built (boxes fall back to the advances).
    if (withText && glyphs.length < PAGE_GLYPHS_MAX) {
      stext = page.toStructuredText('preserve-whitespace');
      const found = new Map<string, Stext[]>();
      let count = 0;
      stext.walk({
        onChar(_c, origin, _font, _size, quad, color) {
          if (count++ >= PAGE_GLYPHS_MAX) return;
          const key = originKey(origin[0], origin[1]);
          const list = found.get(key);
          const entry = { quad: Array.from(quad), color: Array.from(color) };
          if (list) list.push(entry);
          else found.set(key, [entry]);
        },
      });
      chars = found;
    }
    if (!fonts.mapped.has(index)) {
      fonts.mapped.add(index);
      addToMaps(fonts, glyphs);
    }
    return { glyphs, resolved, stext: chars, width: right - left };
  } finally {
    // Each step runs even when an earlier one throws.
    try {
      device?.close();
    } finally {
      try {
        device?.destroy();
      } finally {
        try {
          stext?.destroy();
        } finally {
          page.destroy();
        }
      }
    }
  }
}

/** The most common value of a count table; the smaller wins a tie. */
function modal(counts: Map<number, number>): number {
  let best = 0;
  let most = 0;
  for (const [value, n] of counts) {
    if (n > most || (n === most && value < best)) [best, most] = [value, n];
  }
  return best;
}

/** The map a program id or a Type 3 face key names. */
const mappedFor = (fonts: TextFonts, key: string): Mapped | undefined => fonts.programs.get(key) ?? fonts.faces.get(key);

/** True when `entry` is the map's entry for this very glyph: the same glyph id or code and, for a Type 3 face, the same part. */
const isOwn = (entry: number[], g: ScanGlyph): boolean => entry[0] === g.gid && (entry[2] ?? null) === g.part;

/**
 * Adds what the glyphs teach to their programs' and faces' maps. A character keeps the first glyph seen for it (up to 4,096
 * per font; for a face the glyph's part must have a char proc for its code). Its advance is what the document draws: for
 * each pair of consecutive glyphs on one line in one font whose first is that character's glyph (the same code and the
 * same part, for a face), the pitch `(next.x - x) / size` in 1/1000 em, rounded, is counted when it is within 0.5x to
 * 1.5x of the font's advance (kerning, word gaps and TJ jumps fall outside); the most common pitch (the smaller on a
 * tie) is the advance, the font's own while there is none. A face's advance is exact already (MuPDF reads it from
 * `/Widths`), so a pitch within one unit of it, which is only the rounding of the pitch, leaves it as it is.
 */
function addToMaps(fonts: TextFonts, glyphs: ScanGlyph[]): void {
  for (const g of glyphs) {
    if (g.program === null) continue;
    const font = mappedFor(fonts, g.program);
    if (!font) continue;
    const face = fonts.faces.has(g.program);
    if (face && (g.part === null || !fonts.parts.get(g.part)?.procs.has(g.gid))) continue;
    for (const [ch, gid, advance] of mapEntries([g])) {
      if (!font.glyphs.has(ch) && font.glyphs.size < MAP_GLYPHS_MAX) {
        font.glyphs.set(ch, face ? [gid, advance, g.part!] : [gid, advance]);
        font.base.set(ch, advance);
      }
    }
  }
  for (let i = 0; i + 1 < glyphs.length; i++) {
    const g = glyphs[i];
    const next = glyphs[i + 1];
    if (g.program === null || !g.upright || !next.upright || g.font !== next.font || !sameLine(g, next)) continue;
    const font = mappedFor(fonts, g.program);
    const entry = font?.glyphs.get(g.text);
    const base = font?.base.get(g.text);
    if (!font || !entry || !isOwn(entry, g) || !base || base <= 0) continue;
    const pitch = Math.round(((next.x - g.x) / g.size) * 1000);
    if (!(pitch >= 0.5 * base && pitch <= 1.5 * base)) continue;
    let seen = font.pitches.get(g.text);
    if (!seen) font.pitches.set(g.text, (seen = new Map()));
    seen.set(pitch, (seen.get(pitch) ?? 0) + 1);
    const learnt = modal(seen);
    entry[1] = fonts.faces.has(g.program) && Math.abs(learnt - base) <= 1 ? base : learnt;
  }
}

/** Gives each glyph the advance its font's map has learnt for its character (em), where the map's glyph is its own (code and part). */
function applyLearnt(fonts: TextFonts, glyphs: ScanGlyph[]): void {
  for (const g of glyphs) {
    if (g.program === null) continue;
    const entry = mappedFor(fonts, g.program)?.glyphs.get(g.text);
    if (entry && isOwn(entry, g)) g.advance = entry[1] / 1000;
  }
}

/**
 * Keeps each run's candidate list to what fits `max` distinct fonts across the page: a run takes the longest prefix of
 * its list that is already in, or fits, so the first font stays its own program.
 */
export function capFonts(lists: string[][], max = FONTS_MAX): string[][] {
  const used = new Set<string>();
  return lists.map((list) => {
    const kept: string[] = [];
    for (const id of list) {
      if (!used.has(id) && used.size >= max) break;
      used.add(id);
      kept.push(id);
    }
    return kept;
  });
}

/** How long one `prepareRuns` step may keep scanning pages (at least one page is always read). */
export const SCAN_SLICE_MS = 30;

/** Reads the other pages of the first 300 for the maps, once. A page that can't be read teaches nothing. */
function mapOtherPages(fonts: TextFonts, doc: PDFDocument): void {
  if (fonts.othersMapped) return;
  fonts.othersMapped = true;
  const count = Math.min(doc.countPages(), SCAN_PAGES);
  for (let i = 0; i < count; i++) {
    if (fonts.mapped.has(i)) continue;
    try {
      scanPage(fonts, doc, i, false);
    } catch {
      // Skipped.
    }
  }
}

/**
 * The font scan `pageRuns` does first, in slices. Each call to the returned step maps glyphs for about
 * `sliceMs` (at least one page) and returns true once everything is mapped. The order is the one `pageRuns`
 * uses (the picked page, then pages 0..299 not yet mapped, ascending), so the maps, and so every run, come out
 * the same whether or not the scan was prepared. A picked page that can't be read stops the scan with the
 * other pages unmapped (as `pageRuns` throws before reading them); `pageRuns` then fails the same way.
 * Null when there is nothing left to map.
 */
export function prepareRuns(fonts: TextFonts, doc: PDFDocument, index: number, sliceMs = SCAN_SLICE_MS, now: () => number = () => performance.now()): (() => boolean) | null {
  if (fonts.othersMapped) return null;
  const count = Math.min(doc.countPages(), SCAN_PAGES);
  let pickedDone = false;
  let next = 0;
  return () => {
    if (fonts.othersMapped) return true;
    const started = now();
    do {
      if (!pickedDone) {
        pickedDone = true;
        if (!fonts.mapped.has(index)) {
          try {
            scanPage(fonts, doc, index, false);
          } catch {
            // `pageRuns` will meet the same page and fail.
            return true;
          }
        }
        continue;
      }
      if (next >= count) {
        fonts.othersMapped = true;
        return true;
      }
      const i = next++;
      if (fonts.mapped.has(i)) continue;
      try {
        scanPage(fonts, doc, i, false);
      } catch {
        // Skipped.
      }
    } while (now() - started < sliceMs);
    if (next >= count) {
      fonts.othersMapped = true;
      return true;
    }
    return false;
  };
}

/**
 * The candidate fonts for a run, as program ids and Type 3 face keys: its own first (a program, or a face that has
 * glyphs), then the other programs and faces that share a name with it, most characters first.
 */
function candidatesFor(fonts: TextFonts, own: string | null, names: string[]): string[] {
  const wanted = new Set(names.map(nameKey));
  const ownKept = own !== null && (fonts.programs.has(own) || (fonts.faces.get(own)?.glyphs.size ?? 0) > 0);
  const others: [string, Mapped][] = [...fonts.programs.entries(), ...fonts.faces.entries()].filter(
    ([key, f]) => key !== own && f.glyphs.size > 0 && [...f.names].some((n) => wanted.has(n)),
  );
  others.sort((a, b) => b[1].glyphs.size - a[1].glyphs.size);
  return [...(ownKept ? [own!] : []), ...others.map(([key]) => key)].slice(0, CANDIDATES_MAX);
}

const bounds = (quad: number[]): [number, number, number, number] => [
  Math.min(quad[0], quad[2], quad[4], quad[6]),
  Math.min(quad[1], quad[3], quad[5], quad[7]),
  Math.max(quad[0], quad[2], quad[4], quad[6]),
  Math.max(quad[1], quad[3], quad[5], quad[7]),
];

/** The page rendered once at scale 1 with its fields drawn, for the paper under each run; null when it can't be rendered. */
function renderMask(doc: PDFDocument, index: number) {
  try {
    return renderPage(doc, index, 1);
  } catch {
    return null;
  }
}

/**
 * A Type 3 face as the answer names it: `kind: 'type3'`, the ids of the parts its map uses sorted ascending (at most 16:
 * a face with more keeps the 16 with the most characters, the characters of the others left out), glyphs as
 * `[code, advance, index into parts]`, and the id, the first 32 hex characters of the SHA-256 of `type3:` and the part
 * ids joined. Null for a face with nothing to draw with.
 */
function faceAnswer(fonts: TextFonts, face: Face): EmbeddedFont | null {
  const counts = new Map<string, number>();
  const idOfEntry = (entry: number[]): string | null => fonts.parts.get(entry[2])?.id ?? null;
  for (const entry of face.glyphs.values()) {
    const part = idOfEntry(entry);
    if (part) counts.set(part, (counts.get(part) ?? 0) + 1);
  }
  const kept = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, FACE_PARTS_MAX)
    .map(([id]) => id)
    .sort();
  if (kept.length === 0) return null;
  const glyphs: Record<string, [number, number, number]> = {};
  for (const [ch, entry] of face.glyphs) {
    const index = kept.indexOf(idOfEntry(entry) ?? '');
    if (index >= 0) glyphs[ch] = [entry[0], entry[1], index];
  }
  const id = sha256Hex(encoder.encode(`type3:${kept.join('')}`)).slice(0, 32);
  return { id, name: face.name.slice(0, 128), kind: 'type3', parts: kept, glyphs };
}

/**
 * The runs of page `index` (0-based), in content order, and the embedded fonts they can be redrawn in. The picked
 * page is read first and the other pages of the first 300 once after it (for each font's coverage). At most 4,000
 * runs and 2,000 glyphs per run. Everything MuPDF made is destroyed before returning.
 */
export function pageRuns(doc: PDFDocument, index: number, fonts: TextFonts): PageRuns {
  const scan = scanPage(fonts, doc, index, true);
  mapOtherPages(fonts, doc);
  applyLearnt(fonts, scan.glyphs);
  const groups = groupGlyphs(scan.glyphs);
  if (groups.length === 0) return { runs: [], fonts: {} };
  const mask = renderMask(doc, index);
  const candidateCache = new Map<string, string[]>();
  const draft: { run: Omit<TextRun, 'anchor' | 'point'>; item: AnchorItem }[] = [];

  for (const group of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    const size = first.size;
    const { text, xs } = runText(group);
    const width = last.x + last.advance * last.size - first.x;
    let placed: [number, number, number, number] | null = null;
    let color: string | null = null;
    for (const [i, g] of group.entries()) {
      const hits: Stext[] = [];
      const list = scan.stext?.get(originKey(g.x, g.baseline));
      for (let n = Array.from(g.text).length; n > 0 && list && list.length > 0; n--) hits.push(list.shift()!);
      const own: [number, number, number, number] = hits.length > 0
        ? hits.map((h) => bounds(h.quad)).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])])
        : [g.x, g.baseline - FALLBACK_ASCENT * g.size, g.x + g.advance * g.size, g.baseline + FALLBACK_DESCENT * g.size];
      placed = placed ? [Math.min(placed[0], own[0]), Math.min(placed[1], own[1]), Math.max(placed[2], own[2]), Math.max(placed[3], own[3])] : own;
      if (i === 0 && hits.length > 0 && hits[0].color.length === 3) color = hexOf(hits[0].color[0] * 255, hits[0].color[1] * 255, hits[0].color[2] * 255);
    }
    if (!placed || ![first.x, first.baseline, size, width, ...placed].every(Number.isFinite)) continue;
    // At most the 2 em `parseSource` accepts (a bogus ascender must not make the line uneditable); the box stays as it is.
    let ascent = Math.min(2, Math.max(0, (first.baseline - placed[1]) / size));
    let descent = Math.min(2, Math.max(0, (placed[3] - first.baseline) / size));
    if (ascent + descent <= 0) [ascent, descent] = [FALLBACK_ASCENT, FALLBACK_DESCENT];
    const info = scan.resolved.get(first.font)!;
    const cacheKey = `${info.program}|${info.names.join('|')}`;
    let candidates = candidateCache.get(cacheKey);
    if (!candidates) candidateCache.set(cacheKey, (candidates = candidatesFor(fonts, info.program, info.names)));
    const separator = separatorOf(text, xs);
    const fontSpace = (info.program && mappedFor(fonts, info.program)?.glyphs.get(' ')?.[1]) || null;
    const { space, tracking } = spacingOf(group, fontSpace);
    draft.push({
      run: {
        key: `${first.x.toFixed(2)}:${first.baseline.toFixed(2)}:${group.length}`,
        text,
        x: first.x,
        baseline: first.baseline,
        width: Math.max(0, width),
        size,
        color: color ?? first.color ?? '#000000',
        box: placed,
        ascent,
        descent,
        targets: group.map((g) => [g.x + (g.advance * g.size) / 2, g.baseline - TARGET_EM * g.size] as [number, number]),
        space,
        tracking,
        mask: mask ? modeColor(mask.data, mask.width, mask.height, placed, mask.scale) : '#FFFFFF',
        fonts: candidates,
        standIn: { ...standInFor(info.names, info.flags), embedded: info.embedded },
      },
      item: {
        text,
        x: first.x,
        width: Math.max(0, width),
        baseline: first.baseline,
        size,
        point: separator?.point ?? null,
        pointX: separator?.x ?? null,
      },
    });
  }

  const anchors = inferAnchors(
    draft.map((d) => d.item),
    scan.width,
  );
  const capped = capFonts(draft.map((d) => d.run.fonts));
  // A candidate is named by its id: a program's, or for a Type 3 face the hash of the ids of the parts its map uses.
  const used: Record<string, EmbeddedFont> = {};
  const idOf = new Map<string, string | null>();
  const answerFor = (key: string): string | null => {
    const known = idOf.get(key);
    if (known !== undefined) return known;
    let id: string | null = null;
    const program = fonts.programs.get(key);
    if (program) {
      id = program.id;
      if (!used[id]) used[id] = { id, name: program.name.slice(0, 128), glyphs: Object.fromEntries(program.glyphs) as EmbeddedFont['glyphs'] };
    } else {
      const face = fonts.faces.get(key);
      const made = face ? faceAnswer(fonts, face) : null;
      if (made) {
        id = made.id;
        used[id] ??= made;
      }
    }
    idOf.set(key, id);
    return id;
  };
  const runs: TextRun[] = draft.map((d, i) => ({
    ...d.run,
    ...anchors[i],
    fonts: [...new Set(capped[i].map(answerFor).filter((id): id is string => id !== null))],
  }));
  return { runs, fonts: used };
}

/**
 * SVG path data (em units, y up) for each glyph id of a font program or each code of a Type 3 part, '' for a glyph with
 * no outline: what the screen draws an edited line with. `id` is a program id (`fontFor`) or else a Type 3 part id
 * (`type3PartFor`); a part's glyph ids are its character codes, and the path data of a glyph filled even-odd starts with
 * `!` (the screen strips it and sets `fill-rule`). Throws `missing-font:<id>` for an id the document has as neither
 * (`page`: see `fontFor`).
 */
export function glyphOutlines(fonts: TextFonts, id: string, gids: number[], page?: number): Record<number, string> {
  if (gids.length > OUTLINES_MAX || gids.some((g) => !Number.isInteger(g) || g < 0 || g > 65535)) throw new Error('invalid-glyphs');
  // A Type 3 part already known is answered at once: `fontFor` would run the program index first.
  const known = fonts.partsById.get(id) ?? null;
  const font = known ? null : fontFor(fonts, id, page);
  const out: Record<number, string> = {};
  if (!font) {
    const part = known ?? type3PartFor(fonts, id, page);
    if (!part) throw new Error(`missing-font:${id}`);
    for (const code of gids) {
      const proc = part.procs.get(code);
      const read = proc ? readCharProc(proc, part.matrix) : null;
      out[code] = read && read.path ? (read.evenOdd ? '!' : '') + read.path : '';
    }
    return out;
  }
  for (const gid of gids) out[gid] = '';
  if (gids.length === 0) return out;
  const buffer = new Buffer();
  let writer: DocumentWriter | null = null;
  let device: Device | null = null;
  let text: Text | null = null;
  try {
    writer = new DocumentWriter(buffer, 'svg', 'text=path');
    device = writer.beginPage([0, 0, 100, 100]);
    text = new Text();
    for (const gid of gids) text.showGlyph(font, [1, 0, 0, -1, 0, 0], gid, 65);
    device.fillText(text, Matrix.identity, ColorSpace.DeviceRGB, [0, 0, 0], 1);
    writer.endPage();
    writer.close();
    for (const m of buffer.asString().matchAll(/<path id="font_\d+_(\d+)" d="([^"]*)"\s*\/>/g)) out[Number(m[1])] = m[2];
    return out;
  } finally {
    try {
      text?.destroy();
    } finally {
      try {
        device?.destroy();
      } finally {
        try {
          writer?.destroy();
        } finally {
          buffer.destroy();
        }
      }
    }
  }
}
