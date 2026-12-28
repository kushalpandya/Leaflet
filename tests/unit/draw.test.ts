// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ColorSpace, PDFDocument, Pixmap, type PDFObject } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { savePdf } from '../../src/engine/document';
import { postScriptName, stackBalance } from '../../src/engine/draw';
import { itemMatrix } from '../../src/engine/geometry';
import { fontsFor } from '../../src/engine/objects';
import { sha256Hex } from '../../src/engine/sha256';
import type { Response, SaveResult } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject, Quad, RenderedPage, TextObject } from '../../src/engine/types';
import { FONT_MENU, fontFileUrl } from '../../src/text/fonts';
import { layoutText, type TextStyle } from '../../src/text/layout';
import {
  decompressed,
  fixture,
  imageObject,
  inkObject,
  JPEG,
  JPEG_HASH,
  commentObject,
  lineObject,
  markupObject,
  pageText,
  penObject,
  PNG,
  PNG_HASH,
  redPage,
  sendImages,
  shapeObject,
} from './helpers';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE: TextStyle = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false };

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

function box(o: Partial<TextObject> & { page: number; x: number; y: number; text: string }): TextObject {
  return { id: 'b1', type: 'text', width: null, style: STYLE, color: '#2A1E17', ...o };
}

/** Hands the dispatcher every font file the objects need, as the client would. */
function loadFonts(handle: Dispatcher, objects: PageObject[]): void {
  const files: Record<string, Uint8Array> = {};
  for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
  value(handle({ id: 90, op: 'fonts', files }));
}

function opened(name: string, password?: string): Dispatcher {
  const handle = createDispatcher();
  const outcome = value<OpenOutcome>(handle({ id: 1, op: 'open', bytes: fixture(name) }));
  if (password) expect(value<DocInfo | null>(handle({ id: 2, op: 'unlock', password }))).not.toBeNull();
  else expect(outcome.status).toBe('ok');
  return handle;
}

function save(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  loadFonts(handle, objects);
  if (objects.some((o) => o.type === 'image')) sendImages(handle);
  return value<SaveResult>(handle({ id: 91, op: 'save', objects })).bytes;
}

function saveWith(name: string, objects: PageObject[]): Uint8Array {
  return save(opened(name), objects);
}

type Char = { c: string; x: number; y: number };

/** Every character on a page with its origin, in view space (top-left of the page as shown, y down). */
function chars(bytes: Uint8Array, index: number): Char[] {
  const doc = new PDFDocument(bytes);
  const page = doc.loadPage(index);
  const stext = page.toStructuredText('preserve-whitespace');
  const out: Char[] = [];
  try {
    stext.walk({ onChar: (c, origin) => out.push({ c, x: origin[0], y: origin[1] }) });
  } finally {
    stext.destroy();
    page.destroy();
    doc.destroy();
  }
  return out;
}

function extractText(bytes: Uint8Array, index: number): string {
  const doc = new PDFDocument(bytes);
  try {
    return pageText(doc, index);
  } finally {
    doc.destroy();
  }
}

/** Characters drawn by Leaflet's box (fixture text uses Helvetica, these use the bundled font). */
function boxChars(bytes: Uint8Array, index: number, text: string): Char[] {
  const all = chars(bytes, index);
  const joined = all.map((c) => c.c).join('');
  const at = joined.indexOf(text);
  expect(at).toBeGreaterThanOrEqual(0);
  return all.slice(at, at + [...text].length);
}

function ascentOf(size: number): number {
  return layoutText('H', { ...STYLE, size }, null).ascent;
}

const close = (n: number) => expect.closeTo(n, 0.5);

test('saved text is real text at the placed spot', () => {
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello Leaflet' })]);
  expect(extractText(bytes, 0)).toContain('Hello Leaflet');
  const [h] = boxChars(bytes, 0, 'Hello Leaflet');
  expect(h).toMatchObject({ c: 'H', x: close(72), y: close(72 + ascentOf(12)) });
});

test('glyph positions follow the layout along a long line', () => {
  const text = 'Wavy lilies fill the quiet harbour while ivy climbs tall white walls.';
  const style = { ...STYLE, size: 15 };
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 10, y: 100, text, style })]);
  const got = boxChars(bytes, 0, text);
  for (let i = 0; i < got.length; i++) {
    const prefix = layoutText(text.slice(0, i) + '|', style, null).width - layoutText('|', style, null).width;
    expect(got[i].x).toBeCloseTo(10 + prefix, 1);
  }
});

/** Glyphs with outlines in a TrueType font: loca entries with a non-zero length. */
function outlinedGlyphs(ttf: Uint8Array): number {
  const view = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const tables = new Map<string, number>();
  for (let i = 0, n = view.getUint16(4); i < n; i++) {
    const at = 12 + i * 16;
    tables.set(String.fromCharCode(...ttf.subarray(at, at + 4)), view.getUint32(at + 8));
  }
  const longLoca = view.getInt16(tables.get('head')! + 50) === 1;
  const count = view.getUint16(tables.get('maxp')! + 4);
  const loca = tables.get('loca')!;
  const offset = (i: number) => (longLoca ? view.getUint32(loca + i * 4) : view.getUint16(loca + i * 2) * 2);
  let outlined = 0;
  for (let i = 0; i < count; i++) if (offset(i + 1) > offset(i)) outlined++;
  return outlined;
}

/** The embedded fonts on a page whose descendant font has a FontFile2. */
function embeddedTrueType(doc: PDFDocument, index: number): PDFObject[] {
  const found: PDFObject[] = [];
  const fonts = doc.findPage(index).getInheritable('Resources').get('Font');
  fonts.forEach((font) => {
    const file = font.get('DescendantFonts', 0, 'FontDescriptor', 'FontFile2');
    if (font.get('Subtype').asName() === 'Type0' && file.isStream()) found.push(file);
  });
  return found;
}

test('fonts are embedded and subset', () => {
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello Leaflet' })]);
  const doc = new PDFDocument(bytes);
  try {
    const files = embeddedTrueType(doc, 0);
    expect(files).toHaveLength(1);
    const ttf = files[0].readStream().asUint8Array().slice();
    expect(outlinedGlyphs(ttf)).toBeLessThan(50);
  } finally {
    doc.destroy();
  }
});

test('pages report their rotation and box in user space', () => {
  const info = (name: string) => value<OpenOutcome & { status: 'ok' }>(createDispatcher()({ id: 1, op: 'open', bytes: fixture(name) })).info;
  expect(info('plain.pdf').pages[0]).toEqual({ width: 595, height: 842, rotate: 0, box: [0, 0, 595, 842] });
  expect(info('rotated.pdf').pages[0]).toEqual({ width: 842, height: 595, rotate: 90, box: [0, 0, 595, 842] });
  expect(info('offset.pdf').pages[0]).toEqual({ width: 300, height: 250, rotate: 0, box: [100, 50, 400, 300] });
  expect(info('offset-rotated.pdf').pages[0]).toEqual({ width: 250, height: 300, rotate: 270, box: [100, 50, 400, 300] });
});

test('text lands where placed on rotated and offset pages', () => {
  for (const name of ['rotated.pdf', 'rotated-180.pdf', 'offset.pdf', 'offset-rotated.pdf', 'offset-rotated-90.pdf']) {
    const bytes = saveWith(name, [box({ page: 0, x: 40, y: 30, text: 'Hello' })]);
    const got = boxChars(bytes, 0, 'Hello');
    expect(got[0], name).toMatchObject({ x: close(40), y: close(30 + ascentOf(12)) });
    // Upright as shown: the line runs left to right along one baseline.
    expect(got[4].x, name).toBeGreaterThan(got[0].x + 10);
    expect(got[4].y, name).toBeCloseTo(got[0].y, 1);
  }
});

