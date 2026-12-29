// SPDX-License-Identifier: AGPL-3.0-only
// Shared types between the engine worker and the UI.
import type { FontFamilyId } from '../text/fonts';
import type { TextStyle } from '../text/layout';

/** Largest canvas iOS will draw (4096 x 4096). Bigger canvases render blank there. The engine never renders more. */
export const MAX_PIXELS = 16_777_216;
/** The most glyphs (characters) read from one page, for Edit text's runs and the Markup tool's text: a hostile page stays cheap. */
export const PAGE_GLYPHS_MAX = 200_000;

/**
 * A page as shown: `width` and `height` in points after /Rotate. `rotate` is the page's rotation,
 * `box` the shown page box (the crop box) in PDF user space, `[x0, y0, x1, y1]`.
 */
export type PageSize = { width: number; height: number; rotate: 0 | 90 | 180 | 270; box: [number, number, number, number] };
/** An image read back out of a saved page: its hash (SHA-256 hex of `bytes`), type and encoded bytes. */
export type RestoredImage = { hash: string; type: 'image/jpeg' | 'image/png'; bytes: Uint8Array };
/** What restoring pages answers: the pages actually restored (one whose picture can't be read stays ordinary content) and their pictures. */
export type RestoreResult = { pages: number[]; pictures: RestoredImage[] };
/** A page Leaflet saved boxes into earlier and can take them back out of: its objects (`page` set). Its pictures are read when it is restored. */
export type RestorablePage = { page: number; objects: PageObject[] };
export type FieldKind = 'text' | 'checkbox' | 'radio' | 'combo' | 'list';
/** One widget of a field: its page (0-based), its rectangle in page view space `[x0, y0, x1, y1]` (x0 < x1, y0 < y1), and for a checkbox or radio button its on-state name. */
export type FormWidget = { page: number; rect: [number, number, number, number]; on: string | null };
/** A fillable AcroForm field, read when the document opens (see forms.ts). */
export type FormField = {
  name: string;            // fully qualified (PDFWidget.getName())
  label: string;           // getLabel(): /TU, else the name
  kind: FieldKind;
  value: string;           // text (CR LF and CR read as LF); checkbox/radio: state name without '/' or 'Off'; choice: /V as stored ('' for none)
  required: boolean;
  multiline: boolean;
  password: boolean;
  comb: boolean;
  maxLen: number;          // 0: none
  options: { value: string; label: string }[]; // choice fields: export value and display text (equal when there is no pair); [] otherwise
  size: number;            // /DA font size; 0 is auto
  color: string;           // /DA colour as #RRGGBB (grey, RGB or CMYK converted); '#000000' when unreadable
  font: 'sans' | 'serif' | 'mono'; // from the /DA font name
  align: 'left' | 'center' | 'right'; // getQuadding() 0, 1, 2
  widgets: FormWidget[];
};
export type XfaKind = 'none' | 'hybrid' | 'dynamic';
export type DocInfo = {
  pageCount: number;
  pages: PageSize[];
  wasEncrypted: boolean;   // needed a password to open
  restricted: boolean;     // opened without password but lacks edit permission
  signed: boolean;
  xfa: XfaKind;
  repaired: boolean;
  restorable: RestorablePage[]; // pages whose boxes Leaflet drew and saved earlier and can bring back; empty when none
  fields: FormField[];     // the fillable form fields; empty when there are none
};
/** One rendered page: RGBA samples, row by row, `width * height * 4` bytes. `scale` is the scale actually used. */
export type RenderedPage = { index: number; width: number; height: number; scale: number; data: Uint8ClampedArray };
export type OpenOutcome =
  | { status: 'ok'; info: DocInfo }
  | { status: 'needs-password' }
  | { status: 'unsupported'; reason: 'not-pdf' | 'xfa' };

/**
 * A text box added by the user. `x, y` is its top-left in page view space: points from the top-left
 * of the page as shown (after rotation), y down. `width` null means the box grows with its text.
 * `color` is `#RRGGBB`. `page` is 0-based.
 */
