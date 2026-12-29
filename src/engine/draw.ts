// SPDX-License-Identifier: AGPL-3.0-only
// Draws page objects (added text, pictures, ink, shapes, lines, pens, text marks and comments) into a document's pages as ordinary page
// content. Runs in the worker on a fresh copy for every save.
import { Image, PDFDocument, type Font, type Matrix, type PDFObject } from 'mupdf';
import { fontKey } from '../text/fonts';
import { advance, drawableText, hasGlyphs, type Layout } from '../text/layout';
import { isDelimiter, isSpace } from './content';
import { itemMatrix } from './geometry';
import { inkOutlines, penOutlines } from './ink';
import { blends, markupPolygons } from './markup';
import { fixed } from './numbers';
import { commentHeight, layoutOf, textOrigin } from './objects';
import { contentStreams, copyOf, readAll } from './pdfobj';
import { pageGeometry, writeRecord } from './record';
import { newType3Cache, readType3Part, TextFonts, type3PartFor, type Type3Cache, type Type3Part } from './runs';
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

/** A number for a content stream: at most 4 decimals, no exponent. */
export const num = (n: number): string => fixed(n, 4);

/** `cm` with the matrix's numbers to 6 decimals. */
const cmOp = (m: Matrix): string => `${m.map((n) => fixed(n, 6)).join(' ')} cm`;

/** The matrix of an object drawn in its own points: scaled by 1 overall, placed on the page as the item is, then to user space. */
const sizedMatrix = (o: Parameters<typeof itemMatrix>[0], toUser: Matrix): Matrix => concat(concat([1 / o.width, 0, 0, 1 / o.height, 0, 0], itemMatrix(o)), toUser);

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

/** A font the page can show: its reference, how many bytes a character code takes (2 for the Identity-H fonts, 1 for a Type 3 copy), and the width the PDF reader will give a code, in 1/1000 em. */
type DocFont = { ref: PDFObject; bytes: 1 | 2; width: (code: number) => number };

/**
 * A font of the document that an edited line is drawn in, by the id its layout names: a `Font` made from an embedded
 * program, or (a Type 3 part) the object number the dispatcher found the part at in the open document. The number is
 * only a hint: the part is read there again and its id checked, and `locateParts` looks the id up in the save's copy
 * when the numbering differs (an unlocked copy is written with new numbers).
 */
export type OwnFont = Font | { type3: number };

/** One character to draw: its code (a glyph id, or a Type 3 character code) and the advance layoutText gave it, in 1/1000 em. A gap (`gid` -1) is room with no glyph. */
type Glyph = { gid: number; advance: number };
/** Glyphs drawn in one font in a row, shown from their own `Tm` at `x` (points from the line's start). */
type Segment = { key: string; x: number; glyphs: Glyph[] };
type PlannedLine = { index: number; x: number; segments: Segment[] };
type Planned = { obj: TextObject | CommentObject; layout: Layout; lines: PlannedLine[] };

/** Key prefix of a font made from one of the document's own programs (`embedded:<id>`), apart from the bundled fonts' `fontKey`s. */
const EMBEDDED = 'embedded:';
/** Key prefix of a copy of a Type 3 part (`type3:<part id>`). */
const TYPE3 = 'type3:';
const isOwnKey = (key: string): boolean => key.startsWith(EMBEDDED) || key.startsWith(TYPE3);

/** The glyph id of `ch` in a bundled font: glyph 0, the missing glyph, when the metrics lack it. */
const bundledGid = (font: Font, layout: Layout, style: TextObject['style'], ch: string): number =>
  hasGlyphs(layout.font, style, ch) ? font.encodeCharacter(ch.codePointAt(0) ?? 0) : 0;

/**
 * Lays an object out and picks its glyphs. Characters the metrics lack are glyph 0, the missing glyph. An edited line in
 * glyphs mode (see `textLayout`) is drawn letter by letter: a segment per run of glyphs in one font, the document's own
 * (a program, or a copy of a Type 3 part, each of which must be in `embedded`, else `missing-font:<id>`) or the bundled
 * stand-in for a borrowed letter. A gap (a space no candidate has) only adds drift to the segment before it, and is
 * dropped at the start and the end of a segment, since every segment is placed by its own `Tm`.
 */
