// SPDX-License-Identifier: AGPL-3.0-only
// Saving edited lines of the page's own text: the original glyphs go, the new text is drawn in the document's own
// font where it has every character (else in a bundled stand-in), and the rest of the page is left as it was.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { ColorSpace, Device, Font, Matrix, PDFDocument, type PDFObject } from 'mupdf';
import { createDispatcher } from '../../src/engine/dispatch';
import { openPdf, savePdf, saveWithObjects } from '../../src/engine/document';
import { postScriptName, toUnicodeCMap, type OwnFont } from '../../src/engine/draw';
import { editedTextObject, fontsFor, layoutOf, parseSource, sourceFromRun, textLayout } from '../../src/engine/objects';
import { findRestorable, stripPages } from '../../src/engine/record';
import { TextFonts, fontFor, pageRuns, readType3Part, type3PartFor } from '../../src/engine/runs';
import type { PageObject, PageRuns, TextObject, TextRun } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { decompressed, docOf, fixture, leaks, pageText, redactObject } from './helpers';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE: TextStyle = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false };
const hex4 = (n: number) => n.toString(16).padStart(4, '0');

function runOf(runs: PageRuns, text: string): TextRun {
  const found = runs.runs.filter((r) => r.text === text);
  expect(found, `a run of ${text}`).toHaveLength(1);
  return found[0];
}

/** The edit of the run `text` to `to`: an edited line as the editor will make it. */
function edit(runs: PageRuns, page: number, text: string, to: string): TextObject {
  return { ...editedTextObject(page, runOf(runs, text), runs.fonts), text: to };
}

/** A MuPDF Font per bundled file the objects need, as the dispatcher makes them. */
function fontMap(objects: PageObject[]): Map<string, Font> {
  const fonts = new Map<string, Font>();
  for (const f of fontsFor(objects)) {
    const bytes = new Uint8Array(readFileSync(PUBLIC + f.url));
    fonts.set(f.key, new Font(postScriptName(bytes) ?? f.key, bytes));
  }
  return fonts;
}

/** A Font per document program, and the object number of every Type 3 part, an edited line in glyphs mode is drawn in, as the dispatcher makes them. */
function embeddedFor(objects: PageObject[], fonts: TextFonts): Map<string, OwnFont> {
  const out = new Map<string, OwnFont>();
  for (const o of objects) {
    if (o.type !== 'text' || !o.source) continue;
    for (const { id, kind } of layoutOf(o)?.embedded?.fonts ?? []) {
      if (out.has(id)) continue;
      out.set(id, kind === 'program' ? fontFor(fonts, id)! : { type3: type3PartFor(fonts, id, o.page)!.number });
    }
  }
  return out;
}

function withDoc<T>(bytes: Uint8Array, fn: (doc: PDFDocument) => T): T {
  const doc = new PDFDocument(bytes);
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

/** The page rendered at scale 1: RGB samples row by row. */
function render(bytes: Uint8Array, index: number): { width: number; height: number; samples: Uint8Array; at: (x: number, y: number) => number[] } {
  return withDoc(bytes, (doc) => {
    const page = doc.loadPage(index);
    const pixmap = page.toPixmap([1, 0, 0, 1, 0, 0], ColorSpace.DeviceRGB, false);
    try {
      const samples = pixmap.getPixels().slice();
      const width = pixmap.getWidth();
      return { width, height: pixmap.getHeight(), samples: new Uint8Array(samples.buffer), at: (x, y) => Array.from(samples.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)) };
    } finally {
      pixmap.destroy();
      page.destroy();
    }
  });
}

type Char = { c: string; x: number; y: number };

/** Every character of a page with its origin (view space), in reading order. */
function chars(bytes: Uint8Array, index: number): Char[] {
  return withDoc(bytes, (doc) => {
    const page = doc.loadPage(index);
    const stext = page.toStructuredText('preserve-whitespace');
    const out: Char[] = [];
    try {
      stext.walk({ onChar: (c, origin) => out.push({ c, x: origin[0], y: origin[1] }) });
      return out;
    } finally {
      stext.destroy();
      page.destroy();
    }
  });
}

type Walked = { ch: string; x: number; baseline: number; font: number };

/** Every glyph the page's contents show, in content order: its character, origin (view space) and a number naming its font (MuPDF's pointer). */
function walk(bytes: Uint8Array, index: number): Walked[] {
  return withDoc(bytes, (doc) => {
    const page = doc.loadPage(index);
    const out: Walked[] = [];
    const device = new Device({
      fillText(text, ctm, colorspace) {
        try {
          text.walk({
            showGlyph(font, trm, _gid, unicode) {
              const m = Matrix.concat(trm, ctm);
              out.push({ ch: String.fromCodePoint(unicode), x: m[4], baseline: m[5], font: font.pointer });
            },
          });
        } finally {
          text.destroy();
          colorspace.destroy();
        }
      },
    });
    try {
      page.runPageContents(device, Matrix.identity);
      return out;
    } finally {
      device.close();
      device.destroy();
      page.destroy();
    }
  });
}

/**
 * The glyphs page `index` shows on the row at `baseline` (and right of `from`): asserts they spell `obj.text` and each
 * sits where `obj`'s layout puts it, within `tolerance` points.
 */
function expectPlaced(bytes: Uint8Array, index: number, obj: TextObject, baseline: number, tolerance = 0.01, from = -Infinity): Walked[] {
  const row = walk(bytes, index).filter((g) => Math.abs(g.baseline - baseline) < 0.5 && g.x > from);
  expect(row.map((g) => g.ch).join('')).toBe(obj.text);
  const laid = textLayout(obj).embedded!.glyphs;
  expect(row).toHaveLength(laid.length);
  laid.forEach((g, i) => expect(Math.abs(row[i].x - (obj.x + g.x)), `glyph ${i} (${g.ch})`).toBeLessThan(tolerance));
  return row;
}