test('the placed point maps to the right user space point', () => {
  // offset-rotated: page box [100 50 400 300] turned 270, so view (0, 0) is user (400, 300).
  const bytes = saveWith('offset-rotated.pdf', [box({ page: 0, x: 40, y: 30, text: 'Hi' })]);
  const content = decompressed(bytes);
  const tm = /(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) Tm/.exec(content.slice(content.indexOf('/Leaflet')));
  expect(tm).not.toBeNull();
  const [a, b, c, d, e, f] = tm!.slice(1).map(Number);
  // MuPDF's page transform for /Rotate 270 maps user (x, y) to view (300 - y, 400 - x).
  // Text space x runs along view x, which is user -y; text space y (up) is view -y, which is user +x.
  expect([a, b, c, d]).toEqual([0, -1, 1, 0]);
  expect(e).toBeCloseTo(400 - (30 + ascentOf(12)), 3);
  expect(f).toBeCloseTo(300 - 40, 3);
});

test('repeated saves draw each box once', () => {
  const handle = opened('plain.pdf');
  const objects = [box({ page: 0, x: 72, y: 72, text: 'Only once' })];
  save(handle, objects);
  const second = save(handle, objects);
  expect(extractText(second, 0).split('Only once')).toHaveLength(2);
  expect(decompressed(second).split('/Leaflet <</Id (b1)>> BDC')).toHaveLength(2);
});

test('a save without the box drops it', () => {
  const handle = opened('plain.pdf');
  save(handle, [box({ page: 0, x: 72, y: 72, text: 'Undone' })]);
  expect(extractText(save(handle, []), 0)).not.toContain('Undone');
});

test('drawing is tagged for Leaflet', () => {
  const bytes = saveWith('plain.pdf', [
    box({ page: 0, x: 72, y: 72, text: 'One' }),
    box({ id: 'odd (id) \\', page: 1, x: 72, y: 72, text: 'Two' }),
  ]);
  const content = decompressed(bytes);
  expect(content).toContain('/Leaflet <</Id (b1)>> BDC');
  expect(content).toContain('/Leaflet <</Id (odd \\(id\\) \\\\)>> BDC');
  expect(content.split('EMC').length).toBeGreaterThanOrEqual(3);
});

test('wrapped lines and alignment match layoutText', () => {
  const style: TextStyle = { ...STYLE, size: 14, align: 'right' };
  const text = 'The quick brown fox jumps over the lazy dog again';
  const layout = layoutText(text, style, 120);
  expect(layout.lines.length).toBeGreaterThanOrEqual(3);
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 200, y: 300, width: 120, text, style })]);
  const got = chars(bytes, 0);
  layout.lines.forEach((line, i) => {
    const first = got.find((c) => c.c === line.text[0] && Math.abs(c.y - (300 + i * layout.lineHeight + layout.ascent)) < 0.5);
    expect(first, line.text).toBeDefined();
    expect(first!.x).toBeCloseTo(200 + line.x, 0);
    expect(Math.abs(first!.x - (200 + line.x))).toBeLessThan(0.5);
  });
});

test('colour is drawn as an RGB fill', () => {
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 72, y: 72, text: 'Red', color: '#FF0000' })]);
  expect(decompressed(bytes)).toMatch(/1 0 0 rg/);
});

test('unsupported characters still save, as the missing glyph', () => {
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 72, y: 72, text: 'A日B' })]);
  const text = extractText(bytes, 0);
  expect(text).toContain('A');
  expect(text).toContain('B');
  const content = decompressed(bytes);
  const tj = /\[([^\]]*)\] TJ/.exec(content.slice(content.indexOf('/Leaflet <<')))![1];
  const gids = [...tj.matchAll(/<([0-9a-f]+)>/g)].flatMap((m) => m[1].match(/.{4}/g)!);
  expect(gids).toHaveLength(3);
  expect(gids[0]).not.toBe('0000');
  expect(gids[1]).toBe('0000');
  expect(gids[2]).not.toBe('0000');
});

test('saving from an unlocked document draws into a decrypted copy', () => {
  const handle = opened('user-password.pdf', 'open1');
  const bytes = save(handle, [box({ page: 0, x: 72, y: 72, text: 'Unlocked text' })]);
  const doc = new PDFDocument(bytes);
  try {
    expect(doc.needsPassword()).toBe(false);
    expect(pageText(doc, 0)).toContain('Unlocked text');
  } finally {
    doc.destroy();
  }
});

test('a save needing a font that was never loaded fails clearly', () => {
  const handle = opened('plain.pdf');
  const r = handle({ id: 5, op: 'save', objects: [box({ page: 0, x: 72, y: 72, text: 'x' })] });
  expect(r.response.ok).toBe(false);
});

test('the open document is unchanged by saving', () => {
  const handle = opened('plain.pdf');
  const before = value<RenderedPage>(handle({ id: 3, op: 'render', index: 0, scale: 0.5 }));
  save(handle, [box({ page: 0, x: 72, y: 72, text: 'Not on screen' })]);
  const after = value<RenderedPage>(handle({ id: 4, op: 'render', index: 0, scale: 0.5 }));
  expect(Buffer.from(after.data).equals(Buffer.from(before.data))).toBe(true);
});

/** Decoded FontFile2 bytes of a font dictionary (simple or Type0). */
function fontFile(font: PDFObject): Uint8Array {
  const simple = font.get('FontDescriptor', 'FontFile2');
  const file = simple.isStream() ? simple : font.get('DescendantFonts', 0, 'FontDescriptor', 'FontFile2');
  return file.readStream().asUint8Array().slice();
}

test("the document's own fonts, including form fonts, are not subset", () => {
  const read = (bytes: Uint8Array) => {
    const doc = new PDFDocument(bytes);
    try {
      return {
        page: fontFile(doc.findPage(0).get('Resources', 'Font', 'F1')),
        form: fontFile(doc.getTrailer().get('Root', 'AcroForm', 'DR', 'Font', 'Helv')),
      };
    } finally {
      doc.destroy();
    }
  };
  const before = read(fixture('embedded-fonts.pdf'));
  const after = read(saveWith('embedded-fonts.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello' })]));
  expect(after.page.length).toBe(before.page.length);
  expect(after.form.length).toBe(before.form.length);
  expect(Buffer.from(after.form).equals(Buffer.from(before.form))).toBe(true);
});

test("Leaflet's font is subset under its PostScript name", () => {
  const bytes = saveWith('plain.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello' })]);
  const file = new Uint8Array(readFileSync(PUBLIC + fontFileUrl(STYLE.font, STYLE)));
  const name = postScriptName(file);
  expect(name).toMatch(/^[A-Za-z0-9-]+$/);
  const doc = new PDFDocument(bytes);
  try {
    const font = doc.findPage(0).get('Resources', 'Font', 'Leaflet0');
    expect(font.get('BaseFont').asName()).toBe(`${font.get('BaseFont').asName().slice(0, 7)}${name}`);
    expect(font.get('BaseFont').asName()).toMatch(/^[A-Z]{6}\+/);
    expect(font.get('DescendantFonts', 0, 'BaseFont').asName()).toMatch(new RegExp(`^[A-Z]{6}\\+${name}$`));
  } finally {
    doc.destroy();
  }
});

test('graphics state left by the page content does not reach the added text', () => {
  for (const name of ['leaky.pdf', 'open-q.pdf', 'extra-Q.pdf']) {
    const doc = new PDFDocument(saveWith(name, [box({ page: 0, x: 72, y: 72, text: 'Placed', color: '#0000FF' })]));
    const got: { c: string; x: number; y: number; size: number; color: number[] }[] = [];
    const page = doc.loadPage(0);
    const stext = page.toStructuredText('preserve-whitespace');
    stext.walk({ onChar: (c, origin, _f, size, _q, color) => got.push({ c, x: origin[0], y: origin[1], size, color }) });
    stext.destroy();
    page.destroy();
    doc.destroy();
    const joined = got.map((g) => g.c).join('');
    const p = got[joined.indexOf('Placed')];
    expect(p, name).toMatchObject({ x: close(72), y: close(72 + ascentOf(12)), size: close(12) });
    expect(p.color, name).toEqual([0, 0, 1]);
  }
});