function plan(obj: TextObject | CommentObject, fonts: Map<string, Font>, embedded: Map<string, OwnFont>): Planned | null {
  const layout = layoutOf(obj);
  if (!layout) return null;
  const standIn = fontKey(layout.font, obj.style);
  if (layout.embedded) {
    const { fonts: draws, glyphs: laid } = layout.embedded;
    for (const { id, kind } of draws) {
      const own = embedded.get(id);
      // A Type 3 part needs an object number and a program a Font, so a mismatched entry never reaches `addFont`.
      if (!own || ('type3' in own) !== (kind === 'type3')) throw new Error(`missing-font:${id}`);
    }
    const unit = 1000 / obj.style.size;
    const segments: Segment[] = [];
    laid.forEach(({ gid, x, ch, font }, i) => {
      const advance = ((i + 1 < laid.length ? laid[i + 1].x : layout.width) - x) * unit;
      if (font === -2) {
        segments.at(-1)?.glyphs.push({ gid: -1, advance });
        return;
      }
      let key: string;
      let code = gid;
      if (font === -1) {
        key = standIn;
        const face = fonts.get(key);
        if (!face) throw new Error(`Font ${key} is not loaded`);
        code = bundledGid(face, layout, obj.style, ch);
      } else {
        key = (draws[font].kind === 'program' ? EMBEDDED : TYPE3) + draws[font].id;
      }
      let segment = segments.at(-1);
      if (!segment || segment.key !== key) segments.push((segment = { key, x, glyphs: [] }));
      segment.glyphs.push({ gid: code, advance });
    });
    for (const { glyphs } of segments) while (glyphs.length > 0 && glyphs[glyphs.length - 1].gid === -1) glyphs.pop();
    return { obj, layout, lines: [{ index: 0, x: 0, segments }] };
  }
  const font = fonts.get(standIn);
  if (!font) throw new Error(`Font ${standIn} is not loaded`);
  const lines: PlannedLine[] = [];
  layout.lines.forEach((line, index) => {
    const glyphs: Glyph[] = [];
    for (const ch of drawableText(line.text)) {
      glyphs.push({ gid: bundledGid(font, layout, obj.style, ch), advance: advance(layout.font, obj.style, ch) });
    }
    if (glyphs.length > 0) lines.push({ index, x: line.x, segments: [{ key: standIn, x: 0, glyphs }] });
  });
  return { obj, layout, lines };
}

const hex4 = (gid: number) => gid.toString(16).padStart(4, '0');
const hex2 = (code: number) => code.toString(16).padStart(2, '0');

/**
 * One segment as a TJ array of character codes (glyph ids for the Identity-H fonts, one byte codes for a Type 3 copy). PDF widths are truncated
 * to whole 1/1000 em, so whenever the drift from the layout's exact advances reaches 0.005 pt, a TJ
 * adjustment pulls the next glyph back to where layoutText put it.
 */
function showLine(glyphs: Glyph[], size: number, f: DocFont): string {
  const parts: string[] = [];
  let hex = '';
  let drift = 0; // where the PDF would put the next glyph minus where the layout does, 1/1000 em
  for (const { gid, advance } of glyphs) {
    // A gap has no glyph: the layout moves on by its advance and the PDF doesn't, which is all drift.
    if (gid >= 0) hex += f.bytes === 1 ? hex2(gid) : hex4(gid);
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
      out.set(key, { ref, bytes: 2, width: cidWidths(ref) });
    });
    return out;
  } finally {
    for (const ref of refs) ref.destroy();
    graft.destroy();
    scratch.destroy();
  }
}

const utf16 = (ch: string): string => Array.from({ length: ch.length }, (_, i) => hex4(ch.charCodeAt(i))).join('');