/** The page's font resource names. */
function fontNames(bytes: Uint8Array, index: number): string[] {
  return withDoc(bytes, (doc) => {
    const names: string[] = [];
    const fonts = doc.findPage(index).get('Resources', 'Font');
    if (fonts.isDictionary()) fonts.forEach((_v, k) => names.push(String(k)));
    return names;
  });
}

/** The object number of the page a structure element is tied to. */
const numberOfPage = (elem: PDFObject): number => elem.get('Pg').asIndirect();

const textOf = (bytes: Uint8Array, index = 0) => withDoc(bytes, (doc) => pageText(doc, index));

describe('edited text on edit.pdf', () => {
  const doc = docOf('edit.pdf');
  const textFonts = new TextFonts(doc);
  const p1 = pageRuns(doc, 0, textFonts);
  const p2 = pageRuns(doc, 1, textFonts);
  afterAll(() => {
    textFonts.destroy();
    doc.destroy();
  });

  /** Saves edit.pdf with `objects`, as the dispatcher would. */
  const save = (objects: PageObject[]) => saveWithObjects(fixture('edit.pdf'), objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, textFonts));
  const original = fixture('edit.pdf');
  /** The edit of 1,250.00 to 1,275.00, and edit.pdf saved with it alone (once, shared by the tests that only read it). */
  const amount = edit(p1, 0, '1,250.00', '1,275.00');
  let amountBytes: Uint8Array | undefined;
  const savedAmount = (): Uint8Array => (amountBytes ??= save([amount]));

  it('makes a source the model accepts from every run of the fixture, on every page', () => {
    for (const runs of [p1, p2]) {
      expect(runs.runs.length).toBeGreaterThan(0);
      for (const run of runs.runs) {
        const source = sourceFromRun(run, runs.fonts);
        expect(parseSource(source), `a source for ${run.text}`).not.toBeNull();
      }
    }
  });

  it('replaces 1,250.00 with 1,275.00 in the document`s own font: the old text is nowhere, the new text extracts', () => {
    expect(textLayout(amount).embedded).toBeDefined();
    const bytes = savedAmount();
    const text = textOf(bytes);
    expect(text).toContain('1,275.00');
    expect(text).not.toContain('1,250.00');
    expect(text).not.toContain('250.00');
    const content = decompressed(bytes);
    expect(leaks(bytes, '1,250.00', content)).toBe(false);
    // Nor as glyph ids: the run's own string of glyphs (the program's ids) is gone from every stream.
    const glyphs = p1.fonts[runOf(p1, '1,250.00').fonts[0]].glyphs;
    const ids = [...'1,250.00'].map((c) => hex4(glyphs[c][0])).join('');
    expect(content.toLowerCase()).not.toContain(ids);
    // The new text is drawn in the reused program (LeafletE0), not a bundled stand-in (Leaflet0), with a /ToUnicode.
    expect(fontNames(bytes, 0)).toContain('LeafletE0');
    expect(fontNames(bytes, 0)).not.toContain('Leaflet0');
    withDoc(bytes, (d) => {
      const font = d.findPage(0).get('Resources', 'Font', 'LeafletE0').resolve();
      expect(font.get('ToUnicode').isStream()).toBe(true);
      const cmap = new TextDecoder().decode(font.get('ToUnicode').readStream().asUint8Array());
      expect(cmap).toContain('beginbfchar');
      expect(cmap).toContain('<0000> <FFFF>');
      const program = font.get('DescendantFonts').get(0).get('FontDescriptor').get('FontFile2');
      expect(program.isStream()).toBe(true);
    });
  });

  it('draws every glyph where the layout puts it, right edge included', () => {
    const obj = amount;
    const layout = textLayout(obj);
    const row = chars(savedAmount(), 0).filter((c) => Math.abs(c.y - 160) < 0.5 && c.c.trim() !== '');
    expect(row.map((c) => c.c).join('')).toBe('1,275.00');
    layout.embedded!.glyphs.forEach((g, i) => expect(row[i].x, `glyph ${i}`).toBeCloseTo(obj.x + g.x, 1));
    // The amount was right aligned at 500: digits are all one width, so the new one ends where the old one did.
    expect(obj.x + layout.width).toBeCloseTo(500, 1);
  });

  it('leaves the rule, the grey rectangle, the neighbours and every other line as they were', () => {
    const bytes = savedAmount();
    const before = render(original, 0);
    const after = render(bytes, 0);
    // The blue rule under Total due (72 to 200 at view y 246) and the grey rectangle behind 980.50.
    // (a 1 pt stroke centred on a pixel edge is shared between two rows)
    const rule = [245, 246].map((y) => after.at(100, y)).sort((a, b) => a[0] - b[0])[0];
    expect(rule[2]).toBeGreaterThan(200);
    expect(rule[0]).toBeLessThan(180);
    expect(rule[2] - rule[0]).toBeGreaterThan(60);
    for (const c of after.at(435, 170)) expect(Math.abs(c - 0xd8)).toBeLessThanOrEqual(2);
    // Everything outside the edited line's rows renders pixel for pixel as it did.
    let same = before.width === after.width && before.height === after.height;
    for (let y = 0; y < before.height && same; y++) {
      if (y >= 146 && y <= 164) continue;
      const row = before.width * 3;
      const a = before.samples.subarray(y * row, (y + 1) * row);
      const b = after.samples.subarray(y * row, (y + 1) * row);
      if (Buffer.compare(a, b) !== 0) same = false;
    }
    expect(same).toBe(true);
    const text = textOf(bytes);
    for (const line of ['Invoice 2026', '980.50', '12.75', 'Total due', 'Centred heading', '3.5', '14.25', 'Plain Helvetica text', 'Times copy one', 'Zebra 7', 'Invoices 2026']) {
      expect(text, line).toContain(line);
    }
  });

  it('borrows only the missing letter from a bundled stand-in, still removing the old line', () => {
    const obj = edit(p1, 0, 'Invoice 2026', 'Invoice Q');
    const layout = textLayout(obj);
    expect(layout.embedded).toBeDefined();
    expect(layout.embedded!.glyphs.filter((g) => g.font === -1).map((g) => g.ch)).toEqual(['Q']);
    const bytes = save([obj]);
    const text = textOf(bytes);
    expect(text).toContain('Invoice Q');
    expect(text).not.toContain('Invoice 2026');
    expect(text).toContain('Invoices 2026');
    expect(leaks(bytes, 'Invoice 2026')).toBe(false);
    // The other letters stay in the document's font (LeafletE0), the Q is in the bundled Arimo, embedded as a subset (Leaflet0).
    expect(fontNames(bytes, 0)).toContain('LeafletE0');
    expect(fontNames(bytes, 0)).toContain('Leaflet0');
    withDoc(bytes, (d) => {
      const font = d.findPage(0).get('Resources', 'Font', 'Leaflet0').resolve();
      expect(font.get('BaseFont').asName()).toMatch(/^[A-Z]{6}\+Arimo-Regular$/);
    });
    const row = expectPlaced(bytes, 0, obj, 100);
    const q = row.find((g) => g.ch === 'Q')!;
    expect(row.filter((g) => g.font === q.font).map((g) => g.ch)).toEqual(['Q']);
  });

  it('reuses the other copy of the font for a letter only it has, the rest staying in the first', () => {
    const obj = edit(p1, 0, 'Invoice 2026', 'Invoice Z6');
    const layout = textLayout(obj);
    const invoice = runOf(p1, 'Invoice 2026');
    expect(layout.embedded?.fonts.map((f) => f.id)).toContain(invoice.fonts[1]);
    const bytes = save([obj]);
    expect(textOf(bytes)).toContain('Invoice Z6');
    expect(textOf(bytes)).not.toContain('Invoice 2026');
    expect(fontNames(bytes, 0)).toContain('LeafletE0');
    expect(fontNames(bytes, 0)).toContain('LeafletE1');
    expect(fontNames(bytes, 0)).not.toContain('Leaflet0');
    const row = expectPlaced(bytes, 0, obj, 100);
    const z = row.find((g) => g.ch === 'Z')!;
    // Only Z is in the second copy; every other glyph, the 6 and the space included, is in the first.
    expect(row.filter((g) => g.font === z.font).map((g) => g.ch)).toEqual(['Z']);
  });

  it('draws a space from another copy than its letters, and still extracts and positions as typed', () => {
    const base = edit(p1, 0, 'Invoice 2026', 'Invoice 2026');
    // The first copy loses its space glyph, so the space comes from the second copy while the letters stay in the first.
    const fonts = base.source!.fonts.map((f, i) => {
      if (i !== 0) return f;
      const glyphs = { ...f.glyphs };
      delete glyphs[' '];
      return { ...f, glyphs };
    });
    const obj: TextObject = { ...base, source: { ...base.source!, fonts } };
    const layout = textLayout(obj);
    expect(layout.embedded!.glyphs.find((g) => g.ch === ' ')!.font).toBe(1);
    expect(layout.embedded!.glyphs.find((g) => g.ch === 'I')!.font).toBe(0);
    const bytes = save([obj]);
    expect(textOf(bytes)).toContain('Invoice 2026');
    expectPlaced(bytes, 0, obj, 100);
    expect(fontNames(bytes, 0)).toEqual(expect.arrayContaining(['LeafletE0', 'LeafletE1']));
  });

  it('edits a turned page upright where the line was', () => {
    const obj = edit(p2, 1, 'Rotated page line', 'Rotated line');
    expect(textLayout(obj).embedded).toBeDefined();
    const bytes = save([obj]);
    const text = textOf(bytes, 1);
    expect(text).toContain('Rotated line');
    expect(text).not.toContain('Rotated page line');
    const row = chars(bytes, 1).filter((c) => c.c.trim() !== '');
    expect(row.map((c) => c.c).join('')).toBe('Rotatedline');
    expect(row[0].x).toBeCloseTo(72, 1);
    expect(row[0].y).toBeCloseTo(100, 1);
    // Page 1 is untouched.
    expect(textOf(bytes, 0)).toContain('1,250.00');
  });

  it('draws two edits, one of them a non-embedded Helvetica line in a stand-in', () => {
    const objects = [edit(p1, 0, '12.75', '12.80'), edit(p1, 0, 'Plain Helvetica text', 'Changed Helvetica text')];
    const bytes = save(objects);
    const text = textOf(bytes);
    expect(text).toContain('12.80');
    expect(text).toContain('Changed Helvetica text');
    expect(text).not.toContain('12.75');
    expect(text).not.toContain('Plain Helvetica text');
    expect(text).toContain('1,250.00');
  });

  it('removes a line edited to nothing', () => {
    const bytes = save([edit(p1, 0, '12.75', '')]);
    const text = textOf(bytes);
    expect(text).not.toContain('12.75');
    expect(leaks(bytes, '12.75')).toBe(false);
    expect(text).toContain('980.50');
    expect(text).toContain('1,250.00');
    // A line of white space draws nothing either.
    expect(textOf(save([edit(p1, 0, '12.75', '   ')]))).not.toContain('12.75');
  });

  it('puts an edit under a redaction box with the cut items: neither the old nor the new text is left', () => {
    const obj = edit(p1, 0, '1,250.00', '1,275.00');
    const box = redactObject({ id: 'rd', page: 0, x: 440, y: 148, width: 70, height: 16 });
    const bytes = save([obj, box]);
    const text = textOf(bytes);
    expect(text).not.toContain('1,2');
    expect(text).not.toContain('250');
    expect(text).not.toContain('275');
    expect(text).toContain('980.50');
    expect(text).toContain('Invoice 2026');
    expect(leaks(bytes, '1,250.00')).toBe(false);
    // The black fill is drawn over where it was.
    expect(render(bytes, 0).at(470, 156)).toEqual([0, 0, 0]);
  });

  it('keeps an edit that a box does not touch', () => {
    const box = redactObject({ id: 'rd', page: 0, x: 72, y: 80, width: 80, height: 24 });
    const bytes = save([box, edit(p1, 0, '1,250.00', '1,275.00')]);
    expect(textOf(bytes)).toContain('1,275.00');
    expect(textOf(bytes)).not.toContain('Invoice 2026');
  });

  it('never records an edited line, and boxes on the same page still restore, leaving the edit as page text', () => {
    const note: TextObject = { id: 'note', type: 'text', page: 0, x: 72, y: 620, width: null, text: 'Added note', style: STYLE, color: '#2A1E17' };
    const objects = [edit(p1, 0, '1,250.00', '1,275.00'), note];
    const bytes = save(objects);
    const reopened = openPdf(bytes).doc!;
    try {
      const restorable = findRestorable(reopened);
      expect(restorable).toHaveLength(1);
      expect(restorable[0].page).toBe(0);
      expect(restorable[0].objects.map((o) => o.id)).toEqual(['note']);
      expect(pageText(reopened, 0)).toContain('Added note');
      stripPages(reopened, [0]);
      const text = pageText(reopened, 0);
      expect(text).not.toContain('Added note');
      expect(text).toContain('1,275.00');
      expect(text).not.toContain('1,250.00');
    } finally {
      reopened.destroy();
    }
  });

  it("takes another application's /PieceInfo and /Metadata off the edited page, and boxes on it still restore", () => {
    // An Illustrator style private copy of the page's text, and a metadata stream that names it.
    const withPrivate = (() => {
      const d = new PDFDocument(original);
      try {
        const page = d.findPage(0);
        const piece = d.newDictionary();
        const illustrator = d.newDictionary();
        illustrator.put('LastModified', d.newString('D:20260101000000Z'));
        illustrator.put('Private', d.addStream('native copy: 1,250.00', {}));
        piece.put('Illustrator', illustrator);
        page.put('PieceInfo', piece);
        page.put('Metadata', d.addStream('<x:xmpmeta>1,250.00</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' }));
        return savePdf(d);
      } finally {
        d.destroy();
      }
    })();
    expect(leaks(withPrivate, '1,250.00')).toBe(true);
    const opened = openPdf(withPrivate).doc!;
    const fonts = new TextFonts(opened);
    try {
      const runs = pageRuns(opened, 0, fonts);
      const note: TextObject = { id: 'note', type: 'text', page: 0, x: 72, y: 620, width: null, text: 'Added note', style: STYLE, color: '#2A1E17' };
      const objects = [edit(runs, 0, '1,250.00', '1,275.00'), note];
      const out = saveWithObjects(withPrivate, objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts));
      expect(leaks(out, '1,250.00')).toBe(false);
      expect(leaks(out, 'native copy')).toBe(false);
      expect(textOf(out)).toContain('1,275.00');
      withDoc(out, (d) => {
        expect(d.findPage(0).get('Metadata').isNull()).toBe(true);
        // Leaflet's own record is the only /PieceInfo entry left.
        const piece = d.findPage(0).get('PieceInfo');
        const names: string[] = [];
        if (piece.isDictionary()) piece.forEach((_v, k) => names.push(String(k)));
        expect(names).toEqual(['Leaflet']);
      });
      const reopened = openPdf(out).doc!;
      try {
        const restorable = findRestorable(reopened);
        expect(restorable.map((r) => r.page)).toEqual([0]);
        expect(restorable[0].objects.map((o) => o.id)).toEqual(['note']);
      } finally {
        reopened.destroy();
      }
    } finally {
      fonts.destroy();
      opened.destroy();
    }
  });

  it('can edit the edited text again once saved: it is page text', () => {
    const first = savedAmount();
    const reopened = new PDFDocument(first);
    const fonts = new TextFonts(reopened);
    try {
      const runs = pageRuns(reopened, 0, fonts);
      const again = runOf(runs, '1,275.00');
      expect(again.fonts.length).toBeGreaterThan(0);
      const objects = [{ ...editedTextObject(0, again, runs.fonts), text: '1,299.00' }];
      const second = saveWithObjects(first, objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts));
      expect(textOf(second)).toContain('1,299.00');
      expect(textOf(second)).not.toContain('1,275.00');
      expect(textOf(second)).toContain('980.50');
    } finally {
      fonts.destroy();
      reopened.destroy();
    }
  });

  it('fails clearly for a font the document does not have', () => {
    expect(() => saveWithObjects(original, [amount], new Map(), [], new Map(), {}, new Map())).toThrow(/^missing-font:[0-9a-f]{32}$/);
    // A program's id given a Type 3 part's entry is no font it can draw in either.
    const id = textLayout(amount).embedded!.fonts[0].id;
    expect(() => saveWithObjects(original, [amount], new Map(), [], new Map(), {}, new Map([[id, { type3: 1 }]]))).toThrow(`missing-font:${id}`);
  });
});