test('the drawing restores the page state before it starts', () => {
  const content = (name: string) => {
    const doc = new PDFDocument(saveWith(name, [box({ page: 0, x: 72, y: 72, text: 'x' })]));
    try {
      const parts = doc.findPage(0).get('Contents');
      const read = (i: number) => parts.get(i).readStream().asString();
      return { first: read(0), last: read(parts.length - 1) };
    } finally {
      doc.destroy();
    }
  };
  expect(content('plain.pdf')).toMatchObject({ first: 'q\n', last: expect.stringMatching(/^\nQ\nq\n/) });
  // Two q left open: two extra Q before ours.
  expect(content('open-q.pdf').last).toMatch(/^\nQ\nQ\nQ\nq\n/);
  // Two Q too many: two extra q first.
  expect(content('extra-Q.pdf')).toMatchObject({ first: 'q\nq\nq\n', last: expect.stringMatching(/^\nQ\nq\n/) });
});

test('stackBalance counts q and Q outside strings, comments and inline images', () => {
  const b = (s: string) => stackBalance(new TextEncoder().encode(s));
  expect(b('q 1 0 0 1 0 0 cm Q')).toEqual({ excess: 0, open: 0 });
  expect(b('q q Q')).toEqual({ excess: 0, open: 1 });
  expect(b('Q q')).toEqual({ excess: 1, open: 1 });
  expect(b('BT (q (nested Q) \\) q) Tj <71> Tj ET % q q\nq')).toEqual({ excess: 0, open: 1 });
  expect(b('/q /Q <</Q 1>> BDC EMC')).toEqual({ excess: 0, open: 0 });
  expect(b('BI /W 2 /H 1 ID \x00Q q\x01 EI Q')).toEqual({ excess: 1, open: 0 });
  expect(b('qQ')).toEqual({ excess: 0, open: 0 });
  expect(b('/Span <</ActualText (x> q)>> BDC EMC')).toEqual({ excess: 0, open: 0 });
  expect(b('/Span <</MCID 0>> BDC q EMC')).toEqual({ excess: 0, open: 1 });
});

test('resources inherited from the page tree are copied, not changed', () => {
  const bytes = saveWith('inherited-resources.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello' })]);
  const doc = new PDFDocument(bytes);
  try {
    expect(doc.findPage(1).get('Resources').isNull()).toBe(true);
    const shared: string[] = [];
    doc.getTrailer().get('Root', 'Pages', 'Resources', 'Font').forEach((_v, k) => shared.push(String(k)));
    expect(shared).toEqual(['F1']);
    expect(pageText(doc, 0)).toContain('Inherited page 1');
    expect(pageText(doc, 1)).toContain('Inherited page 2');
  } finally {
    doc.destroy();
  }
  expect(boxChars(bytes, 0, 'Hello')[0]).toMatchObject({ x: close(72) });
});

test('a font name already on the page is not reused', () => {
  const bytes = saveWith('leaflet-name.pdf', [box({ page: 0, x: 72, y: 72, text: 'Hello' })]);
  const doc = new PDFDocument(bytes);
  try {
    const fonts = doc.findPage(0).get('Resources', 'Font');
    expect(fonts.get('Leaflet0', 'BaseFont').asName()).toBe('Helvetica');
    expect(fonts.get('Leaflet1', 'Subtype').asName()).toBe('Type0');
    expect(pageText(doc, 0)).toContain('Existing name');
    expect(pageText(doc, 0)).toContain('Hello');
  } finally {
    doc.destroy();
  }
});

test('unlock succeeds even if the decrypted copy cannot be written; saving then fails clearly', () => {
  const handle = createDispatcher({
    decrypt: () => {
      throw new Error('out of memory');
    },
  });
  value(handle({ id: 1, op: 'open', bytes: fixture('user-password.pdf') }));
  expect(value<DocInfo | null>(handle({ id: 2, op: 'unlock', password: 'open1' }))).not.toBeNull();
  expect(value<RenderedPage>(handle({ id: 3, op: 'render', index: 0, scale: 0.5 })).width).toBeGreaterThan(0);
  const saved = handle({ id: 4, op: 'save', objects: [] });
  expect(saved.response).toMatchObject({ ok: false, error: expect.stringContaining('out of memory') });
});

test('a page with an unmatched Q looks the same after a save, apart from the box', () => {
  const handle = opened('reset-Q.pdf');
  const before = value<RenderedPage>(handle({ id: 3, op: 'render', index: 0, scale: 1 }));
  const bytes = save(handle, [box({ page: 0, x: 72, y: 600, text: 'Box' })]);
  const reopened = createDispatcher();
  value(reopened({ id: 1, op: 'open', bytes }));
  const after = value<RenderedPage>(reopened({ id: 2, op: 'render', index: 0, scale: 1 }));
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  const inBox = (x: number, y: number) => x >= 60 && x < 160 && y >= 590 && y < 630;
  let differ = 0;
  let boxDiffers = 0;
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const i = (y * before.width + x) * 4;
      const same = before.data[i] === after.data[i] && before.data[i + 1] === after.data[i + 1] && before.data[i + 2] === after.data[i + 2];
      if (!same && inBox(x, y)) boxDiffers++;
      else if (!same) differ++;
    }
  }
  expect(differ).toBe(0);
  expect(boxDiffers).toBeGreaterThan(0);
  // The original text is still drawn unscaled, where MuPDF showed it.
  expect(extractText(bytes, 0)).toContain('Reset');
});

/** The `cm` matrix and `re` rectangles drawn in the Leaflet stream (after the first object's ET), as numbers. */
function underlines(bytes: Uint8Array): { cm: number[]; rects: number[][]; fills: string[] } {
  const content = decompressed(bytes);
  const after = content.slice(content.indexOf('/Leaflet <<'));
  const cm = /(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) cm/.exec(after);
  const rects = [...after.matchAll(/(\S+) (\S+) (\S+) (\S+) re/g)].map((m) => m.slice(1).map(Number));
  const fills = [...after.matchAll(/([\d.]+ [\d.]+ [\d.]+) rg/g)].map((m) => m[1]);
  return { cm: cm ? cm.slice(1).map(Number) : [], rects, fills };
}

test('underlined text draws one filled rectangle per drawn line in the text colour', () => {
  const style: TextStyle = { ...STYLE, underline: true };
  const obj = box({ page: 0, x: 60, y: 100, text: 'First  \n\nThird', style, color: '#1F4E8C' });
  const bytes = saveWith('plain.pdf', [obj]);
  const layout = layoutText(obj.text, style, null);
  const { cm, rects, fills } = underlines(bytes);
  // View space to user space on plain.pdf (A4, no rotation): y flips.
  expect(cm).toEqual([1, 0, 0, -1, 0, 842]);
  expect(rects).toHaveLength(2);
  const drawn = [0, 2];
  rects.forEach(([x, y, w, h], i) => {
    const line = layout.lines[drawn[i]];
    const baseline = obj.y + drawn[i] * layout.lineHeight + layout.ascent;
    expect(x).toBeCloseTo(obj.x + line.x, 2);
    expect(y).toBeCloseTo(baseline + layout.underline!.offset, 2);
    expect(w).toBeCloseTo(line.inkWidth, 2);
    expect(h).toBeCloseTo(layout.underline!.thickness, 2);
  });
  // The trailing spaces of the first line are not underlined.
  expect(rects[0][2]).toBeLessThan(layout.lines[0].width - 1);
  expect(fills.at(-1)).toBe('0.1216 0.3059 0.549');
  // Inside the object's marked content, after its text.
  const content = decompressed(bytes);
  const at = content.indexOf('/Leaflet <<');
  const et = content.indexOf('ET', at);
  const re = content.indexOf(' re', at);
  const emc = content.indexOf('EMC', at);
  expect(et).toBeLessThan(re);
  expect(re).toBeLessThan(emc);
});