export type TextObject = {
  id: string;
  type: 'text';
  page: number;
  x: number;
  y: number;
  width: number | null;
  text: string;
  style: TextStyle;
  color: string;
  /** Set when the box is an edited line of the page's own text: what it replaces (see `TextSource`). Never in the edit record. */
  source?: TextSource;
};
/**
 * A picture or a signature photo. `x, y` is the top-left of the unrotated item in page view space,
 * `rotation` degrees clockwise about its centre, in [0, 360). `image` is the SHA-256 (64 lowercase
 * hex) of its encoded bytes, which live in storage and never in the object.
 */
export type ImageObject = {
  id: string;
  type: 'image';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  image: string;
  signature: boolean;
};
/** One pen stroke: `[x, y, pressure]` points in the item's unit square (0 to 1 on each axis, before rotation). */
export type Stroke = { points: [number, number, number][] };
/** Drawn ink (a signature). The pen width is a fixed fraction of the longer of `width` and `height`, so resizing scales it like a picture. */
export type InkObject = {
  id: string;
  type: 'ink';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  color: string;
  strokes: Stroke[];
};
/** The closed shapes: rectangle, ellipse (a circle when square) and isosceles triangle (apex at the top centre). */
export type ShapeKind = 'rectangle' | 'ellipse' | 'triangle';
/**
 * A rectangle, ellipse or triangle, drawn as an outline of `thickness` points in `stroke` (`#RRGGBB`)
 * and, when `fill` is set (`#RRGGBB`), filled. Its box (`x, y, width, height`, rotation) is the
 * outline's centreline, placed like a picture's; resizing never changes `thickness`.
 */
export type ShapeObject = {
  id: string;
  type: 'shape';
  page: number;
  kind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  stroke: string;
  thickness: number;
  fill: string | null;
};
/**
 * Freehand drawing: pen strokes, or with `highlighter` a blended marker. Strokes are in the item's
 * unit square as an ink object's. The pen's radius at a point is `thickness * (0.5 + pressure) / 2`
 * points, a highlighter's `thickness / 2`, whatever the box is resized to.
 */
export type PenObject = {
  id: string;
  type: 'pen';
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  highlighter: boolean;
  color: string;
  thickness: number;
  strokes: Stroke[];
};
/** Objects placed like a picture: moved, resized and rotated as a whole. */
export type ItemObject = ImageObject | InkObject | ShapeObject | PenObject;
/**
 * A line, or an arrow with its head at `x2, y2`, from `x1, y1` to `x2, y2` in page view space. Not an
 * item: it has no box, its two ends are what moves.
 */
export type LineObject = {
  id: string;
  type: 'line';
  page: number;
  arrow: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  thickness: number;
};
/** What a text mark does to the line: fill it (highlight), underline it or strike it out. */
export type MarkupKind = 'highlight' | 'underline' | 'strikeout';
/** One marked line's four corners, view space, in MuPDF's order: upper left, upper right, lower left, lower right (`x, y` pairs). */
export type Quad = [number, number, number, number, number, number, number, number];
/** A text mark: one quad per marked line, in page view space. Not an item: it belongs to the text under it and never moves. */
export type MarkupObject = {
  id: string;
  type: 'markup';
  page: number;
  kind: MarkupKind;
  color: string;
  quads: Quad[];
};
/**
 * A speech bubble: a text box with a bubble around it. `x, y` is the bubble's top-left and `width` its
 * outer width; the text is laid out `BUBBLE_PAD` inside it. `tailX, tailY` is where the tail points,
 * in view space. `color` is the text colour, `fill` the bubble's.
 */
export type CommentObject = {
  id: string;
  type: 'comment';
  page: number;
  x: number;
  y: number;
  width: number;
  text: string;
  style: TextStyle;
  color: string;
  fill: string;
  tailX: number;
  tailY: number;
};
/** What a box does to the page: `redact` is any colour, `whiteout` always white (for typing over). Both remove what is under them when saved. */
export type RedactKind = 'redact' | 'whiteout';
/**
 * A redaction or whiteout: an axis-aligned box in page view space (no rotation: MuPDF's areas are
 * page-aligned rectangles) that, when saved, removes everything under it from the file and is then
 * filled with `fill` (`#RRGGBB`; a whiteout's is always `#FFFFFF`). Not an item.
 */
export type RedactObject = {
  id: string;
  type: 'redact';
  page: number;
  kind: RedactKind;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
};
/** A form field's value, kept beside the page objects (not one of them): one per changed field, `id` always `field:<name>`. */
export type FormValue = { id: string; type: 'field'; name: string; value: string };
/** Anything Leaflet draws into a page on save. */
export type PageObject = TextObject | ItemObject | LineObject | MarkupObject | CommentObject | RedactObject;

