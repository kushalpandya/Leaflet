// SPDX-License-Identifier: AGPL-3.0-only
// Draws page objects (added text) into a document's pages as ordinary page content. Runs in the
// worker on a fresh copy for every save.
import { PDFDocument, type Font, type Matrix, type PDFObject } from 'mupdf';
import { fontKey } from '../text/fonts';
import { advance, drawableText, hasGlyphs, type Layout } from '../text/layout';
import { layoutOf } from './objects';
import { pageGeometry, writeRecord } from './record';
import { sha256Hex } from './sha256';
import { isTagged, tagPage } from './structure';
import type { PageObject, TextObject } from './types';

/** `one` then `two`, as MuPDF's Matrix.concat. */
function concat(one: Matrix, two: Matrix): Matrix {
  const [a, b, c, d, e, f] = one;
  const [A, B, C, D, E, F] = two;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c;
  if (det === 0) throw new Error('page transform is not invertible');
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  return [ia, ib, ic, id, -e * ia - f * ic, -e * ib - f * id];
}

/** A number for a content stream: at most 4 decimals, no exponent, no negative zero. */
function num(n: number): string {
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

/** `#RRGGBB` as an RGB fill operator; black if the colour can't be read. */
function fill(color: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const [r, g, b] = m ? m.slice(1).map((h) => parseInt(h, 16) / 255) : [0, 0, 0];
  return `${num(r)} ${num(g)} ${num(b)} rg`;
}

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

/** One character to draw: its glyph id and the advance layoutText gave it, in 1/1000 em. */
type Glyph = { gid: number; advance: number };
type PlannedLine = { index: number; x: number; glyphs: Glyph[] };
type Planned = { obj: TextObject; layout: Layout; key: string; lines: PlannedLine[] };

/** Lays an object out and picks its glyphs. Characters the metrics lack are glyph 0, the missing glyph. */
function plan(obj: TextObject, fonts: Map<string, Font>): Planned | null {
  const layout = layoutOf(obj);
  if (!layout) return null;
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
    hex += hex4(gid);
    drift += f.width(gid) - advance;
    if (Math.abs(drift) * size >= 5) {
      const adjust = Math.round(drift * 1000) / 1000;
      parts.push(`<${hex}>`, num(adjust));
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

/**
 * The page's own resources with a font dictionary of its own, so adding fonts never changes
 * resources shared with (or inherited by) other pages.
 */
function ownFonts(doc: PDFDocument, page: PDFObject): PDFObject {
  const inherited = page.getInheritable('Resources').resolve();
  const resources = doc.newDictionary();
  if (inherited.isDictionary()) inherited.forEach((v, k) => resources.put(k, v));
  const fonts = doc.newDictionary();
  const old = resources.get('Font').resolve();
  if (old.isDictionary()) old.forEach((v, k) => fonts.put(k, v));
  resources.put('Font', fonts);
  page.put('Resources', resources);
  return fonts;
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

/**
 * Draws `objects` into `doc`'s pages. Each page that has objects keeps its content streams
 * untouched; its /Contents becomes an array: a stream of `q`s, the original streams, then a stream
 * that first restores the graphics state to the page's initial state (balancing any `q` the original
 * leaves open, and with one extra `q` for every unmatched `Q`) and then draws, itself in `q ... Q`,
 * each object as `/Leaflet <</Id (id)>> BDC ... EMC` around its text and, when underlined, its
 * underline rectangles (in a tagged PDF also inside `/P <</MCID n>> BDC ... EMC`, one paragraph of
 * the reading structure per object, see structure.ts). `fonts` holds a MuPDF Font
 * per `fontKey` (see fontsFor); they are added once each, subset to the glyphs used. Each page also
 * gets a record of its objects and of the two added streams (see record.ts), so a later open can
 * take the drawing out again. `tag` false draws untagged even in a tagged PDF (see saveWithObjects).
 */
export function drawObjects(doc: PDFDocument, objects: PageObject[], fonts: Map<string, Font>, tag = true): void {
  const byPage = new Map<number, Planned[]>();
  const used = new Map<string, { font: Font; gids: Set<number> }>();
  const count = doc.countPages();
  for (const obj of objects) {
    const planned = plan(obj, fonts);
    if (!planned) continue;
    if (!Number.isInteger(obj.page) || obj.page < 0 || obj.page >= count) throw new Error(`No page ${obj.page + 1}`);
    byPage.set(obj.page, [...(byPage.get(obj.page) ?? []), planned]);
    let u = used.get(planned.key);
    if (!u) {
      u = { font: fonts.get(planned.key)!, gids: new Set() };
      used.set(planned.key, u);
    }
    for (const line of planned.lines) for (const g of line.glyphs) u.gids.add(g.gid);
  }
  const docFonts = embedFonts(doc, used);
  const tagged = tag && isTagged(doc);

  for (const [index, items] of byPage) {
    const page = doc.loadPage(index);
    try {
      // View space to user space: MuPDF's page transform maps user space to the page as shown.
      const toUser = invert(page.getTransform());
      const pageObj = page.getObject();
      const pageFonts = ownFonts(doc, pageObj);
      const names = new Map<string, string>();
      const ops: string[] = ['q', '0 Tc 0 Tw 100 Tz 0 TL 0 Tr 0 Ts'];
      // In a tagged PDF each box is a paragraph of the reading structure, so its marked content names the element.
      const mcids = tagged
        ? tagPage(doc, doc.findPage(index), items.map(({ obj }) => obj.id))
        : null;

      for (const [n, { obj, layout, key, lines }] of items.entries()) {
        const f = docFonts.get(key)!;
        let name = names.get(key);
        if (!name) {
          let n = 0;
          while (!pageFonts.get(`Leaflet${n}`).isNull()) n++;
          name = `Leaflet${n}`;
          pageFonts.put(name, f.ref);
          names.set(key, name);
        }
        ops.push(`/Leaflet <</Id ${pdfString(obj.id)}>> BDC`);
        if (mcids) ops.push(`/P <</MCID ${mcids[n]}>> BDC`);
        ops.push('BT', fill(obj.color), `/${name} ${num(obj.style.size)} Tf`);
        for (const line of lines) {
          // Text space at the baseline: x along the line, y up, in view space, then to user space.
          const baseline = obj.y + line.index * layout.lineHeight + layout.ascent;
          const tm = concat([1, 0, 0, -1, obj.x + line.x, baseline], toUser);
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
                const top = obj.y + index * layout.lineHeight + layout.ascent + u.offset;
                return `${num(obj.x + x)} ${num(top)} ${num(ink)} ${num(u.thickness)} re`;
              })
          : [];
        if (u && rects.length > 0) ops.push('q', `${toUser.map(num).join(' ')} cm`, fill(obj.color), ...rects, 'f', 'Q');
        ops.push('EMC');
        if (mcids) ops.push('EMC');
      }
      ops.push('Q', '');

      const old = pageObj.get('Contents');
      const streams: PDFObject[] = [];
      if (old.isArray()) old.forEach((s) => streams.push(s));
      else if (!old.isNull()) streams.push(old);
      const bytes = contentBytes(streams);
      const { excess, open } = bytes ? stackBalance(bytes) : { excess: 0, open: 0 };

      // The record fingerprints exactly the bytes the two streams are given.
      const encoder = new TextEncoder();
      const before = encoder.encode('q\n'.repeat(1 + excess));
      const after = encoder.encode(`\n${'Q\n'.repeat(open + 1)}${ops.join('\n')}`);
      const contents = doc.newArray();
      contents.push(doc.addStream(before, {}));
      for (const s of streams) contents.push(s);
      contents.push(doc.addStream(after, {}));
      pageObj.put('Contents', contents);

      const { rotate, box } = pageGeometry(page);
      writeRecord(doc, pageObj, {
        v: 1,
        objects: items.map(({ obj: { page: _page, ...rest } }) => rest),
        page: { rotate, box },
        before: sha256Hex(before),
        after: sha256Hex(after),
        fonts: [...names.values()],
        struct: tagged,
      });
    } finally {
      page.destroy();
    }
  }
}