test('underlines land under the text on rotated pages', () => {
  const style: TextStyle = { ...STYLE, underline: true };
  const obj = box({ page: 0, x: 40, y: 30, text: 'Hello', style });
  const bytes = saveWith('offset-rotated.pdf', [obj]);
  const { cm, rects } = underlines(bytes);
  const [[x, y, w, h]] = rects;
  // Map the rectangle's corners to view space through the inverse of cm, which maps view to user.
  const [a, b, c, d, e, f] = cm;
  const user = (vx: number, vy: number) => [a * vx + c * vy + e, b * vx + d * vy + f];
  const first = boxChars(bytes, 0, 'Hello')[0];
  const layout = layoutText(obj.text, style, null);
  expect(x).toBeCloseTo(first.x, 1);
  expect(y).toBeCloseTo(first.y + layout.underline!.offset, 1);
  expect(w).toBeCloseTo(layout.lines[0].inkWidth, 2);
  expect(h).toBeCloseTo(layout.underline!.thickness, 2);
  // The rectangle is upright as shown: its width runs along user -y for a page turned 270.
  const [ux0, uy0] = user(x, y);
  const [ux1, uy1] = user(x + w, y);
  expect(ux1).toBeCloseTo(ux0, 3);
  expect(Math.abs(uy1 - uy0)).toBeCloseTo(w, 3);
});

test('objects stored without underline save as not underlined', () => {
  const { underline: _, ...old } = STYLE;
  const obj = { ...box({ page: 0, x: 72, y: 72, text: 'Old box' }), style: old } as unknown as TextObject;
  const bytes = saveWith('plain.pdf', [obj]);
  expect(extractText(bytes, 0)).toContain('Old box');
  expect(underlines(bytes).rects).toEqual([]);
});

// ---- images and ink ----

const render = (handle: Dispatcher, scale: number) => value<RenderedPage>(handle({ id: 93, op: 'render', index: 0, scale }));

/** The saved file opened in a dispatcher. */
function reopened(bytes: Uint8Array): Dispatcher {
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes }));
  return handle;
}

/** The box (in points) of the pixels that differ between two renders of one page at `scale`, or null when none do. */
function changedBox(a: RenderedPage, b: RenderedPage, scale: number, threshold = 8) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      const d = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (d < threshold) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return x0 === Infinity ? null : { x0: x0 / scale, y0: y0 / scale, x1: x1 / scale, y1: y1 / scale };
}

/** The unmodified first page of a fixture at scale 4, rendered once per file (never mutated by the tests). */
const baselines = new Map<string, RenderedPage>();
function baseline(name: string): RenderedPage {
  let page = baselines.get(name);
  if (!page) {
    page = render(opened(name), 4);
    baselines.set(name, page);
  }
  return page;
}

/** Where the objects show on `name`'s first page: the changed pixels of a render at scale 4. */
function drawnBox(name: string, objects: PageObject[]) {
  const before = baseline(name);
  const after = render(reopened(save(opened(name), objects)), 4);
  return changedBox(before, after, 4);
}

function imageXObject(bytes: Uint8Array, index = 0, name = 'LeafletImg1'): { doc: PDFDocument; image: PDFObject } {
  const doc = new PDFDocument(bytes);
  return { doc, image: doc.findPage(index).getInheritable('Resources').get('XObject').get(name) };
}

test('an image is drawn at its place', () => {
  const objects = [imageObject({ x: 50, y: 60, width: 100, height: 50 })];
  const box = drawnBox('plain.pdf', objects)!;
  expect(Math.abs(box.x0 - 50)).toBeLessThan(0.5);
  expect(Math.abs(box.y0 - 60)).toBeLessThan(0.5);
  expect(Math.abs(box.x1 - 150)).toBeLessThan(0.5);
  expect(Math.abs(box.y1 - 110)).toBeLessThan(0.5);
  const text = decompressed(saveWith('plain.pdf', objects));
  expect(text).toMatch(/\/Leaflet <<\/Id \(img1\)>> BDC[\s\S]*?\/LeafletImg1 Do/);
});

test('an image is upright, not mirrored', () => {
  // Opaque blue in the top-left quarter only, over a red page.
  const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, 40, 20], true);
  const px = pixmap.getPixels();
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 40; x++) {
      const i = (y * 40 + x) * 4;
      const on = x < 20 && y < 10;
      px[i] = px[i + 1] = 0;
      px[i + 2] = on ? 255 : 0;
      px[i + 3] = on ? 255 : 0;
    }
  }
  const quarter = pixmap.asPNG();
  pixmap.destroy();
  const hash = sha256Hex(quarter);
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes: redPage() }));
  sendImages(handle, { [hash]: quarter });
  const bytes = value<SaveResult>(handle({ id: 2, op: 'save', objects: [imageObject({ image: hash, x: 0, y: 0, width: 200, height: 100 })] })).bytes;
  const r = render(reopened(bytes), 1);
  const at = (x: number, y: number) => Array.from(r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 3));
  expect(at(50, 25)).toEqual([0, 0, 255]);
  expect(at(150, 25)).toEqual([255, 0, 0]);
  expect(at(50, 75)).toEqual([255, 0, 0]);
  expect(at(150, 75)).toEqual([255, 0, 0]);
});

test('a rotated image keeps its centre', () => {
  const rotated = [imageObject({ x: 50, y: 60, width: 100, height: 50, rotation: 90 })];
  const box = drawnBox('plain.pdf', rotated)!;
  expect(Math.abs((box.x0 + box.x1) / 2 - 100)).toBeLessThan(0.5);
  expect(Math.abs((box.y0 + box.y1) / 2 - 85)).toBeLessThan(0.5);
  expect(Math.abs(box.x1 - box.x0 - 50)).toBeLessThan(0.5);
  expect(Math.abs(box.y1 - box.y0 - 100)).toBeLessThan(0.5);
});

test('an image on a rotated page is where it shows', () => {
  // rotated.pdf is A4 with /Rotate 90: 842 by 595 as shown.
  const box = drawnBox('rotated.pdf', [imageObject({ x: 300, y: 200, width: 100, height: 50 })])!;
  expect(Math.abs(box.x0 - 300)).toBeLessThan(0.5);
  expect(Math.abs(box.y0 - 200)).toBeLessThan(0.5);
  expect(Math.abs(box.x1 - 400)).toBeLessThan(0.5);
  expect(Math.abs(box.y1 - 250)).toBeLessThan(0.5);
  const turned = drawnBox('rotated.pdf', [imageObject({ x: 300, y: 200, width: 100, height: 50, rotation: 90 })])!;
  expect(Math.abs((turned.x0 + turned.x1) / 2 - 350)).toBeLessThan(0.5);
  expect(Math.abs((turned.y0 + turned.y1) / 2 - 225)).toBeLessThan(0.5);
  expect(Math.abs(turned.x1 - turned.x0 - 50)).toBeLessThan(0.5);
});

test('JPEG is embedded as is', () => {
  const { doc, image } = imageXObject(saveWith('plain.pdf', [imageObject({ image: JPEG_HASH })]));
  try {
    expect(image.get('Subtype').asName()).toBe('Image');
    expect(image.get('Filter').asName()).toBe('DCTDecode');
    const raw = image.readRawStream();
    try {
      expect(Buffer.from(raw.asUint8Array()).equals(Buffer.from(JPEG))).toBe(true);
    } finally {
      raw.destroy();
    }
  } finally {
    doc.destroy();
  }
});

test('PNG keeps its transparency', () => {
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes: redPage() }));
  sendImages(handle);
  const bytes = value<SaveResult>(handle({ id: 2, op: 'save', objects: [imageObject({ image: PNG_HASH, x: 0, y: 0, width: 200, height: 100 })] })).bytes;
  const { doc, image } = imageXObject(bytes);
  try {
    expect(image.get('SMask').isNull()).toBe(false);
  } finally {
    doc.destroy();
  }
  const r = render(reopened(bytes), 1);
  const at = (x: number, y: number) => Array.from(r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 3));
  expect(at(50, 50)).toEqual([0, 0, 255]); // the opaque half
  expect(at(150, 50)).toEqual([255, 0, 0]); // red shows through the transparent half
});