export function isItem(o: PageObject): o is ItemObject {
  return o.type === 'image' || o.type === 'ink' || o.type === 'shape' || o.type === 'pen';
}

export function isLine(o: PageObject): o is LineObject {
  return o.type === 'line';
}

export function isMarkup(o: PageObject): o is MarkupObject {
  return o.type === 'markup';
}

export function isRedact(o: PageObject): o is RedactObject {
  return o.type === 'redact';
}

export function isComment(o: PageObject): o is CommentObject {
  return o.type === 'comment';
}

/** Objects whose text is laid out and drawn as a text box's: text boxes and comments. */
export function isTextual(o: PageObject): o is TextObject | CommentObject {
  return o.type === 'text' || o.type === 'comment';
}

/**
 * A page's characters as MuPDF's structured text reads them, for marking text: lines in reading order,
 * each with its characters and, per character, 8 numbers (a `Quad`: upper left, upper right, lower left,
 * lower right) in page view space.
 */
export type PageText = { lines: { chars: string[]; quads: number[] }[] };

/**
 * A line on a flat form that text can sit on, in page view space: it spans `x0` to `x1` and `baseline` is where
 * the baseline of a line of text goes to sit on it (see `pageRules`, `snapPlacement`).
 */
export type Rule = { x0: number; x1: number; baseline: number };

/** An embedded font program a line can be drawn in: its id (32 hex, SHA-256 of the program), PDF name, and the characters the document draws with it. */
export type EmbeddedFont = {
  id: string;
  name: string;
  /** Absent for a font program (every glyph `[gid, advance]`); `'type3'` for a face of Type 3 parts (every glyph `[code, advance, part]`). */
  kind?: 'type3';
  /** A Type 3 face's part ids (1 to 16, 32 lower case hex), which a glyph's `part` indexes. Absent for a program. */
  parts?: string[];
  glyphs: Record<string, [gid: number, advance: number] | [code: number, advance: number, part: number]>;
};
/** Which edge of a run stays put when its width changes. */
export type TextAnchor = 'left' | 'center' | 'right' | 'decimal';
/**
 * Where an edited line came from: the page's own text it replaces (see runs.ts for how a run is read). View space;
 * em values are fractions of the size, spacing in 1/1000 em. Never in the edit record.
 */
export type TextSource = {
  key: string;                           // the run's key
  text: string;                          // the original text (unchanged text and style leave no edit)
  box: [number, number, number, number]; // the original glyphs' box, view space: the screen mask
  mask: string;                          // #RRGGBB: the paper under it
  targets: [number, number][];           // per original glyph, view space: what the save removes
  ascent: number;                        // em fractions of the original font (baseline to top, to bottom)
  descent: number;
  anchor: TextAnchor;
  point: '.' | ',' | null;               // the decimal separator for `decimal`
  fonts: EmbeddedFont[];                 // candidates, in order (empty: none reusable)
  space: number;                         // 1/1000 em
  tracking: number;                      // 1/1000 em, added after every non-space glyph
  standIn: boolean;                      // the original font isn't embedded: drawing in the stand-in is no substitution
};
/**
 * A run of the page's own text that Edit text can pick (see runs.ts). View space; em values are fractions of the
 * size, spacing in 1/1000 em. `targets` are one `[x, y]` per original glyph, `mask` the colour of the paper under
 * the run, `fonts` the candidate font ids in order (keys of `PageRuns.fonts`), and `standIn` the bundled font to use
 * when none of them has the new text (`embedded`: the original font is in the file).
 */
export type TextRun = {
  key: string; text: string; x: number; baseline: number; width: number; size: number; color: string;
  box: [number, number, number, number]; ascent: number; descent: number; targets: [number, number][];
  anchor: TextAnchor; point: '.' | ',' | null; space: number; tracking: number; mask: string;
  fonts: string[];
  standIn: { font: FontFamilyId; bold: boolean; italic: boolean; embedded: boolean };
};
/** A page's runs and the embedded fonts they name. */
export type PageRuns = { runs: TextRun[]; fonts: Record<string, EmbeddedFont> };