/** Saves `name` through a dispatcher like the worker's: runs of `page`, the objects `make` builds from them, the bundled fonts they need, then the save. */
function viaDispatcher(name: string | Uint8Array, make: (runs: PageRuns) => PageObject[], page = 0): { bytes: Uint8Array; objects: PageObject[]; runs: PageRuns } {
  const handle = createDispatcher();
  try {
    const bytes = typeof name === 'string' ? fixture(name) : name;
    expect(handle({ id: 1, op: 'open', bytes }).response.ok).toBe(true);
    const response = handle({ id: 2, op: 'runs', index: page }).response;
    if (!response.ok) throw new Error(response.error);
    const runs = (response.value as { runs: PageRuns }).runs;
    const objects = make(runs);
    const files: Record<string, Uint8Array> = {};
    for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
    handle({ id: 3, op: 'fonts', files });
    const saved = handle({ id: 4, op: 'save', objects }).response;
    if (!saved.ok) throw new Error(saved.error);
    return { bytes: (saved.value as { bytes: Uint8Array }).bytes, objects, runs };
  } finally {
    handle({ id: 5, op: 'close' });
  }
}

/** Every Type 3 font dictionary of the file, and the char proc streams (object numbers) their /CharProcs name. */
function type3Inventory(bytes: Uint8Array): { fonts: number; procs: Set<number> } {
  return withDoc(bytes, (doc) => {
    const procs = new Set<number>();
    let fonts = 0;
    for (let i = 1, n = doc.countObjects(); i < n; i++) {
      const obj = doc.newIndirect(i).resolve();
      if (!obj.isDictionary() || obj.get('Subtype').asName?.() !== 'Type3') continue;
      fonts++;
      obj.get('CharProcs').forEach((v) => procs.add(v.asIndirect()));
    }
    return { fonts, procs };
  });
}