test('the same image twice is embedded once', () => {
  const bytes = saveWith('plain.pdf', [imageObject({ id: 'a' }), imageObject({ id: 'b', x: 200, y: 200 }), imageObject({ id: 'c', page: 1 })]);
  const doc = new PDFDocument(bytes);
  try {
    const refs = [0, 1].map((p) => doc.findPage(p).getInheritable('Resources').get('XObject').get('LeafletImg1'));
    expect(refs[0].asIndirect()).toBe(refs[1].asIndirect());
    let images = 0;
    for (let n = 1; n < doc.countObjects(); n++) {
      const o = doc.newIndirect(n);
      if (o.resolve().isDictionary() && !o.get('Subtype').isNull() && o.get('Subtype').isName() && o.get('Subtype').asName() === 'Image') images++;
    }
    expect(images).toBe(1);
    // Two objects on a page share its one resource name.
    expect(decompressed(bytes).match(/\/LeafletImg1 Do/g)).toHaveLength(3);
    expect(decompressed(bytes)).not.toContain('/LeafletImg2');
  } finally {
    doc.destroy();
  }
});

test('different images get different names on a page', () => {
  const bytes = saveWith('plain.pdf', [imageObject({ id: 'a', image: JPEG_HASH }), imageObject({ id: 'b', image: PNG_HASH, x: 200 })]);
  const doc = new PDFDocument(bytes);
  try {
    const names: string[] = [];
    doc.findPage(0).getInheritable('Resources').get('XObject').forEach((_, k) => names.push(String(k)));
    expect(names.filter((n) => n.startsWith('LeafletImg')).sort()).toEqual(['LeafletImg1', 'LeafletImg2']);
  } finally {
    doc.destroy();
  }
});

test('an XObject name already on the page is not reused', () => {
  const taken = (() => {
    const doc = new PDFDocument(fixture('plain.pdf'));
    try {
      const page = doc.findPage(0);
      const resources = doc.newDictionary();
      const old = page.getInheritable('Resources').resolve();
      old.forEach((v, k) => resources.put(k, v));
      const xobjects = doc.newDictionary();
      xobjects.put('LeafletImg1', doc.addStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
      resources.put('XObject', xobjects);
      page.put('Resources', resources);
      const buf = doc.saveToBuffer('compress');
      try {
        return buf.asUint8Array().slice();
      } finally {
        buf.destroy();
      }
    } finally {
      doc.destroy();
    }
  })();
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes: taken }));
  const bytes = save(handle, [imageObject()]);
  const { doc, image } = imageXObject(bytes, 0, 'LeafletImg2');
  try {
    expect(image.get('Subtype').asName()).toBe('Image');
    expect(doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1').get('Subtype').asName()).toBe('Form');
  } finally {
    doc.destroy();
  }
});

test('ink is filled outlines', () => {
  const bytes = saveWith('plain.pdf', [inkObject()]);
  const text = decompressed(bytes);
  const rg = /([\d.]+) ([\d.]+) ([\d.]+) rg/.exec(text.slice(text.indexOf('/Leaflet <<')))!;
  expect(Number(rg[1])).toBeCloseTo(0.165, 2);
  expect(Number(rg[2])).toBeCloseTo(0.118, 2);
  expect(Number(rg[3])).toBeCloseTo(0.09, 2);
  expect(text).toMatch(/\d m \d[\d. -]* l/);
  expect(text).toMatch(/ h\nf\nQ/);
  const before = baseline('plain.pdf');
  const after = render(reopened(bytes), 4);
  // The stroke runs along y = 60 + 20 = 80 from x = 60 to x = 140.
  const dark = (r: RenderedPage, x: number, y: number) => r.data[(Math.round(y * 4) * r.width + Math.round(x * 4)) * 4] < 120;
  expect(dark(after, 100, 80)).toBe(true);
  expect(dark(before, 100, 80)).toBe(false);
  expect(dark(after, 100, 85)).toBe(false);
  expect(dark(after, 100, 75)).toBe(false);
  const changed = changedBox(before, after, 4)!;
  expect(changed.x0).toBeGreaterThan(59);
  expect(changed.x1).toBeLessThan(141);
  expect(changed.y0).toBeGreaterThan(78);
  expect(changed.y1).toBeLessThan(82);
});

test('a rotated ink object is drawn rotated about its centre', () => {
  const box = drawnBox('plain.pdf', [inkObject({ rotation: 90 })])!;
  // 100 by 40 at (50, 60): centre (100, 80). Turned a quarter, the stroke is vertical.
  expect(Math.abs((box.x0 + box.x1) / 2 - 100)).toBeLessThan(1);
  expect(Math.abs((box.y0 + box.y1) / 2 - 80)).toBeLessThan(1);
  expect(box.x1 - box.x0).toBeLessThan(4);
  expect(box.y1 - box.y0).toBeGreaterThan(70);
});

