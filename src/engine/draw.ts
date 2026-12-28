// SPDX-License-Identifier: AGPL-3.0-only
// Draws page objects (added text, pictures, ink, shapes, lines, pens, text marks and comments) into a document's pages as ordinary page
// content. Runs in the worker on a fresh copy for every save.
import { Image, PDFDocument, type Font, type Matrix, type PDFObject } from 'mupdf';
import { fontKey } from '../text/fonts';
import { advance, drawableText, hasGlyphs, type Layout } from '../text/layout';
import { itemMatrix } from './geometry';
import { inkOutlines, penOutlines } from './ink';
import { blends, markupPolygons } from './markup';
import { commentHeight, layoutOf, textOrigin } from './objects';
import { pageGeometry, writeRecord } from './record';
import { sha256Hex } from './sha256';
import { arrowHeadSegments, bubbleSegments, BUBBLE_LINE, lineSegments, MITER_LIMIT, segmentsToPdf, shapeSegments } from './shapes';
import { isTagged, tagPage, type TagItem } from './structure';
import type { CommentObject, EmbeddedFont, ImageObject, InkObject, LineObject, MarkupObject, PageObject, PenObject, ShapeObject, TextObject } from './types';

/** `one` then `two`, as MuPDF's Matrix.concat. */
function concat(one: Matrix, two: Matrix): Matrix {
  const [a, b, c, d, e, f] = one;
  const [A, B, C, D, E, F] = two;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

export function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c;
  if (det === 0) throw new Error('page transform is not invertible');
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return [ia, ib, ic, id, -e * ia - f * ic, -e * ib - f * id];
}

/** A number for a content stream: at most 4 decimals, no exponent, no negative zero. */
export function num(n: number): string {
  const r = Math.round(n * 10_000) / 10_000;
  return r === 0 ? '0' : String(r);
}

/** A PDF string: literal when it is printable ASCII, else UTF-16BE hex with a byte order mark. */
function pdfString(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (ch) => `\\${ch}`)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

/** `#RRGGBB` as RGB operands; black if the colour can't be read. */
function rgb(color: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const [r, g, b] = m ? m.slice(1).map((h) => parseInt(h, 16) / 255) : [0, 0, 0];
  return `${num(r)} ${num(g)} ${num(b)}`;
}

/** `#RRGGBB` as an RGB fill operator. */
export const fill = (color: string): string => `${rgb(color)} rg`;
/** `#RRGGBB` as an RGB stroke operator. */
const stroke = (color: string): string => `${rgb(color)} RG`;

/** Glyph widths (1/1000 em) the PDF reader will use, from a CID font's W array. */
function cidWidths(font: PDFObject): (gid: number) => number {
  const cid = font.get('DescendantFonts').resolve().get(0).resolve();
  const dw = cid.get('DW');
  const fallback = dw.isNumber() ? dw.asNumber() : 1000;
  const widths = new Map<number, number>();
  const w = cid.get('W').resolve();
  for (let i = 0; w.isArray() && i < w.length; ) {
    const first = w.get(i).asNumber();
    const next = w.get(i + 1).resolve();
    if (next.isArray()) {
      for (let j = 0; j < next.length; j++) widths.set(first + j, next.get(j).asNumber());
      i += 2;
    } else {
      const last = next.asNumber();
      const width = w.get(i + 2).asNumber();
      for (let g = first; g <= last; g++) widths.set(g, width);
      i += 3;
    }
  }
  return (gid) => widths.get(gid) ?? fallback;
}

type DocFont = { ref: PDFObject; width: (gid: number) => number };

/** One character to draw: its glyph id and the advance layoutText gave it, in 1/1000 em. A gap (`gid` -1) is room with no glyph. */
type Glyph = { gid: number; advance: number };
type PlannedLine = { index: number; x: number; glyphs: Glyph[] };
type Planned = { obj: TextObject | CommentObject; layout: Layout; key: string; lines: PlannedLine[] };

/** Key prefix of a font made from one of the document's own programs (`embedded:<id>`), apart from the bundled fonts' `fontKey`s. */
const EMBEDDED = 'embedded:';

/**
 * Lays an object out and picks its glyphs. Characters the metrics lack are glyph 0, the missing glyph. An edited line in
 * glyphs mode (see `textLayout`) takes its glyph ids and advances from the layout, in the document's own font, which must
 * be in `embedded` (else `missing-font:<id>`).
 */