/** type3.pdf with a second page that still shows `H` and `e` in the two parts, so the edit of page 1 leaves them in use. */
function type3WithSecondPage(): Uint8Array {
  const doc = new PDFDocument(fixture('type3.pdf'));
  try {
    const resources = doc.findPage(0).get('Resources');
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, resources, 'BT /R1 24 Tf 72 700 Td <01> Tj /R2 24 Tf <01> Tj ET'));
    return savePdf(doc);
  } finally {
    doc.destroy();
  }
}

describe('saving letters from Type 3 faces and the stand-in', () => {
  /** type3.pdf's Hello world edited to Hold world, its face's part ids and the object numbers the parts are at. */
  const { hold, ids, numbers } = (() => {
    const doc = docOf('type3.pdf');
    const fonts = new TextFonts(doc);
    try {
      const runs = pageRuns(doc, 0, fonts);
      const parts = runs.fonts[runOf(runs, 'Hello world').fonts[0]].parts!;
      return { hold: edit(runs, 0, 'Hello world', 'Hold world'), ids: parts, numbers: parts.map((id) => type3PartFor(fonts, id)!.number) };
    } finally {
      fonts.destroy();
      doc.destroy();
    }
  })();
  const forged = 'f'.repeat(32);
  /** `hold` with its face's first part id replaced by `forged`. */
  const withForged = (obj: TextObject): TextObject => ({
    ...obj,
    source: { ...obj.source!, fonts: obj.source!.fonts.map((f) => (f.kind === 'type3' ? { ...f, parts: [forged, ...f.parts!.slice(1)] } : f)) },
  });
  const input = type3WithSecondPage();
  /** `input` saved through the dispatcher with Hello world edited to Hold world (once, shared). */
  let held: ReturnType<typeof viaDispatcher> | undefined;
  const savedHold = () => (held ??= viaDispatcher(input, (runs) => [edit(runs, 0, 'Hello world', 'Hold world')]));

  it('Hello world edited to Hold world saves as text in the face', () => {
    const before = type3Inventory(input);
    const { bytes, objects } = savedHold();
    const text = textOf(bytes);
    expect(text).toContain('Hold world');
    expect(text).not.toContain('Hello world');
    expect(leaks(bytes, 'Hello world')).toBe(false);
    expect(textLayout(objects[0] as TextObject).embedded!.glyphs.every((g) => g.font >= 0)).toBe(true);
    // The copies share the originals' char procs: no char proc is added.
    const after = type3Inventory(bytes);
    expect(after.procs.size).toBe(before.procs.size);
    expect(after.fonts).toBe(before.fonts + 2);
    withDoc(bytes, (doc) => {
      const fonts = doc.findPage(0).get('Resources', 'Font');
      const later = doc.findPage(1).get('Resources', 'Font');
      const names: string[] = [];
      fonts.forEach((_v, k) => names.push(String(k)));
      const copies = names.filter((n) => n.startsWith('LeafletE'));
      expect(copies.sort()).toEqual(['LeafletE0', 'LeafletE1']);
      expect(names).not.toContain('Leaflet0');
      for (const name of copies) {
        const font = fonts.get(name).resolve();
        expect(font.get('Subtype').asName()).toBe('Type3');
        expect(font.get('CharProcs').isDictionary()).toBe(true);
        const cmap = new TextDecoder().decode(font.get('ToUnicode').readStream().asUint8Array());
        expect(cmap).toContain('<00> <FF>');
        // Its own /ToUnicode, not the original's.
        const original = ['R1', 'R2'].map((n) => later.get(n).resolve().get('ToUnicode').asIndirect());
        expect(original).not.toContain(font.get('ToUnicode').asIndirect());
      }
      // The originals are as the fixture had them: their own one byte /ToUnicode, mapping code 1 to H and e.
      const r1 = new TextDecoder().decode(later.get('R1').resolve().get('ToUnicode').readStream().asUint8Array());
      const r2 = new TextDecoder().decode(later.get('R2').resolve().get('ToUnicode').readStream().asUint8Array());
      expect(r1).toContain('<01> <0048>');
      expect(r2).toContain('<01> <0065>');
      expect(r1).toContain('5 beginbfchar');
      // The copies' char procs are the originals' own objects.
      const originalProcs = ['R1', 'R2'].flatMap((n) => {
        const nums: number[] = [];
        later.get(n).resolve().get('CharProcs').forEach((v) => nums.push(v.asIndirect()));
        return nums;
      });
      for (const name of copies) {
        fonts.get(name).resolve().get('CharProcs').forEach((v) => expect(originalProcs).toContain(v.asIndirect()));
      }
    });
    // Each segment is placed from its own Tm, where the layout puts it.
    expectPlaced(bytes, 0, objects[0] as TextObject, 100, 0.05);
  });

  it('a borrowed letter is drawn in the stand-in, only that letter', () => {
    const { bytes, objects } = viaDispatcher('type3.pdf', (runs) => [edit(runs, 0, 'Hello world', 'Held Zero')]);
    const obj = objects[0] as TextObject;
    const layout = textLayout(obj);
    expect(layout.embedded!.glyphs.filter((g) => g.font === -1).map((g) => g.ch)).toEqual(['Z']);
    expect(textOf(bytes)).toContain('Held Zero');
    expect(textOf(bytes)).not.toContain('Hello world');
    withDoc(bytes, (doc) => {
      const fonts = doc.findPage(0).get('Resources', 'Font');
      const bundled: string[] = [];
      fonts.forEach((v, k) => {
        if (String(k).startsWith('Leaflet') && !String(k).startsWith('LeafletE')) bundled.push(v.resolve().get('BaseFont').asName());
      });
      expect(bundled).toHaveLength(1);
      expect(bundled[0]).toMatch(/^[A-Z]{6}\+Inter-Regular$/);
      const copies: string[] = [];
      fonts.forEach((v, k) => {
        if (String(k).startsWith('LeafletE')) copies.push(v.resolve().get('Subtype').asName());
      });
      expect(copies).toEqual(['Type3', 'Type3']);
    });
    // Every glyph is where the layout puts it, and the font changes exactly where the layout's does.
    const row = expectPlaced(bytes, 0, obj, 100, 0.05);
    const laid = layout.embedded!.glyphs;
    for (let i = 1; i < laid.length; i++) expect(row[i].font !== row[i - 1].font, `font switch at ${i}`).toBe(laid[i].font !== laid[i - 1].font);
  });

  it('a forged or stale part id fails the save with missing-font', () => {
    const failure = (): unknown => {
      try {
        viaDispatcher('type3.pdf', (runs) => [withForged(edit(runs, 0, 'Hello world', 'Hold world'))]);
      } catch (e) {
        return e instanceof Error ? e.message : e;
      }
      return null;
    };
    expect(failure()).toContain(`missing-font:${forged}`);

    // A part whose char proc changed in the copy: its id no longer matches, wherever the number points.
    const changed = (() => {
      const d = new PDFDocument(fixture('type3.pdf'));
      try {
        d.newIndirect(numbers[0])
          .resolve()
          .get('CharProcs')
          .forEach((v, k) => {
            if (String(k) === 'g1') v.writeStream('1100 0 0 -1400 1000 0 d1 0 0 100 100 re f');
          });
        return savePdf(d);
      } finally {
        d.destroy();
      }
    })();
    // The changed part has another id; the other part is as it was.
    withDoc(changed, (d) => {
      expect(readType3Part(d.newIndirect(numbers[0]).resolve(), numbers[0])?.id).not.toBe(ids[0]);
      expect(readType3Part(d.newIndirect(numbers[1]).resolve(), numbers[1])?.id).toBe(ids[1]);
    });
    // Names the numbers the open document has: the changed part's id is read again and no longer matches.
    const embedded = new Map<string, OwnFont>(ids.map((id, i) => [id, { type3: numbers[i] }]));
    expect(() => saveWithObjects(changed, [hold], fontMap([hold]), [], new Map(), {}, embedded)).toThrow(`missing-font:${ids[0]}`);
  });

  it('fails a direct save with a forged part id, whatever number it names', () => {
    const obj = withForged(hold);
    // Once with the number of a real part (so the object is there but its id is not the forged one), once with a number that names nothing.
    for (const number of [numbers[0], 99999]) {
      const embedded = new Map<string, OwnFont>([
        [forged, { type3: number }],
        [ids[1], { type3: numbers[1] }],
      ]);
      expect(() => saveWithObjects(fixture('type3.pdf'), [obj], fontMap([obj]), [], new Map(), {}, embedded), `number ${number}`).toThrow(`missing-font:${forged}`);
    }
  });

  it('finds a part by its id in the save`s copy when the numbering differs', () => {
    // Numbers that name nothing, or another part, as an unlocked copy written with new numbers would.
    const embedded = new Map<string, OwnFont>([
      [ids[0], { type3: 99999 }],
      [ids[1], { type3: numbers[0] }],
    ]);
    const bytes = saveWithObjects(fixture('type3.pdf'), [hold], fontMap([hold]), [], new Map(), {}, embedded);
    expect(textOf(bytes)).toContain('Hold world');
  });

  it('the saved file offers the line again as one run in the same face, and saving again adds no char procs', () => {
    const before = type3Inventory(input);
    const first = savedHold().bytes;
    const reopened = new PDFDocument(first);
    const fonts = new TextFonts(reopened);
    let runs: PageRuns;
    try {
      runs = pageRuns(reopened, 0, fonts);
    } finally {
      fonts.destroy();
      reopened.destroy();
    }
    const again = runOf(runs, 'Hold world');
    expect(again.fonts.length).toBeGreaterThan(0);
    expect(runs.fonts[again.fonts[0]]).toMatchObject({ kind: 'type3', name: 'ABCDEF+.SFNS-Regular' });
    const second = viaDispatcher(first, (r) => [edit(r, 0, 'Hold world', 'Hole world')]).bytes;
    expect(textOf(second)).toContain('Hole world');
    expect(textOf(second)).not.toContain('Hold world');
    expect(type3Inventory(second).procs.size).toBe(before.procs.size);
  });
});

