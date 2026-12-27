// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { PDFDocument, type PDFObject } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { postScriptName, stackBalance } from '../../src/engine/draw';
import { fontsFor } from '../../src/engine/objects';
import type { Response } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject, RenderedPage, TextObject } from '../../src/engine/types';
import { FONT_MENU, fontFileUrl } from '../../src/text/fonts';
import { layoutText, type TextStyle } from '../../src/text/layout';
import { decompressed, fixture, pageText } from './helpers';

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
  return value<Uint8Array>(handle({ id: 91, op: 'save', objects }));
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