function plan(obj: TextObject | CommentObject, fonts: Map<string, Font>, embedded: Map<string, Font>): Planned | null {
  const layout = layoutOf(obj);
  if (!layout) return null;
  if (layout.embedded) {
    const { font: id, glyphs: laid } = layout.embedded;
    if (!embedded.has(id)) throw new Error(`missing-font:${id}`);
    const unit = 1000 / obj.style.size;
    const glyphs = laid.map(({ gid, x }, i) => ({ gid, advance: ((i + 1 < laid.length ? laid[i + 1].x : layout.width) - x) * unit }));
    return { obj, layout, key: EMBEDDED + id, lines: [{ index: 0, x: 0, glyphs }] };
  }
  const key = fontKey(layout.font, obj.style);
  const font = fonts.get(key);
  if (!font) throw new Error(`Font ${key} is not loaded`);
  const lines: PlannedLine[] = [];
  layout.lines.forEach((line, index) => {
    const glyphs: Glyph[] = [];
    for (const ch of drawableText(line.text)) {
      const gid = hasGlyphs(layout.font, obj.style, ch) ? font.encodeCharacter(ch.codePointAt(0) ?? 0) : 0;
      glyphs.push({ gid, advance: advance(layout.font, obj.style, ch) });
    }
    if (glyphs.length > 0) lines.push({ index, x: line.x, glyphs });
  });
  return { obj, layout, key, lines };
}

const hex4 = (gid: number) => gid.toString(16).padStart(4, '0');

/**
 * One line as a TJ array of glyph ids (Identity-H, so codes are glyph ids). PDF widths are truncated
 * to whole 1/1000 em, so whenever the drift from the layout's exact advances reaches 0.005 pt, a TJ
 * adjustment pulls the next glyph back to where layoutText put it.
 */
function showLine(glyphs: Glyph[], size: number, f: DocFont): string {
  const parts: string[] = [];
  let hex = '';
  let drift = 0; // where the PDF would put the next glyph minus where the layout does, 1/1000 em
  for (const { gid, advance } of glyphs) {
    // A gap has no glyph: the layout moves on by its advance and the PDF doesn't, which is all drift.
    if (gid >= 0) hex += hex4(gid);
    drift += (gid >= 0 ? f.width(gid) : 0) - advance;
    if (Math.abs(drift) * size >= 5) {
      const adjust = Math.round(drift * 1000) / 1000;
      if (hex) parts.push(`<${hex}>`);
      parts.push(num(adjust));
      hex = '';
      drift -= adjust;
    }
  }
  if (hex) parts.push(`<${hex}>`);
  return `[${parts.join(' ')}] TJ`;
}

/**
 * Adds the fonts to `doc`, subset to exactly the glyphs used. Subsetting happens in a scratch
 * document (one page showing every used glyph), never in `doc`, so the document's own fonts,
 * including form field fonts only in /AcroForm /DR, are left alone. The subset fonts are grafted in.
 */
function embedFonts(doc: PDFDocument, used: Map<string, { font: Font; gids: Set<number> }>): Map<string, DocFont> {
  const out = new Map<string, DocFont>();
  if (used.size === 0) return out;
  const scratch = new PDFDocument();
  const graft = doc.newGraftMap();
  const refs: PDFObject[] = [];
  try {
    const fontDict: Record<string, PDFObject> = {};
    let content = '';
    for (const { font, gids } of used.values()) {
      const name = `F${refs.length}`;
      const ref = scratch.addFont(font);
      refs.push(ref);
      fontDict[name] = ref;
      content += `BT /${name} 12 Tf <${[0, ...gids].map(hex4).join('')}> Tj ET\n`;
    }
    scratch.insertPage(-1, scratch.addPage([0, 0, 100, 100], 0, { Font: fontDict }, content));
    scratch.subsetFonts();
    [...used.keys()].forEach((key, i) => {
      const ref = graft.graftObject(refs[i]);
      out.set(key, { ref, width: cidWidths(ref) });
    });
    return out;
  } finally {
    for (const ref of refs) ref.destroy();
    graft.destroy();
    scratch.destroy();
  }
}