describe('through the dispatcher', () => {
  it('builds the fonts of edited lines from the open document, and names an unknown font', () => {
    const handle = createDispatcher();
    expect(handle({ id: 1, op: 'open', bytes: fixture('edit.pdf') }).response.ok).toBe(true);
    const runsResponse = handle({ id: 2, op: 'runs', index: 0 }).response;
    if (!runsResponse.ok) throw new Error(runsResponse.error);
    const runs = (runsResponse.value as { runs: PageRuns }).runs;
    const obj = edit(runs, 0, '1,250.00', '1,275.00');
    const saved = handle({ id: 3, op: 'save', objects: [obj] }).response;
    if (!saved.ok) throw new Error(saved.error);
    expect(textOf((saved.value as { bytes: Uint8Array }).bytes)).toContain('1,275.00');
    expect(textOf((saved.value as { bytes: Uint8Array }).bytes)).not.toContain('1,250.00');

    const id = 'f'.repeat(32);
    const glyphs = Object.fromEntries([...'1,27.50'].map((c, i) => [c, [i + 1, 500] as [number, number]]));
    const unknown: TextObject = { ...obj, source: { ...obj.source!, fonts: [{ id, name: 'x', glyphs }] } };
    const failed = handle({ id: 4, op: 'save', objects: [unknown] }).response;
    expect(failed.ok).toBe(false);
    expect(failed.ok ? '' : failed.error).toContain(`missing-font:${id}`);
    handle({ id: 5, op: 'close' });
  });
});