/** A /ToUnicode CMap over `codespace` with a bfchar row per entry, in blocks of at most 100. */
function cmapText(rows: string[], codespace: string): string {
  const out = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    codespace,
    'endcodespacerange',
  ];
  for (let i = 0; i < rows.length; i += 100) {
    const block = rows.slice(i, i + 100);
    out.push(`${block.length} beginbfchar`, ...block, 'endbfchar');
  }
  out.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', '');
  return out.join('\n');
}

/** A /ToUnicode CMap mapping each glyph id of `glyphs` (the first character seen for one wins) to its character: bfchar blocks of at most 100, two byte codes. */
export function toUnicodeCMap(glyphs: EmbeddedFont['glyphs']): string {
  const byGid = new Map<number, string>();
  for (const [ch, [gid]] of Object.entries(glyphs)) if (gid > 0 && !byGid.has(gid)) byGid.set(gid, ch);
  return cmapText(
    [...byGid].map(([gid, ch]) => `<${hex4(gid)}> <${utf16(ch)}>`),
    '<0000> <FFFF>',
  );
}

/** The same for a Type 3 copy: one byte codes (codespace `<00> <FF>`), each mapped to its character. */
export function toUnicodeCMap1(codes: Map<number, string>): string {
  return cmapText(
    [...codes].map(([code, ch]) => `<${hex2(code)}> <${utf16(ch)}>`),
    '<00> <FF>',
  );
}

/**
 * Adds the document's own fonts (`Font`s made from embedded programs) to `doc`, one Type0 Identity-H font each, whole
 * (they are already the document's subsets, and `doc` is never subset). MuPDF can't make a /ToUnicode for them, so it is
 * written here from the glyph map, and the new text extracts. Each font goes into `out` as soon as it is added, so the
 * caller destroys every reference even when a later one fails.
 */
function embedOwn(doc: PDFDocument, used: Map<string, { font: Font; glyphs: EmbeddedFont['glyphs'] }>, out: Map<string, DocFont>): void {
  for (const [key, { font, glyphs }] of used) {
    const ref = doc.addFont(font);
    out.set(key, { ref, bytes: 2, width: cidWidths(ref) });
    const stream = doc.addStream(new TextEncoder().encode(toUnicodeCMap(glyphs)), {});
    try {
      ref.put('ToUnicode', stream);
    } finally {
      stream.destroy();
    }
  }
}

/** The part with id `id` as `doc` has it at object `number`, with its id read again from the dictionary as it is now; null when it isn't there. */
function partAt(doc: PDFDocument, number: number, id: string, made: PDFObject[], cache: Type3Cache): Type3Part | null {
  try {
    const ref = doc.newIndirect(number);
    made.push(ref);
    const part = readType3Part(ref, number, cache);
    if (!part) return null;
    // Its dictionary is a wrapper made here: kept (and destroyed by the caller) only for the part that is wanted.
    if (part.id !== id) {
      part.dict.destroy();
      return null;
    }
    made.push(part.dict);
    return part;
  } catch {
    return null;
  }
}

/**
 * `embedded` with every Type 3 part's object number checked against `doc` (a fresh copy of the original, before anything
 * is removed from it): the part is read at its number and its id compared, and when it isn't there (an unlocked copy is
 * written with new numbers) the id is looked up in the copy's pages. A part found nowhere keeps its entry, so drawing it
 * fails with `missing-font:<id>`.
 */
export function locateParts(doc: PDFDocument, embedded: Map<string, OwnFont>): Map<string, OwnFont> {
  if (![...embedded.values()].some((f) => 'type3' in f)) return embedded;
  const out = new Map(embedded);
  const made: PDFObject[] = [];
  let lookup: TextFonts | null = null;
  const cache = newType3Cache();
  try {
    for (const [id, own] of embedded) {
      if (!('type3' in own) || partAt(doc, own.type3, id, made, cache)) continue;
      const found = type3PartFor((lookup ??= new TextFonts(doc)), id);
      if (found) out.set(id, { type3: found.number });
    }
    return out;
  } finally {
    for (const o of made) o.destroy();
    lookup?.destroy();
  }
}