/** A /ToUnicode CMap mapping each glyph id of `glyphs` (the first character seen for one wins) to its character: bfchar blocks of at most 100, two byte codes. */
export function toUnicodeCMap(glyphs: EmbeddedFont['glyphs']): string {
  const byGid = new Map<number, string>();
  for (const [ch, [gid]] of Object.entries(glyphs)) if (gid > 0 && !byGid.has(gid)) byGid.set(gid, ch);
  const utf16 = (ch: string) => Array.from({ length: ch.length }, (_, i) => hex4(ch.charCodeAt(i))).join('');
  const rows = [...byGid].map(([gid, ch]) => `<${hex4(gid)}> <${utf16(ch)}>`);
  const out = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];
  for (let i = 0; i < rows.length; i += 100) {
    const block = rows.slice(i, i + 100);
    out.push(`${block.length} beginbfchar`, ...block, 'endbfchar');
  }
  out.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', '');
  return out.join('\n');
}

/**
 * Adds the document's own fonts (`Font`s made from embedded programs) to `doc`, one Type0 Identity-H font each, whole
 * (they are already the document's subsets, and `doc` is never subset). MuPDF can't make a /ToUnicode for them, so it is
 * written here from the glyph map, and the new text extracts.
 */
function embedOwn(doc: PDFDocument, used: Map<string, { font: Font; glyphs: EmbeddedFont['glyphs'] }>): Map<string, DocFont> {
  const out = new Map<string, DocFont>();
  for (const [key, { font, glyphs }] of used) {
    const ref = doc.addFont(font);
    const stream = doc.addStream(new TextEncoder().encode(toUnicodeCMap(glyphs)), {});
    try {
      ref.put('ToUnicode', stream);
    } finally {
      stream.destroy();
    }
    out.set(key, { ref, width: cidWidths(ref) });
  }
  return out;
}

/** The page's own resources dictionary: a shallow copy of the inherited one, so adding to it never changes resources shared with (or inherited by) other pages. */
export function ownResources(doc: PDFDocument, page: PDFObject): PDFObject {
  // A page with no resources anywhere (a damaged file) gets an empty dictionary.
  const entry = page.getInheritable('Resources');
  const inherited = entry.isNull() ? entry : entry.resolve();
  const resources = doc.newDictionary();
  if (inherited.isDictionary()) inherited.forEach((v, k) => resources.put(k, v));
  page.put('Resources', resources);
  return resources;
}

/** `resources`' own copy of its sub-dictionary `key` (/Font or /XObject), for the same reason. */
function ownDictionary(doc: PDFDocument, resources: PDFObject, key: string): PDFObject {
  const dict = doc.newDictionary();
  const entry = resources.get(key);
  // A missing entry is null, which can't be resolved.
  const old = entry.isNull() ? entry : entry.resolve();
  if (old.isDictionary()) old.forEach((v, k) => dict.put(k, v));
  resources.put(key, dict);
  return dict;
}

const isSpace = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelimiter = (c: number) => '()<>[]{}/%'.includes(String.fromCharCode(c));

/**
 * How a content stream leaves the graphics state stack: `excess` is the number of `Q` with no `q`
 * to restore, `open` the number of `q` never restored. Strings, comments and inline image data are
 * skipped, so a `q` inside them doesn't count.
 */
export function stackBalance(b: Uint8Array): { excess: number; open: number } {
  let open = 0;
  let excess = 0;
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (isSpace(c)) {
      i++;
    } else if (c === 0x25) {
      // % comment, to the end of the line
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
    } else if (c === 0x28) {
      // (literal string), with nesting and backslash escapes
      let nest = 0;
      for (; i < n; i++) {
        if (b[i] === 0x5c) i++;
        else if (b[i] === 0x28) nest++;
        else if (b[i] === 0x29 && --nest === 0) break;
      }
      i++;
    } else if ((c === 0x3c || c === 0x3e) && b[i + 1] === c) {
      // << or >>, a dictionary's delimiters
      i += 2;
    } else if (c === 0x3c) {
      // <hex string>
      while (i < n && b[i] !== 0x3e) i++;
      i++;
    } else if (isDelimiter(c)) {
      // << >> [ ] { } and the slash of a name, whose characters are then read as a token
      i++;
      if (c === 0x2f) while (i < n && !isSpace(b[i]) && !isDelimiter(b[i])) i++;
    } else {
      const start = i;
      while (i < n && !isSpace(b[i]) && !isDelimiter(b[i])) i++;
      const len = i - start;
      if (len === 1 && c === 0x71) open++;
      else if (len === 1 && c === 0x51) {
        if (open > 0) open--;
        else excess++;
      } else if (len === 2 && c === 0x49 && b[start + 1] === 0x44) {
        // ID: inline image data runs to an EI between white space (or the end).
        i++;
        while (i < n && !(isSpace(b[i - 1]) && b[i] === 0x45 && b[i + 1] === 0x49 && (i + 2 >= n || isSpace(b[i + 2])))) i++;
        i += 2;
      }
    }
  }
  return { excess, open };
}