/** 305 pages of Helvetica, and on page 304 (index 303) a line in an embedded Arimo that no earlier page uses. */
function longDocument(): Uint8Array {
  const pdf = new PDFDocument();
  try {
    const helv = pdf.addSimpleFont(new Font('Helvetica'));
    const arimo = pdf.addFont(new Font('Arimo-Regular', new Uint8Array(readFileSync(PUBLIC + 'fonts/arimo/regular.ttf'))));
    const gids = [...'Hello'].map((c) => hex4(new Font('Arimo-Regular', new Uint8Array(readFileSync(PUBLIC + 'fonts/arimo/regular.ttf'))).encodeCharacter(c)));
    for (let i = 0; i < 305; i++) {
      const late = i === 303;
      const content = late ? `BT /A 12 Tf 72 700 Td <${gids.join('')}> Tj ET` : `BT /F1 12 Tf 72 700 Td (Page ${i + 1}) Tj ET`;
      pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: late ? { A: arimo } : { F1: helv } }, content));
    }
    pdf.subsetFonts();
    return savePdf(pdf);
  } finally {
    pdf.destroy();
  }
}

describe('a font used only past page 300', () => {
  const bytes = longDocument();
  it('is found by a fresh session when the edited line`s page is given', () => {
    const first = createDispatcher();
    expect(first({ id: 1, op: 'open', bytes }).response.ok).toBe(true);
    const response = first({ id: 2, op: 'runs', index: 303 }).response;
    if (!response.ok) throw new Error(response.error);
    const runs = (response.value as { runs: PageRuns }).runs;
    const obj = edit(runs, 303, 'Hello', 'Hell');
    expect(textLayout(obj).embedded).toBeDefined();
    const id = textLayout(obj).embedded!.fonts[0].id;
    first({ id: 3, op: 'close' });

    // A new session (a reload with stored edits): nothing has asked for page 304's runs.
    const fresh = createDispatcher();
    expect(fresh({ id: 1, op: 'open', bytes }).response.ok).toBe(true);
    const gid = obj.source!.fonts[0].glyphs['H'][0];
    const found = fresh({ id: 3, op: 'glyphs', font: id, gids: [gid], page: 303 }).response;
    if (!found.ok) throw new Error(found.error);
    expect((found.value as { outlines: Record<number, string> }).outlines[gid]).toMatch(/^M/);
    const saved = fresh({ id: 4, op: 'save', objects: [obj] }).response;
    if (!saved.ok) throw new Error(saved.error);
    expect(textOf((saved.value as { bytes: Uint8Array }).bytes, 303)).toContain('Hell');
    expect(textOf((saved.value as { bytes: Uint8Array }).bytes, 303)).not.toContain('Hello');
    fresh({ id: 5, op: 'close' });

    // Without the page, the last-resort index of every later page still finds it (once, on this rare miss).
    const lastResort = createDispatcher();
    expect(lastResort({ id: 1, op: 'open', bytes }).response.ok).toBe(true);
    const viaIndex = lastResort({ id: 2, op: 'glyphs', font: id, gids: [gid] }).response;
    if (!viaIndex.ok) throw new Error(viaIndex.error);
    expect((viaIndex.value as { outlines: Record<number, string> }).outlines[gid]).toMatch(/^M/);
    // An id no page offers is missing, however far the lookup goes.
    const unknown = '0'.repeat(32);
    const lost = lastResort({ id: 3, op: 'glyphs', font: unknown, gids: [gid] }).response;
    expect(lost.ok).toBe(false);
    expect(lost.ok ? '' : lost.error).toContain(`missing-font:${unknown}`);
    lastResort({ id: 4, op: 'close' });
  });
});