test('a realistic signature keeps its content stream small', () => {
  // 10 strokes of 150 points each: a wobbling line, across a 200 by 80 pt signature.
  const strokes = Array.from({ length: 10 }, (_, s) => ({
    points: Array.from({ length: 150 }, (_, i): [number, number, number] => [
      (i / 149) * 0.9 + 0.05,
      0.1 + (s / 10) * 0.8 + 0.05 * Math.sin(i / 5),
      0.3 + 0.4 * Math.abs(Math.sin(i / 20)),
    ]),
  }));
  const bytes = saveWith('plain.pdf', [inkObject({ width: 200, height: 80, strokes })]);
  const doc = new PDFDocument(bytes);
  try {
    const contents = doc.findPage(0).get('Contents');
    const last = contents.get(contents.length - 1);
    const buf = last.readStream();
    try {
      expect(buf.getLength()).toBeLessThan(200_000);
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
});

test('the most points an ink object may have still save to a bounded stream', () => {
  // One stroke of 20,000 points: the legal maximum, wobbling over a 144 by 48 pt signature.
  const points = Array.from({ length: 20_000 }, (_, i): [number, number, number] => [
    (i / 19_999) * 0.9 + 0.05 + 0.02 * Math.sin(i / 3),
    0.5 + 0.3 * Math.sin(i / 40) + 0.05 * Math.sin(i / 5),
    0.3 + 0.4 * Math.abs(Math.sin(i / 20)),
  ]);
  const bytes = saveWith('plain.pdf', [inkObject({ width: 144, height: 48, strokes: [{ points }] })]);
  expect(bytes.length).toBeLessThan(700_000);
});

test('a save without an image\'s bytes fails', () => {
  const handle = opened('plain.pdf');
  const result = handle({ id: 91, op: 'save', objects: [imageObject()] });
  expect(result.response).toMatchObject({ ok: false });
  expect((result.response as { error: string }).error).toContain(`missing-image:${JPEG_HASH}`);
  sendImages(handle, { [PNG_HASH]: PNG.slice() });
  expect(handle({ id: 92, op: 'save', objects: [imageObject()] }).response).toMatchObject({ ok: false });
  sendImages(handle, { [JPEG_HASH]: JPEG.slice() });
  expect(handle({ id: 93, op: 'save', objects: [imageObject()] }).response).toMatchObject({ ok: true });
});

test('images and ink save with text, and the text stays text', () => {
  const objects = [box({ id: 't', page: 0, x: 72, y: 300, text: 'Hello images' }), imageObject(), inkObject({ x: 200, y: 400 })];
  const bytes = saveWith('plain.pdf', objects);
  expect(extractText(bytes, 0)).toContain('Hello images');
  expect(decompressed(bytes)).toContain('/Leaflet <</Id (ink1)>> BDC');
});

test('the open document is unchanged by saving images', () => {
  const handle = opened('plain.pdf');
  const before = render(handle, 1);
  save(handle, [imageObject(), inkObject()]);
  const after = render(handle, 1);
  expect(Buffer.from(after.data.buffer).equals(Buffer.from(before.data.buffer))).toBe(true);
});

test('closing the document forgets the image bytes', () => {
  const handle = opened('plain.pdf');
  sendImages(handle);
  expect(handle({ id: 91, op: 'save', objects: [imageObject()] }).response).toMatchObject({ ok: true });
  value(handle({ id: 92, op: 'close' }));
  value(handle({ id: 93, op: 'open', bytes: fixture('plain.pdf') }));
  const result = handle({ id: 94, op: 'save', objects: [imageObject()] });
  expect(result.response).toMatchObject({ ok: false });
  expect((result.response as { error: string }).error).toContain('missing-image:');
});

test('opening another document forgets the image bytes too', () => {
  const handle = opened('plain.pdf');
  sendImages(handle);
  value(handle({ id: 93, op: 'open', bytes: fixture('plain.pdf') }));
  expect(handle({ id: 94, op: 'save', objects: [imageObject()] }).response).toMatchObject({ ok: false });
});

// ---- shapes and lines ----

/** The content of the first object's marked content, from its `/Leaflet` marker to its closing `EMC`. */
function markedContent(bytes: Uint8Array, id: string): string {
  const text = decompressed(bytes);
  const at = text.indexOf(`/Leaflet <</Id (${id})>> BDC`);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf('EMC', at));
}

test('a rectangle is a stroked path in its own points', () => {
  const content = markedContent(saveWith('plain.pdf', [shapeObject({ id: 'r1' })]), 'r1');
  expect(content).toContain('/Leaflet <</Id (r1)>> BDC');
  // The matrix maps item points to user space: y flips on an upright page, the box starts at (50, 60).
  expect(content).toMatch(/\nq\n1 0 0 -1 50 782 cm\n2 w\n0 j\n4 M\n0\.702 0\.149 0\.1176 RG\n/);
  expect(content).toMatch(/RG\n0 0 m\n100 0 l\n100 50 l\n0 50 l\nh\nS\nQ\n$/);
  expect(content).not.toContain(' rg');
});

test('a filled rectangle is stroked and filled in one operator', () => {
  const content = markedContent(saveWith('plain.pdf', [shapeObject({ id: 'r1', fill: '#1F4E8C' })]), 'r1');
  expect(content).toMatch(/RG\n0\.1216 0\.3059 0\.549 rg\n0 0 m\n100 0 l\n100 50 l\n0 50 l\nh\nB\nQ\n$/);
});

test('an ellipse is four curves and a triangle three points', () => {
  const ellipse = markedContent(saveWith('plain.pdf', [shapeObject({ id: 'e', kind: 'ellipse' })]), 'e');
  expect(ellipse).toMatch(/\n100 25 m\n(?:[\d. -]+ c\n){4}h\nS\n/);
  const triangle = markedContent(saveWith('plain.pdf', [shapeObject({ id: 't', kind: 'triangle' })]), 't');
  expect(triangle).toMatch(/\n50 0 m\n100 50 l\n0 50 l\nh\nS\n/);
});

test('a line is a butt capped stroke and an arrow adds a filled head', () => {
  const line = markedContent(saveWith('plain.pdf', [lineObject({ id: 'l1' })]), 'l1');
  expect(line).toMatch(/\nq\n1 0 0 -1 0 842 cm\n2 w\n0 J\n0\.1216 0\.3059 0\.549 RG\n40 200 m\n160 200 l\nS\nQ\n$/);
  expect(line).not.toContain(' f\n');
  const arrow = markedContent(saveWith('plain.pdf', [lineObject({ id: 'a1', arrow: true })]), 'a1');
  // The shaft stops where the head starts (the head is 6 pt long), and the head is filled in the stroke colour.
  expect(arrow).toMatch(/40 200 m\n154 200 l\nS\n/);
  expect(arrow).toMatch(/0\.1216 0\.3059 0\.549 rg\n160 200 m\n154 197 l\n154 203 l\nh\nf\nQ\n$/);
});

/** A render of `name`'s first page at scale 4 for `objects`. */
const rendered = (name: string, objects: PageObject[]) => render(reopened(save(opened(name), objects)), 4);

/** Whether the render is dark at the view point (x, y), in points. */
const darkAt = (r: RenderedPage, x: number, y: number) => r.data[(Math.round(y * 4) * r.width + Math.round(x * 4)) * 4] < 120;

test('a rotated rectangle saves where the overlay shows it, on turned pages too', () => {
  const rect = shapeObject({ x: 100, y: 200, width: 100, height: 50, rotation: 30, thickness: 2, stroke: '#2A1E17' });
  const m = itemMatrix(rect);
  const at = (u: number, v: number): [number, number] => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
  // The unit vectors of the item's sides in view space.
  const ex: [number, number] = [m[0] / rect.width, m[1] / rect.width];
  const ey: [number, number] = [m[2] / rect.height, m[3] / rect.height];
  const edges: [[number, number], [number, number]][] = [
    [at(0.5, 0), [-ey[0], -ey[1]]],
    [at(1, 0.5), ex],
    [at(0.5, 1), ey],
    [at(0, 0.5), [-ex[0], -ex[1]]],
  ];
  for (const name of ['plain.pdf', 'rotated.pdf', 'offset-rotated.pdf']) {
    const r = rendered(name, [rect]);
    for (const [[x, y], [nx, ny]] of edges) {
      // The line is 2 pt wide: dark on its centre, and light 1.5 pt to either side, so it is within 0.5 pt.
      expect(darkAt(r, x, y), `${name} centre of the edge at ${x},${y}`).toBe(true);
      expect(darkAt(r, x + nx * 1.5, y + ny * 1.5), `${name} outside ${x},${y}`).toBe(false);
      expect(darkAt(r, x - nx * 1.5, y - ny * 1.5), `${name} inside ${x},${y}`).toBe(false);
    }
    // The corners too, and the empty middle.
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) expect(darkAt(r, ...at(u, v)), `${name} corner ${u},${v}`).toBe(true);
    expect(darkAt(r, ...at(0.5, 0.5)), `${name} middle`).toBe(false);
  }
});

test('a line and an arrow on a turned page land where placed', () => {
  const objects = [lineObject({ id: 'l', x1: 100, y1: 300, x2: 200, y2: 300 }), lineObject({ id: 'a', arrow: true, x1: 100, y1: 400, x2: 200, y2: 400, thickness: 3 })];
  const r = rendered('rotated.pdf', objects);
  expect(darkAt(r, 100.5, 300) && darkAt(r, 150, 300) && darkAt(r, 199.5, 300)).toBe(true);
  expect(darkAt(r, 150, 302.5) || darkAt(r, 150, 297.5)).toBe(false);
  expect(darkAt(r, 80, 300) || darkAt(r, 220, 300)).toBe(false);
  // The arrow's head is 9 pt long and 9 pt wide at its base (x = 191), ending in a point at (200, 400):
  // 3.5 pt either side of the line at x = 193.
  expect(darkAt(r, 199, 400)).toBe(true);
  expect(darkAt(r, 193, 403)).toBe(true);
  expect(darkAt(r, 193, 397)).toBe(true);
  expect(darkAt(r, 193, 405)).toBe(false);
  expect(darkAt(r, 193, 395)).toBe(false);
  expect(darkAt(r, 201.5, 400)).toBe(false);
});

test('shapes and lines save with text, and the text stays text', () => {
  const objects = [box({ id: 't', page: 0, x: 72, y: 300, text: 'Hello shapes' }), shapeObject(), lineObject({ arrow: true })];
  const bytes = saveWith('plain.pdf', objects);
  expect(extractText(bytes, 0)).toContain('Hello shapes');
  const text = decompressed(bytes);
  for (const id of ['t', 'shp1', 'ln1']) expect(text).toContain(`/Leaflet <</Id (${id})>> BDC`);
});