/**
 * Adds a copy of each Type 3 part in `parts` (by part id) to `doc`: a new dictionary with the original's entries, so its
 * /CharProcs, /Encoding, /Widths, /FontMatrix and /FontDescriptor are the original's own objects (nothing is duplicated
 * or changed), and its own /ToUnicode from the characters `codes` maps. The original dictionary is never modified (other
 * text and other pages draw with it). The part is read from `doc` again at the number `embedded` names and its id
 * checked, so a stored source can't point a save at some other object: anything else is `missing-font:<id>`. Each copy
 * goes into `out` as soon as it is added, as in `embedOwn`.
 */
function embedType3(doc: PDFDocument, parts: Map<string, Map<number, string>>, embedded: Map<string, OwnFont>, out: Map<string, DocFont>): void {
  const made: PDFObject[] = [];
  const cache = newType3Cache();
  try {
    for (const [id, codes] of parts) {
      const own = embedded.get(id);
      const part = own && 'type3' in own ? partAt(doc, own.type3, id, made, cache) : null;
      if (!part) throw new Error(`missing-font:${id}`);
      const dict = copyOf(doc, part.dict, (k) => k !== 'ToUnicode');
      made.push(dict);
      const ref = doc.addObject(dict);
      const { widths, firstChar, matrix } = part;
      out.set(TYPE3 + id, { ref, bytes: 1, width: (code) => (widths[code - firstChar] ?? 0) * matrix[0] * 1000 });
      const stream = doc.addStream(new TextEncoder().encode(toUnicodeCMap1(codes)), {});
      made.push(stream);
      ref.put('ToUnicode', stream);
    }
  } finally {
    for (const o of made) o.destroy();
  }
}

/** The page's own resources dictionary: a shallow copy of the inherited one, so adding to it never changes resources shared with (or inherited by) other pages. */
export function ownResources(doc: PDFDocument, page: PDFObject): PDFObject {
  // A page with no resources anywhere (a damaged file) gets an empty dictionary.
  const resources = copyOf(doc, page.getInheritable('Resources'));
  page.put('Resources', resources);
  return resources;
}

/** `resources`' own copy of its sub-dictionary `key` (/Font or /XObject), for the same reason. */
function ownDictionary(doc: PDFDocument, resources: PDFObject, key: string): PDFObject {
  const dict = copyOf(doc, resources.get(key));
  resources.put(key, dict);
  return dict;
}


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
  try {
    return readAll(streams);
  } catch {
    return null;
  }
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

/** Alternate text of a picture and of a signature in a tagged PDF. */
const ALT_IMAGE = 'Image';
const ALT_SIGNATURE = 'Signature';