describe('toUnicodeCMap', () => {
  it('maps each glyph id once to its first character, in blocks of 100, as UTF-16BE', () => {
    const glyphs: Record<string, [number, number]> = { a: [5, 500], A: [5, 500], '\u{1F600}': [6, 1000], z: [0, 0] };
    for (let i = 0; i < 250; i++) glyphs[String.fromCodePoint(0x4e00 + i)] = [100 + i, 1000];
    const cmap = toUnicodeCMap(glyphs);
    expect(cmap).toContain('<0005> <0061>');
    expect(cmap).not.toContain('<0005> <0041>');
    expect(cmap).toContain('<0006> <d83dde00>');
    expect([...cmap.matchAll(/^(\d+) beginbfchar$/gm)].map((m) => Number(m[1]))).toEqual([100, 100, 52]);
    expect(cmap).toContain('1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange');
  });
});

describe('a font with no space glyph, and tracking', () => {
  const doc = docOf('edit.pdf');
  const fonts = new TextFonts(doc);
  const runs = pageRuns(doc, 0, fonts);
  afterAll(() => {
    fonts.destroy();
    doc.destroy();
  });

  it('draws every glyph where the layout puts it, the space a jump, and every used gid extracts', () => {
    const base = edit(runs, 0, 'Invoice 2026', 'Invoice 2026');
    const noSpace = base.source!.fonts.map((f) => {
      const glyphs = { ...f.glyphs };
      delete glyphs[' '];
      return { ...f, glyphs };
    });
    // Both copies lose their space glyph, so only the first needs to cover the text.
    const obj: TextObject = { ...base, source: { ...base.source!, fonts: noSpace, tracking: 12 } };
    const layout = textLayout(obj);
    expect(layout.embedded!.glyphs.some((g) => g.gid === -1)).toBe(true);
    const objects = [obj];
    const bytes = saveWithObjects(fixture('edit.pdf'), objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts));
    const row = chars(bytes, 0).filter((c) => Math.abs(c.y - 100) < 0.5 && c.c.trim() !== '');
    const laid = layout.embedded!.glyphs.filter((g) => g.gid !== -1);
    expect(row.map((c) => c.c).join('')).toBe('Invoice2026');
    laid.forEach((g, i) => expect(row[i].x, `glyph ${i}`).toBeCloseTo(obj.x + g.x, 1));
  });
});