/** The content of the object `id`'s marked content, to the `EMC` that closes it (the last one of two, in a tagged PDF with `depth` 2). */
function objectContent(bytes: Uint8Array, id: string): string {
  const text = decompressed(bytes);
  const at = text.indexOf(`/Leaflet <</Id (${id})>> BDC`);
  expect(at, id).toBeGreaterThanOrEqual(0);
  const next = text.indexOf('/Leaflet <<', at + 1);
  return text.slice(at, next < 0 ? undefined : next);
}

function extGState(bytes: Uint8Array, index = 0): { doc: PDFDocument; dict: PDFObject } {
  const doc = new PDFDocument(bytes);
  return { doc, dict: doc.findPage(index).getInheritable('Resources').get('ExtGState') };
}

test('a pen is filled outlines inside its marked content, with no graphics state', () => {
  const bytes = saveWith('plain.pdf', [penObject({ id: 'p1' })]);
  const content = objectContent(bytes, 'p1');
  expect(content).toMatch(/^\/Leaflet <<\/Id \(p1\)>> BDC\nq\n[\d. -]+ cm\n0\.1647 0\.1176 0\.0902 rg\n/);
  expect(content).toMatch(/\d m \d[\d. -]* l/);
  expect(content).toMatch(/ h\nf\nQ\nEMC/);
  expect(content).not.toContain(' gs');
  const { doc, dict } = extGState(bytes);
  try {
    expect(dict.isNull()).toBe(true);
  } finally {
    doc.destroy();
  }
});

test('a highlighter names the multiply graphics state before its fill, once per document', () => {
  const bytes = saveWith('plain.pdf', [penObject({ id: 'h1', highlighter: true, thickness: 12, color: '#FFE45C' }), penObject({ id: 'p1' })]);
  const content = objectContent(bytes, 'h1');
  expect(content).toMatch(/^\/Leaflet <<\/Id \(h1\)>> BDC\nq\n\/LeafletGS1 gs\n[\d. -]+ cm\n1 0\.8941 0\.3608 rg\n/);
  expect(objectContent(bytes, 'p1')).not.toContain(' gs');
  const { doc, dict } = extGState(bytes);
  try {
    const gs = dict.get('LeafletGS1').resolve();
    expect(gs.get('Type').asName()).toBe('ExtGState');
    expect(gs.get('BM').asName()).toBe('Multiply');
    expect(dict.get('LeafletGS2').isNull()).toBe(true);
  } finally {
    doc.destroy();
  }
});

test('the graphics state is shared by every page that blends, and a name already on the page is not reused', () => {
  const taken = (() => {
    const doc = new PDFDocument(fixture('plain.pdf'));
    try {
      const resources = doc.findPage(0).getInheritable('Resources');
      resources.put('ExtGState', doc.addObject({ LeafletGS1: doc.addObject({ Type: 'ExtGState', CA: 0.5 }) }));
      return savePdf(doc);
    } finally {
      doc.destroy();
    }
  })();
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes: taken }));
  const bytes = save(handle, [
    penObject({ id: 'h1', highlighter: true, thickness: 12 }),
    penObject({ id: 'h2', page: 1, highlighter: true, thickness: 12 }),
  ]);
  const first = extGState(bytes, 0);
  const second = extGState(bytes, 1);
  try {
    // Both pages inherit the one resources dictionary that already names LeafletGS1, so each gets LeafletGS2, the same object.
    expect(first.dict.get('LeafletGS1').resolve().get('CA').asNumber()).toBe(0.5);
    expect(first.dict.get('LeafletGS2').resolve().get('BM').asName()).toBe('Multiply');
    expect(second.dict.get('LeafletGS1').resolve().get('CA').asNumber()).toBe(0.5);
    expect(objectContent(bytes, 'h1')).toContain('/LeafletGS2 gs');
    expect(objectContent(bytes, 'h2')).toContain('/LeafletGS2 gs');
    expect(first.dict.get('LeafletGS2').asIndirect()).toBe(second.dict.get('LeafletGS2').asIndirect());
  } finally {
    first.doc.destroy();
    second.doc.destroy();
  }
});

test('a highlight saves its quads as closed subpaths in the multiply state, an underline as bands without it', () => {
  const quads: Quad[] = [[72, 96, 150, 96, 72, 111, 150, 111], [72, 111, 120, 111, 72, 126, 120, 126]];
  const bytes = saveWith('plain.pdf', [markupObject({ id: 'hl', quads }), markupObject({ id: 'ul', kind: 'underline', color: '#B3261E', quads: [quads[0]] })]);
  const hl = objectContent(bytes, 'hl');
  expect(hl).toMatch(/^\/Leaflet <<\/Id \(hl\)>> BDC\nq\n\/LeafletGS1 gs\n1 0 0 -1 0 842 cm\n1 0\.8941 0\.3608 rg\n/);
  expect(hl.match(/ l h(?=\n)/g)).toHaveLength(2);
  expect(hl).toContain('\n72 96 m 150 96 l 150 111 l 72 111 l h\n72 111 m 120 111 l 120 126 l 72 126 l h\nf\n');
  const ul = objectContent(bytes, 'ul');
  expect(ul).not.toContain(' gs');
  expect(ul).toMatch(/0\.702 0\.149 0\.1176 rg\n/);
  // One band: y from 111 - 0.15 * 15 - 0.375 to + 0.375 (thickness 0.05 * 15).
  expect(ul).toMatch(/\n[\d. -]+ m [\d. -]+ l [\d. -]+ l [\d. -]+ l h\nf\nQ\nEMC/);
  expect(ul.match(/ h\n/g)).toHaveLength(1);
  // The band: x from 72 to 150, y 111 - 0.15 * 15 = 108.75, 0.75 thick.
  expect(ul).toContain('72 108.38 m 150 108.38 l 150 109.13 l 72 109.13 l h');
});

test('a comment is its bubble, filled and outlined, then its text inset by the padding', () => {
  const o = commentObject({ id: 'c1', x: 200, y: 300, tailX: 150, tailY: 380 });
  const bytes = saveWith('plain.pdf', [o]);
  const content = objectContent(bytes, 'c1');
  expect(content).toMatch(/^\/Leaflet <<\/Id \(c1\)>> BDC\nq\n1 0 0 -1 0 842 cm\n1 w\n0 j\n0\.1647 0\.1176 0\.0902 RG\n1 0\.9569 0\.7608 rg\n204 300 m\n/);
  expect(content).toMatch(/\nh\nB\nQ\nBT\n/);
  // The tail's tip is on the path, in view space.
  expect(content).toContain('150 380 l\n');
  // The first line's baseline: bubble top + padding + ascent, x: bubble left + padding.
  const tm = /(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) Tm/.exec(content)!;
  const [a, b, c, d, e, f] = tm.slice(1).map(Number);
  expect([a, b, c, d]).toEqual([1, 0, 0, 1]);
  expect(e).toBeCloseTo(206, 3);
  expect(f).toBeCloseTo(842 - (306 + ascentOf(12)), 3);
  expect(extractText(bytes, 0)).toContain('Check this');
  const [h] = boxChars(bytes, 0, 'Check this');
  expect(h).toMatchObject({ c: 'C', x: close(206), y: close(306 + ascentOf(12)) });
});

test('a comment on a turned page is where it shows', () => {
  const bytes = saveWith('offset-rotated.pdf', [commentObject({ x: 40, y: 30, width: 120, tailX: 60, tailY: 150, text: 'Hello' })]);
  const got = boxChars(bytes, 0, 'Hello');
  expect(got[0]).toMatchObject({ x: close(46), y: close(36 + ascentOf(12)) });
  expect(got[4].x).toBeGreaterThan(got[0].x + 10);
});

test('an empty comment draws nothing, and a long comment wraps inside its bubble', () => {
  expect(decompressed(saveWith('plain.pdf', [commentObject({ text: '' })]))).not.toContain('/Leaflet <<');
  const bytes = saveWith('plain.pdf', [commentObject({ text: 'word '.repeat(20) })]);
  const all = chars(bytes, 0).filter((ch) => ch.y > 290);
  expect(all.length).toBeGreaterThan(50);
  for (const ch of all) expect(ch.x).toBeLessThanOrEqual(200 + 160 - 6);
  expect(new Set(all.map((ch) => Math.round(ch.y))).size).toBeGreaterThan(3);
});