/** The structure element for an object, or null for artifacts (shapes, lines, pens and marks, which carry no text). */
function tagItemOf(obj: PageObject): TagItem | null {
  if (obj.type === 'text' || obj.type === 'comment') return { id: obj.id, role: 'P' };
  if (obj.type !== 'image' && obj.type !== 'ink') return null;
  return { id: obj.id, role: 'Figure', alt: obj.type === 'ink' || obj.signature ? ALT_SIGNATURE : ALT_IMAGE };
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

/** The polygons as closed subpaths (`m l ... h`, 2 decimals) in the current coordinate system. */
const polygonPaths = (polys: [number, number][][]): string[] =>
  polys
    .filter((poly) => poly.length > 0)
    .map((poly) => poly.map(([x, y], i) => `${fixed(x, 2)} ${fixed(y, 2)} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' h');

/** Ink as `q <cm> <colour> <polygons> f Q`: the shared outlines, in item points, turned into user space by `cm`. */
function inkOps(o: InkObject, toUser: Matrix): string[] {
  return ['q', cmOp(sizedMatrix(o, toUser)), fill(o.color), ...polygonPaths(inkOutlines(o)), 'f', 'Q'];
}

/**
 * A shape as `q <cm> <width> w 0 j 4 M <colours> <path> S|B Q`: the outline in item points (as ink),
 * turned into user space by `cm`, which scales by 1 overall so the line weight is in points. Mitre joins
 * with the shared mitre limit; `B` strokes and fills when the shape has a fill.
 */
function shapeOps(o: ShapeObject, toUser: Matrix): string[] {
  return [
    'q',
    cmOp(sizedMatrix(o, toUser)),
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
  const ops = ['q', cmOp(toUser), `${num(o.thickness)} w`, '0 J', stroke(o.stroke), ...segmentsToPdf(lineSegments(o)), 'S'];
  if (o.arrow) ops.push(fill(o.stroke), ...segmentsToPdf(arrowHeadSegments(o)), 'f');
  return [...ops, 'Q'];
}

/** `/<gs> gs` lines for an object that blends: the name of the page's Multiply graphics state, or none. */
const useState = (gs: string | null): string[] => (gs ? [`/${gs} gs`] : []);

/** A pen or highlighter as `q [/<gs> gs] <cm> <colour> <polygons> f Q`: ink's drawing with the pen's radius, and Multiply for a highlighter. One fill, so a group's strokes never darken where they cross. */
function penOps(o: PenObject, toUser: Matrix, gs: string | null): string[] {
  return ['q', ...useState(o.highlighter ? gs : null), cmOp(sizedMatrix(o, toUser)), fill(o.color), ...polygonPaths(penOutlines(o)), 'f', 'Q'];
}

/** A text mark as `q [/<gs> gs] <toUser cm> <colour> <polygons in view space> f Q`: a highlight blends with Multiply, an underline or strike-out is solid. */
function markupOps(o: MarkupObject, toUser: Matrix, gs: string | null): string[] {
  return ['q', ...useState(o.kind === 'highlight' ? gs : null), cmOp(toUser), fill(o.color), ...polygonPaths(markupPolygons(o)), 'f', 'Q'];
}

/** A comment's bubble as `q <toUser cm> 1 w 0 j <text colour> RG <fill> rg <path in view space> B Q`. */
function bubbleOps(o: CommentObject, layout: Layout, toUser: Matrix): string[] {
  const box = { x: o.x, y: o.y, width: o.width, height: commentHeight(o, layout) };
  return [
    'q',
    cmOp(toUser),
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
 * Draws `objects` into `doc`'s pages as ordinary page content (see "Drawing on save" in AGENTS.md). `fonts` (by
 * `fontKey`) and `images` (bytes by hash) come from the client; a missing picture throws `missing-image:<hash>`.
 * `tag` false draws untagged even in a tagged PDF, `record` false writes no edit record. `embedded` holds the
 * document's own fonts by program id or Type 3 part id for edited lines in glyphs mode (`OwnFont`); a missing one throws `missing-font:<id>`.
 * Redact and whiteout boxes in `objects` are ignored.
 */
export function drawObjects(
  doc: PDFDocument,
  all: PageObject[],
  fonts: Map<string, Font>,
  images: Map<string, Uint8Array>,
  tag = true,
  record = true,
  embedded: Map<string, OwnFont> = new Map(),
): void {
  const objects = all.filter((o) => o.type !== 'redact');
  const byPage = new Map<number, Entry[]>();
  const used = new Map<string, { font: Font; gids: Set<number> }>();
  const own = new Map<string, { font: Font; glyphs: EmbeddedFont['glyphs'] }>();
  const type3 = new Map<string, Map<number, string>>();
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
    const entries = byPage.get(obj.page);
    if (entries) entries.push({ obj, text: planned });
    else byPage.set(obj.page, [{ obj, text: planned }]);
    if (!planned) continue;
    // The document's own fonts this object draws in, once each however many segments use them.
    const ownKeys = new Set<string>();
    for (const { segments } of planned.lines) {
      for (const { key, glyphs } of segments) {
        if (isOwnKey(key)) {
          ownKeys.add(key);
          continue;
        }
        let u = used.get(key);
        if (!u) used.set(key, (u = { font: fonts.get(key)!, gids: new Set() }));
        for (const g of glyphs) if (g.gid >= 0) u.gids.add(g.gid);
      }
    }
    const candidates = obj.type === 'text' ? (obj.source?.fonts ?? []) : [];
    for (const key of ownKeys) {
      if (key.startsWith(EMBEDDED)) {
        const id = key.slice(EMBEDDED.length);
        let o = own.get(key);
        // `plan` checked that a program's entry is a Font.
        if (!o) own.set(key, (o = { font: embedded.get(id) as Font, glyphs: {} }));
        const glyphs = candidates.find((f) => f.kind === undefined && f.id === id)?.glyphs ?? {};
        for (const [ch, entry] of Object.entries(glyphs)) if (!Object.hasOwn(o.glyphs, ch)) o.glyphs[ch] = entry;
      } else {
        const id = key.slice(TYPE3.length);
        let t = type3.get(id);
        if (!t) type3.set(id, (t = new Map()));
        // Every code of the part the candidates' maps know, so the whole copy extracts, not only what this line uses.
        for (const f of candidates) {
          if (f.kind !== 'type3') continue;
          for (const [ch, entry] of Object.entries(f.glyphs)) {
            const [code, , part] = entry as [number, number, number];
            if (f.parts?.[part] === id && !t.has(code)) t.set(code, ch);
          }
        }
      }
    }
  }
  const docFonts = embedFonts(doc, used);
  let docImages = new Map<string, PDFObject>();
  try {
    embedOwn(doc, own, docFonts);
    embedType3(doc, type3, embedded, docFonts);
    docImages = embedImages(doc, hashes, images);
    const tagged = tag && isTagged(doc);
    // One Multiply graphics state for the whole save, only when something blends.
    const blend = objects.some(blends) ? multiplyState(doc) : null;
    try {
      for (const [index, entries] of byPage) drawPage(doc, index, entries, docFonts, docImages, tagged, blend, record);
    } finally {
      blend?.destroy();
    }
  } finally {
    for (const ref of docImages.values()) ref.destroy();
    for (const f of docFonts.values()) f.ref.destroy();
  }
}

/**
 * Appends drawing to a page: its /Contents becomes `[q-stream, ...the original streams, Q-stream]`, where
 * the first stream is `1 + excess` `q`s and the last restores the graphics state to the page's initial
 * state (see `stackBalance`) and then holds `ops` (one operator line each, ending with an empty line).
 * Returns the bytes of the two added streams, which the record fingerprints.
 */
export function appendContent(doc: PDFDocument, pageObj: PDFObject, ops: string[]): { before: Uint8Array; after: Uint8Array } {
  const streams = contentStreams(pageObj);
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
  { obj, layout, lines }: Planned,
  toUser: Matrix,
  docFonts: Map<string, DocFont>,
  pageFonts: PDFObject,
  names: Map<string, string>,
): string[] {
  const ops: string[] = [];
  const origin = textOrigin(obj);
  const fontName = (key: string): string => {
    let name = names.get(key);
    if (!name) {
      // The document's own fonts (programs and Type 3 copies) are LeafletE<n>, the bundled ones Leaflet<n>.
      const prefix = isOwnKey(key) ? 'LeafletE' : 'Leaflet';
      let n = 0;
      while (!pageFonts.get(`${prefix}${n}`).isNull()) n++;
      name = `${prefix}${n}`;
      pageFonts.put(name, docFonts.get(key)!.ref);
      names.set(key, name);
    }
    return name;
  };
  ops.push('BT', fill(obj.color));
  let shown = '';
  for (const line of lines) {
    // Text space at the baseline: x along the line, y up, in view space, then to user space.
    const baseline = origin.y + line.index * layout.lineHeight + layout.ascent;
    for (const { key, x, glyphs } of line.segments) {
      const name = fontName(key);
      if (name !== shown) ops.push(`/${name} ${num(obj.style.size)} Tf`);
      shown = name;
      const tm = concat([1, 0, 0, -1, origin.x + line.x + x, baseline], toUser);
      ops.push(`${tm.map(num).join(' ')} Tm`, showLine(glyphs, obj.style.size, docFonts.get(key)!));
    }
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