/** The decoded bytes of every content stream, in order, joined by new lines. Null if one can't be read. */
function contentBytes(streams: PDFObject[]): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  try {
    for (const s of streams) {
      const buf = s.readStream();
      try {
        chunks.push(buf.asUint8Array().slice(), new Uint8Array([10]));
      } finally {
        buf.destroy();
      }
    }
  } catch {
    return null;
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The font's PostScript name (name ID 6) from a TrueType or OpenType file, or null. */
export function postScriptName(ttf: Uint8Array): string | null {
  try {
    const view = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
    let table = -1;
    for (let i = 0, n = view.getUint16(4); i < n; i++) {
      const at = 12 + i * 16;
      if (String.fromCharCode(...ttf.subarray(at, at + 4)) === 'name') table = view.getUint32(at + 8);
    }
    if (table < 0) return null;
    const count = view.getUint16(table + 2);
    const strings = table + view.getUint16(table + 4);
    let found: string | null = null;
    for (let i = 0; i < count; i++) {
      const r = table + 6 + i * 12;
      const platform = view.getUint16(r);
      if (view.getUint16(r + 6) !== 6 || (platform !== 1 && platform !== 3)) continue;
      const length = view.getUint16(r + 8);
      const offset = strings + view.getUint16(r + 10);
      let name = '';
      if (platform === 3) for (let j = 0; j + 1 < length; j += 2) name += String.fromCharCode(view.getUint16(offset + j));
      else name = String.fromCharCode(...ttf.subarray(offset, offset + length));
      found = name;
      if (platform === 3) break;
    }
    // PostScript names are printable ASCII without PDF delimiters.
    const clean = (found ?? '').replace(/[^\x21-\x7e]|[()<>[\]{}/%]/g, '');
    return clean === '' ? null : clean;
  } catch {
    return null;
  }
}

/** What a tagged PDF's reading structure calls each kind of object. */
const ALT_IMAGE = 'Image';
const ALT_SIGNATURE = 'Signature';

/** The structure element for an object, or null for artifacts (shapes, lines, pens and marks, which carry no text). */
function tagItemOf(obj: PageObject): TagItem | null {
  if (obj.type === 'text' || obj.type === 'comment') return { id: obj.id, role: 'P' };
  if (obj.type !== 'image' && obj.type !== 'ink') return null;
  return { id: obj.id, role: 'Figure', alt: obj.type === 'ink' || obj.signature ? ALT_SIGNATURE : ALT_IMAGE };
}

/** `n` to `digits` decimals, as `num`. */
function fixed(n: number, digits: number): string {
  const k = 10 ** digits;
  const r = Math.round(n * k) / k;
  return r === 0 ? '0' : String(r);
}

/**
 * Adds each picture in `hashes` to `doc` once, as an image XObject, and returns the references by
 * hash. A JPEG's own bytes are embedded (DCTDecode); a PNG becomes raw samples (compressed when
 * saved) with its transparency as a soft mask. The MuPDF images are destroyed here; only the
 * references stay.
 */
function embedImages(doc: PDFDocument, hashes: Set<string>, images: Map<string, Uint8Array>): Map<string, PDFObject> {
  const out = new Map<string, PDFObject>();
  try {
    for (const hash of hashes) {
      const bytes = images.get(hash);
      if (!bytes) throw new Error(`missing-image:${hash}`);
      const image = new Image(bytes);
      try {
        out.set(hash, doc.addImage(image));
      } finally {
        image.destroy();
      }
    }
  } catch (e) {
    // The caller never gets the references made so far, so they are released here.
    for (const ref of out.values()) ref.destroy();
    throw e;
  }
  return out;
}

/** `cm` for an image: the unit square (y up, as image space is) to user space through the item's place on the page. */
function imageMatrix(o: ImageObject, toUser: Matrix): Matrix {
  // Image space has y up and its top-left at (0, 1); the item's unit square has y down.
  return concat(concat([1, 0, 0, -1, 0, 1], itemMatrix(o)), toUser);
}

/** Ink as `q <cm> <colour> <polygons> f Q`: the shared outlines, in item points, turned into user space by `cm`. */
function inkOps(o: InkObject, toUser: Matrix): string[] {
  const local: Matrix = [1 / o.width, 0, 0, 1 / o.height, 0, 0];
  const cm = concat(concat(local, itemMatrix(o)), toUser);
  const paths = inkOutlines(o)
    .filter((poly) => poly.length > 0)
    .map((poly) => poly.map(([x, y], i) => `${fixed(x, 2)} ${fixed(y, 2)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h');
  return ['q', `${cm.map((n) => fixed(n, 6)).join(' ')} cm`, fill(o.color), ...paths, 'f', 'Q'];
}

/**
 * A shape as `q <cm> <width> w 0 j 4 M <colours> <path> S|B Q`: the outline in item points (as ink),
 * turned into user space by `cm`, which scales by 1 overall so the line weight is in points. Mitre joins
 * with the shared mitre limit; `B` strokes and fills when the shape has a fill.
 */
function shapeOps(o: ShapeObject, toUser: Matrix): string[] {
  const local: Matrix = [1 / o.width, 0, 0, 1 / o.height, 0, 0];
  const cm = concat(concat(local, itemMatrix(o)), toUser);
  return [
    'q',
    `${cm.map((n) => fixed(n, 6)).join(' ')} cm`,
    `${num(o.thickness)} w`,
    '0 j',
    `${MITER_LIMIT} M`,
    stroke(o.stroke),
    ...(o.fill === null ? [] : [fill(o.fill)]),
    ...segmentsToPdf(shapeSegments(o)),
    o.fill === null ? 'S' : 'B',
    'Q',
  ];
}

/** A line as `q <cm> <width> w 0 J <colour> <shaft> S Q`, and for an arrow its head, a closed triangle filled in the stroke colour. The path is in view space. */
function lineOps(o: LineObject, toUser: Matrix): string[] {
  const ops = ['q', `${toUser.map((n) => fixed(n, 6)).join(' ')} cm`, `${num(o.thickness)} w`, '0 J', stroke(o.stroke), ...segmentsToPdf(lineSegments(o)), 'S'];
  if (o.arrow) ops.push(fill(o.stroke), ...segmentsToPdf(arrowHeadSegments(o)), 'f');
  return [...ops, 'Q'];
}

/** `/<gs> gs` lines for an object that blends: the name of the page's Multiply graphics state, or none. */
const useState = (gs: string | null): string[] => (gs ? [`/${gs} gs`] : []);

/** Fills the polygons (`m l ... h`, 2 decimals) in the current coordinate system. */
const polygonPaths = (polys: [number, number][][]): string[] =>
  polys
    .filter((poly) => poly.length > 0)
    .map((poly) => poly.map(([x, y], i) => `${fixed(x, 2)} ${fixed(y, 2)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h');

/** A pen or highlighter as `q [/<gs> gs] <cm> <colour> <polygons> f Q`: ink's drawing with the pen's radius, and Multiply for a highlighter. One fill, so a group's strokes never darken where they cross. */
function penOps(o: PenObject, toUser: Matrix, gs: string | null): string[] {
  const local: Matrix = [1 / o.width, 0, 0, 1 / o.height, 0, 0];
  const cm = concat(concat(local, itemMatrix(o)), toUser);
  return ['q', ...useState(o.highlighter ? gs : null), `${cm.map((n) => fixed(n, 6)).join(' ')} cm`, fill(o.color), ...polygonPaths(penOutlines(o)), 'f', 'Q'];
}

/** A text mark as `q [/<gs> gs] <toUser cm> <colour> <polygons in view space> f Q`: a highlight blends with Multiply, an underline or strike-out is solid. */
function markupOps(o: MarkupObject, toUser: Matrix, gs: string | null): string[] {
  return ['q', ...useState(o.kind === 'highlight' ? gs : null), `${toUser.map((n) => fixed(n, 6)).join(' ')} cm`, fill(o.color), ...polygonPaths(markupPolygons(o)), 'f', 'Q'];
}

/** A comment's bubble as `q <toUser cm> 1 w 0 j <text colour> RG <fill> rg <path in view space> B Q`. */
function bubbleOps(o: CommentObject, layout: Layout, toUser: Matrix): string[] {
  const box = { x: o.x, y: o.y, width: o.width, height: commentHeight(o, layout) };
  return [
    'q',
    `${toUser.map((n) => fixed(n, 6)).join(' ')} cm`,
    `${num(BUBBLE_LINE)} w`,
    '0 j',
    stroke(o.color),
    fill(o.fill),
    ...segmentsToPdf(bubbleSegments(box, { x: o.tailX, y: o.tailY })),
    'B',
    'Q',
  ];
}

type Entry = { obj: PageObject; text: Planned | null };

/** Adds the Multiply blend mode ExtGState to `doc` once. The caller destroys it. */
function multiplyState(doc: PDFDocument): PDFObject {
  return doc.addObject({ Type: 'ExtGState', BM: 'Multiply' });
}

/**
 * Draws `objects` into `doc`'s pages. Each page that has objects keeps its content streams
 * untouched; its /Contents becomes an array: a stream of `q`s, the original streams, then a stream
 * that first restores the graphics state to the page's initial state (balancing any `q` the original
 * leaves open, and with one extra `q` for every unmatched `Q`) and then draws, itself in `q ... Q`,
 * each object as `/Leaflet <</Id (id)>> BDC ... EMC` around its text (and, when underlined, its
 * underline rectangles), its picture (`q <cm> /LeafletImg<n> Do Q`), its ink (filled outlines), or
 * its shape or line (stroked, and filled, vector paths), its pen or mark (filled polygons, a
 * highlighter or highlight with the Multiply blend state, see `blends`) or its comment (a bubble path, then
 * text); in a tagged PDF also inside `/P <</MCID n>> BDC ... EMC` (`/Figure` for pictures and ink),
 * one element of the reading structure per object, see structure.ts, except shapes, lines, pens and
 * marks, which are `/Artifact BMC ... EMC` and have none (a comment's bubble is an artifact, its text a `/P`). `fonts` holds a MuPDF Font per
 * `fontKey` (see fontsFor); they are added once each, subset to the glyphs used. `images` holds the
 * encoded bytes of every picture by hash (a missing one throws `missing-image:<hash>`); each is
 * added once as an image XObject, however often it is placed. Each page also gets a record of its
 * objects, of the XObject names it added and of the two added streams (see record.ts), so a later
 * open can take the drawing out again. `tag` false draws untagged even in a tagged PDF (see
 * saveWithObjects); `record` false writes no record on any page (the items are then ordinary content, as the
 * ones a redaction cuts are). Redaction and whiteout boxes in `objects` are ignored: redact.ts applies them.
 * `embedded` holds a `Font` per font program id of the document (see runs.ts `fontFor`): an edited line in glyphs mode
 * (see `textLayout`) is drawn in it, added once per save with a /ToUnicode and named `LeafletE<n>` on the page; one
 * whose id is missing throws `missing-font:<id>`.
 */
export function drawObjects(
  doc: PDFDocument,
  all: PageObject[],
  fonts: Map<string, Font>,
  images: Map<string, Uint8Array>,
  tag = true,
  record = true,
  embedded: Map<string, Font> = new Map(),
): void {
  const objects = all.filter((o) => o.type !== 'redact');
  const byPage = new Map<number, Entry[]>();
  const used = new Map<string, { font: Font; gids: Set<number> }>();
  const own = new Map<string, { font: Font; glyphs: EmbeddedFont['glyphs'] }>();
  const hashes = new Set<string>();
  const count = doc.countPages();
  for (const obj of objects) {
    let planned: Planned | null = null;
    if (obj.type === 'text' || obj.type === 'comment') {
      planned = plan(obj, fonts, embedded);
      if (!planned) continue;
    } else if (obj.type === 'image') {
      if (!images.has(obj.image)) throw new Error(`missing-image:${obj.image}`);
      hashes.add(obj.image);
    }
    if (!Number.isInteger(obj.page) || obj.page < 0 || obj.page >= count) throw new Error(`No page ${obj.page + 1}`);
    byPage.set(obj.page, [...(byPage.get(obj.page) ?? []), { obj, text: planned }]);
    if (!planned) continue;
    if (planned.key.startsWith(EMBEDDED)) {
      const id = planned.key.slice(EMBEDDED.length);
      const glyphs = (obj.type === 'text' ? obj.source?.fonts.find((f) => f.id === id)?.glyphs : undefined) ?? {};
      let o = own.get(planned.key);
      if (!o) own.set(planned.key, (o = { font: embedded.get(id)!, glyphs: {} }));
      for (const [ch, entry] of Object.entries(glyphs)) if (!Object.hasOwn(o.glyphs, ch)) o.glyphs[ch] = entry;
      continue;
    }
    let u = used.get(planned.key);
    if (!u) {
      u = { font: fonts.get(planned.key)!, gids: new Set() };
      used.set(planned.key, u);
    }
    for (const line of planned.lines) for (const g of line.glyphs) u.gids.add(g.gid);
  }
  const docFonts = embedFonts(doc, used);
  for (const [key, f] of embedOwn(doc, own)) docFonts.set(key, f);
  const docImages = embedImages(doc, hashes, images);
  const tagged = tag && isTagged(doc);
  // One Multiply graphics state for the whole save, only when something blends.
  const blend = objects.some(blends) ? multiplyState(doc) : null;

  try {
    for (const [index, entries] of byPage) drawPage(doc, index, entries, docFonts, docImages, tagged, blend, record);
  } finally {
    for (const ref of docImages.values()) ref.destroy();
    blend?.destroy();
  }
}

/**
 * Appends drawing to a page: its /Contents becomes `[q-stream, ...the original streams, Q-stream]`, where
 * the first stream is `1 + excess` `q`s and the last restores the graphics state to the page's initial
 * state (see `stackBalance`) and then holds `ops` (one operator line each, ending with an empty line).
 * Returns the bytes of the two added streams, which the record fingerprints.
 */
export function appendContent(doc: PDFDocument, pageObj: PDFObject, ops: string[]): { before: Uint8Array; after: Uint8Array } {
  const old = pageObj.get('Contents');
  const streams: PDFObject[] = [];
  if (old.isArray()) old.forEach((s) => streams.push(s));
  else if (!old.isNull()) streams.push(old);
  const bytes = contentBytes(streams);
  const { excess, open } = bytes ? stackBalance(bytes) : { excess: 0, open: 0 };

  const encoder = new TextEncoder();
  const before = encoder.encode('q\n'.repeat(1 + excess));
  const after = encoder.encode(`\n${'Q\n'.repeat(open + 1)}${ops.join('\n')}`);
  const contents = doc.newArray();
  contents.push(doc.addStream(before, {}));
  for (const s of streams) contents.push(s);
  contents.push(doc.addStream(after, {}));
  pageObj.put('Contents', contents);
  return { before, after };
}

function drawPage(
  doc: PDFDocument,
  index: number,
  entries: Entry[],
  docFonts: Map<string, DocFont>,
  docImages: Map<string, PDFObject>,
  tagged: boolean,
  blend: PDFObject | null,
  record: boolean,
): void {
  const page = doc.loadPage(index);
  try {
    // View space to user space: MuPDF's page transform maps user space to the page as shown.
    const toUser = invert(page.getTransform());
    const pageObj = page.getObject();
    const resources = ownResources(doc, pageObj);
    const pageFonts = ownDictionary(doc, resources, 'Font');
    const pageImages = entries.some(({ obj }) => obj.type === 'image') ? ownDictionary(doc, resources, 'XObject') : null;
    // The Multiply state, named on this page only when something here blends.
    let gs: string | null = null;
    if (blend && entries.some(({ obj }) => blends(obj))) {
      const states = ownDictionary(doc, resources, 'ExtGState');
      let k = 1;
      while (!states.get(`LeafletGS${k}`).isNull()) k++;
      gs = `LeafletGS${k}`;
      states.put(gs, blend);
    }
    const names = new Map<string, string>();
    const imageNames = new Map<string, string>();
    const xobjects: Record<string, string> = {};
    const ops: string[] = ['q', '0 Tc 0 Tw 100 Tz 0 TL 0 Tr 0 Ts'];
    // In a tagged PDF each object is an element of the reading structure, so its marked content names the element.
    // Shapes, lines, pens and marks are artifacts, not elements: the MCIDs belong to the other entries, in order.
    const tags = entries.flatMap(({ obj }) => tagItemOf(obj) ?? []);
    const mcids = tagged ? tagPage(doc, doc.findPage(index), tags) : null;
    let nextTag = 0;

    for (const { obj, text } of entries) {
      ops.push(`/Leaflet <</Id ${pdfString(obj.id)}>> BDC`);
      // A comment is two things: its bubble is an artifact and its text a /P, each wrapped on its own.
      const wrap = (inner: string[], role: 'P' | 'Figure' | null): string[] => {
        if (!mcids) return inner;
        return [role === null ? '/Artifact BMC' : `/${role} <</MCID ${mcids[nextTag++]}>> BDC`, ...inner, 'EMC'];
      };
      if (obj.type === 'comment' && text) {
        ops.push(...wrap(bubbleOps(obj, text.layout, toUser), null), ...wrap(textOps(text, toUser, docFonts, pageFonts, names), 'P'));
      } else if (text) {
        ops.push(...wrap(textOps(text, toUser, docFonts, pageFonts, names), 'P'));
      } else if (obj.type === 'image') {
        let name = imageNames.get(obj.image);
        if (!name) {
          let k = 1;
          while (!pageImages!.get(`LeafletImg${k}`).isNull()) k++;
          name = `LeafletImg${k}`;
          pageImages!.put(name, docImages.get(obj.image)!);
          imageNames.set(obj.image, name);
        }
        xobjects[obj.id] = name;
        ops.push(...wrap(['q', `${imageMatrix(obj, toUser).map(num).join(' ')} cm`, `/${name} Do`, 'Q'], 'Figure'));
      } else if (obj.type === 'ink') {
        ops.push(...wrap(inkOps(obj, toUser), 'Figure'));
      } else if (obj.type === 'shape') {
        ops.push(...wrap(shapeOps(obj, toUser), null));
      } else if (obj.type === 'line') {
        ops.push(...wrap(lineOps(obj, toUser), null));
      } else if (obj.type === 'pen') {
        ops.push(...wrap(penOps(obj, toUser, gs), null));
      } else if (obj.type === 'markup') {
        ops.push(...wrap(markupOps(obj, toUser, gs), null));
      }
      ops.push('EMC');
    }
    ops.push('Q', '');

    const { before, after } = appendContent(doc, pageObj, ops);

    if (record) {
      const { rotate, box } = pageGeometry(page);
      writeRecord(doc, pageObj, {
        v: 1,
        objects: entries.map(({ obj: { page: _page, ...rest } }) => rest),
        page: { rotate, box },
        before: sha256Hex(before),
        after: sha256Hex(after),
        fonts: [...names.values()],
        xobjects,
        gstates: gs ? [gs] : [],
        struct: tagged,
      });
    }
  } finally {
    page.destroy();
  }
}

/** The operators for one text box or comment's text (inside its marked content): the text, and its underline rectangles when underlined. */
function textOps(
  { obj, layout, key, lines }: Planned,
  toUser: Matrix,
  docFonts: Map<string, DocFont>,
  pageFonts: PDFObject,
  names: Map<string, string>,
): string[] {
  const ops: string[] = [];
  const origin = textOrigin(obj);
  const f = docFonts.get(key)!;
  let name = names.get(key);
  if (!name) {
    // The document's own fonts are LeafletE<n>, the bundled ones Leaflet<n>.
    const prefix = key.startsWith(EMBEDDED) ? 'LeafletE' : 'Leaflet';
    let n = 0;
    while (!pageFonts.get(`${prefix}${n}`).isNull()) n++;
    name = `${prefix}${n}`;
    pageFonts.put(name, f.ref);
    names.set(key, name);
  }
  ops.push('BT', fill(obj.color), `/${name} ${num(obj.style.size)} Tf`);
  for (const line of lines) {
    // Text space at the baseline: x along the line, y up, in view space, then to user space.
    const baseline = origin.y + line.index * layout.lineHeight + layout.ascent;
    const tm = concat([1, 0, 0, -1, origin.x + line.x, baseline], toUser);
    ops.push(`${tm.map(num).join(' ')} Tm`, showLine(line.glyphs, obj.style.size, f));
  }
  ops.push('ET');
  // Underlines: filled rectangles in view space (mapped by cm), under each line's drawn text.
  const u = layout.underline;
  const rects = u
    ? lines
        .map(({ index, x }) => ({ index, x, ink: layout.lines[index].inkWidth }))
        .filter(({ ink }) => ink > 0)
        .map(({ index, x, ink }) => {
          const top = origin.y + index * layout.lineHeight + layout.ascent + u.offset;
          return `${num(origin.x + x)} ${num(top)} ${num(ink)} ${num(u.thickness)} re`;
        })
    : [];
  if (u && rects.length > 0) ops.push('q', `${toUser.map(num).join(' ')} cm`, fill(obj.color), ...rects, 'f', 'Q');
  return ops;
}