/** A render of the saved `name` first page at scale 1. */
const renderedAt1 = (name: string, objects: PageObject[]) => value<RenderedPage>(reopened(save(opened(name), objects))({ id: 93, op: 'render', index: 0, scale: 1 }));
const rgbAt = (r: RenderedPage, x: number, y: number) => {
  const i = (Math.round(y) * r.width + Math.round(x)) * 4;
  return [r.data[i], r.data[i + 1], r.data[i + 2]];
};
const near = (got: number[], want: number[], tolerance: number) => {
  for (let i = 0; i < 3; i++) expect(Math.abs(got[i] - want[i]), `channel ${i} of ${got} vs ${want}`).toBeLessThanOrEqual(tolerance);
};

test('overlapping strokes of one highlighter group are one even colour', () => {
  const group = penObject({
    id: 'h',
    highlighter: true,
    thickness: 24,
    color: '#FFE45C',
    x: 300,
    y: 560,
    width: 120,
    height: 120,
    strokes: [
      { points: [[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]] },
      { points: [[0.5, 0.1, 0.5], [0.5, 0.9, 0.5]] },
    ],
  });
  const r = renderedAt1('markup.pdf', [group]);
  // Where the strokes cross, and well along each stroke away from it.
  const crossing = rgbAt(r, 360, 620);
  near(crossing, [0xff, 0xe4, 0x5c], 3);
  near(rgbAt(r, 320, 620), crossing, 3);
  near(rgbAt(r, 400, 620), crossing, 3);
  near(rgbAt(r, 360, 580), crossing, 3);
  near(rgbAt(r, 360, 660), crossing, 3);
});

test('a highlighter or highlight never hides the text or the black under it', () => {
  const black = penObject({ id: 'h', highlighter: true, thickness: 24, color: '#FFE45C', x: 300, y: 442, width: 100, height: 100, strokes: [{ points: [[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]] }] });
  const r = renderedAt1('markup.pdf', [black]);
  const inside = rgbAt(r, 350, 492);
  for (const channel of inside) expect(channel).toBeLessThanOrEqual(30);
  // Over white paper the same stroke is the colour.
  const white = penObject({ id: 'h', highlighter: true, thickness: 24, color: '#FFE45C', x: 300, y: 600, width: 100, height: 100, strokes: [{ points: [[0.1, 0.5, 0.5], [0.9, 0.5, 0.5]] }] });
  near(rgbAt(renderedAt1('markup.pdf', [white]), 350, 650), [0xff, 0xe4, 0x5c], 3);
  // A highlight over text leaves the glyphs dark, and the paper beside them the colour.
  const line = pageLineQuad('markup.pdf', 0, 0);
  const marked = renderedAt1('markup.pdf', [markupObject({ quads: [line] })]);
  const plain = value<RenderedPage>(opened('markup.pdf')({ id: 93, op: 'render', index: 0, scale: 1 }));
  let darkPlain = 0;
  let darkMarked = 0;
  const [x0, y0, x1, y1] = [Math.floor(line[0]), Math.floor(line[1]), Math.ceil(line[6]), Math.ceil(line[7])];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (rgbAt(plain, x, y)[0] < 60) darkPlain++;
      if (rgbAt(marked, x, y)[0] < 60) darkMarked++;
    }
  }
  expect(darkPlain).toBeGreaterThan(50);
  // Multiply by the colour's full red leaves the red channel as it was, give or take a rounding step at the threshold.
  expect(Math.abs(darkMarked - darkPlain)).toBeLessThanOrEqual(3);
  expectCovered(marked, line);
});

test('a yellow highlight over white is exactly its colour', () => {
  const r = renderedAt1('markup.pdf', [markupObject({ color: '#FFE45C', quads: [[400, 600, 500, 600, 400, 620, 500, 620]] })]);
  near(rgbAt(r, 450, 610), [0xff, 0xe4, 0x5c], 3);
  near(rgbAt(r, 450, 630), [255, 255, 255], 0);
});

/** Every pixel at least 1.5 pt inside `quad` (a line quad, view space) is covered by the highlight (nothing blue), and some pixel is exactly its colour. */
function expectCovered(r: RenderedPage, quad: Quad): void {
  const [ulx, uly, urx, ury, llx, lly] = quad;
  const length = Math.hypot(urx - ulx, ury - uly);
  const height = Math.hypot(ulx - llx, uly - lly);
  const u = [(urx - ulx) / length, (ury - uly) / length];
  const v = [(llx - ulx) / height, (lly - uly) / height];
  let exact = 0;
  for (let a = 1.5; a < length - 1.5; a += 1) {
    for (let b = 1.5; b < height - 1.5; b += 1) {
      const [red, green, blue] = rgbAt(r, ulx + u[0] * a + v[0] * b, uly + u[1] * a + v[1] * b);
      expect(blue).toBeLessThanOrEqual(100);
      if (Math.abs(red - 255) <= 3 && Math.abs(green - 0xe4) <= 3 && Math.abs(blue - 0x5c) <= 3) exact++;
    }
  }
  expect(exact).toBeGreaterThan(20);
}

/** The first line of a page's text as one quad, from MuPDF's structured text (view space). */
function pageLineQuad(name: string, page: number, lineIndex: number): Quad {
  const doc = new PDFDocument(fixture(name));
  const p = doc.loadPage(page);
  const stext = p.toStructuredText('preserve-whitespace');
  const lines: Quad[] = [];
  try {
    let first: number[] | null = null;
    let last: number[] | null = null;
    stext.walk({
      beginLine: () => {
        first = null;
        last = null;
      },
      onChar: (_c, _origin, _font, _size, quad) => {
        first ??= [...quad];
        last = [...quad];
      },
      endLine: () => {
        if (first && last) lines.push([first[0], first[1], last[2], last[3], first[4], first[5], last[6], last[7]]);
      },
    });
  } finally {
    stext.destroy();
    p.destroy();
    doc.destroy();
  }
  return lines[lineIndex];
}

test('a line quad from MuPDF matches the first line of markup.pdf', () => {
  // 12 pt Helvetica at baseline user y 720: the quad is within the line's own height of it.
  const q = pageLineQuad('markup.pdf', 0, 0);
  expect(q[0]).toBeCloseTo(72, 0);
  expect(q[5]).toBeGreaterThan(842 - 720 - 3);
  expect(q[5]).toBeLessThan(842 - 720 + 6);
});

test('a highlight made from MuPDF\'s quad covers text on a turned page', () => {
  const quad = pageLineQuad('rotated.pdf', 0, 0);
  const r = renderedAt1('rotated.pdf', [markupObject({ quads: [quad] })]);
  const [ulx, uly, urx, ury, , , lrx, lry] = quad;
  expectCovered(r, quad);
  // The middle is covered: under multiply, nothing there is blue.
  const mid = [(ulx + lrx) / 2, (uly + lry) / 2];
  expect(rgbAt(r, mid[0], mid[1])[2]).toBeLessThanOrEqual(100);
  // Six points beyond the quad's left edge, level with its middle, is paper.
  const length = Math.hypot(urx - ulx, ury - uly);
  near(rgbAt(r, mid[0] - ((urx - ulx) / length) * (length / 2 + 6), mid[1] - ((ury - uly) / length) * (length / 2 + 6)), [255, 255, 255], 0);
});

test('pens, markup and comments save with text, and the text stays text', () => {
  const objects = [box({ id: 't', page: 0, x: 72, y: 500, text: 'Hello marks' }), penObject(), markupObject(), commentObject()];
  const bytes = saveWith('plain.pdf', objects);
  expect(extractText(bytes, 0)).toContain('Hello marks');
  const text = decompressed(bytes);
  for (const id of ['t', 'pen1', 'mk1', 'cm1']) expect(text).toContain(`/Leaflet <</Id (${id})>> BDC`);
});