describe('replacement text', () => {
  /** A one page document: `Secret words` in non-embedded Helvetica inside marked content whose /ActualText says the same. */
  function marked(): Uint8Array {
    const pdf = new PDFDocument();
    try {
      const helv = pdf.addSimpleFont(new Font('Helvetica'));
      const content = '/Span <</ActualText (Secret words)>> BDC BT /F1 12 Tf 72 700 Td (Secret words) Tj ET EMC';
      pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F1: helv } }, content));
      return savePdf(pdf);
    } finally {
      pdf.destroy();
    }
  }

  it('takes /ActualText out with the text, so extraction cannot read the old words back', () => {
    const bytes = marked();
    expect(leaks(bytes, 'Secret words')).toBe(true);
    const opened = openPdf(bytes).doc!;
    const fonts = new TextFonts(opened);
    try {
      const runs = pageRuns(opened, 0, fonts);
      const objects = [edit(runs, 0, 'Secret words', 'Public words')];
      const out = saveWithObjects(bytes, objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts));
      expect(textOf(out)).toContain('Public words');
      expect(textOf(out)).not.toContain('Secret');
      expect(leaks(out, 'Secret words')).toBe(false);
      expect(leaks(out, 'Secret')).toBe(false);
    } finally {
      fonts.destroy();
      opened.destroy();
    }
  });
});

describe('the structure tree', () => {
  it('loses /ActualText for the edited page, and keeps the other page`s', () => {
    const tagged = new PDFDocument(fixture('tagged.pdf'));
    let bytes: Uint8Array;
    try {
      const kids = tagged.getTrailer().get('Root', 'StructTreeRoot', 'K').resolve().get('K');
      const [one, two] = [kids.get(0).resolve(), kids.get(1).resolve()];
      expect(numberOfPage(one)).not.toBe(numberOfPage(two));
      one.put('ActualText', tagged.newString('Tagged page 1 secret'));
      two.put('ActualText', tagged.newString('Page two actual text'));
      bytes = savePdf(tagged);
    } finally {
      tagged.destroy();
    }
    expect(leaks(bytes, 'Tagged page 1 secret')).toBe(true);
    const open = openPdf(bytes).doc!;
    const fonts = new TextFonts(open);
    try {
      const runs = pageRuns(open, 0, fonts);
      const objects = [{ ...editedTextObject(0, runs.runs[0], runs.fonts), text: 'Changed' }];
      const out = saveWithObjects(bytes, objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts));
      expect(leaks(out, 'Tagged page 1 secret')).toBe(false);
      expect(leaks(out, 'Page two actual text')).toBe(true);
    } finally {
      fonts.destroy();
      open.destroy();
    }
  });
});

describe('permissions and certification', () => {
  /** Opens `name`, edits its one line to `to` and saves from the original bytes. */
  function editFirstLine(name: string, to: string): { bytes: Uint8Array; old: string } {
    const open = openPdf(fixture(name)).doc!;
    const fonts = new TextFonts(open);
    try {
      const runs = pageRuns(open, 0, fonts);
      const old = runs.runs[0].text;
      const objects = [{ ...editedTextObject(0, runs.runs[0], runs.fonts), text: to }];
      return { bytes: saveWithObjects(fixture(name), objects, fontMap(objects), [], new Map(), {}, embeddedFor(objects, fonts)), old };
    } finally {
      fonts.destroy();
      open.destroy();
    }
  }

  it('edits a permissions-only PDF and saves it with no encryption and no restrictions', () => {
    const { bytes, old } = editFirstLine('owner-restricted.pdf', 'Brand new line');
    expect(textOf(bytes)).toContain('Brand new line');
    expect(textOf(bytes)).not.toContain(old);
    withDoc(bytes, (d) => {
      expect(d.needsPassword()).toBe(false);
      expect(d.hasPermission('edit')).toBe(true);
      expect(d.hasPermission('copy')).toBe(true);
      expect(d.getTrailer().get('Encrypt').isNull()).toBe(true);
    });
  });

  it('edits a certified PDF', () => {
    const { bytes, old } = editFirstLine('signed-certified.pdf', 'Certified edit');
    expect(textOf(bytes)).toContain('Certified edit');
    expect(textOf(bytes)).not.toContain(old);
  });

  it('edits a tagged PDF, leaving its structure in place', () => {
    const { bytes, old } = editFirstLine('tagged.pdf', 'Tagged page edited');
    expect(textOf(bytes)).toContain('Tagged page edited');
    expect(textOf(bytes)).not.toContain(old);
    withDoc(bytes, (d) => expect(d.getTrailer().get('Root', 'StructTreeRoot').isDictionary()).toBe(true));
  });
});
