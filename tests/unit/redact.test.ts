// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { ColorSpace, Font, PDFDocument, type PDFObject } from 'mupdf';
import { createDispatcher } from '../../src/engine/dispatch';
import { savePdf, saveWithObjects } from '../../src/engine/document';
import { applyRemovals } from '../../src/engine/redact';
import { postScriptName } from '../../src/engine/draw';
import { stripReplacementText } from '../../src/engine/content';
import { fontsFor } from '../../src/engine/objects';
import { pageText as pageChars } from '../../src/engine/pagetext';
import { findRestorable } from '../../src/engine/record';
import type { PageObject, PageText, RedactObject, TextObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { decompressed, fixture, imageObject, JPEG, JPEG_HASH, pageText, redactObject } from './helpers';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE: TextStyle = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false };
const PAGE_HEIGHT = 842;

function text(o: Partial<TextObject> & { id: string; page: number; x: number; y: number; text: string }): TextObject {
  return { type: 'text', width: null, style: STYLE, color: '#2A1E17', ...o };
}

/** A MuPDF Font per file the objects need, as the dispatcher makes them. */
function fontMap(objects: PageObject[]): Map<string, Font> {
  const fonts = new Map<string, Font>();
  for (const f of fontsFor(objects)) {
    const bytes = new Uint8Array(readFileSync(PUBLIC + f.url));
    fonts.set(f.key, new Font(postScriptName(bytes) ?? f.key, bytes));
  }
  return fonts;
}

const IMAGES = (): Map<string, Uint8Array> => new Map([[JPEG_HASH, JPEG.slice()]]);

function saved(name: string, objects: PageObject[]): Uint8Array {
  return saveWithObjects(fixture(name), objects, fontMap(objects), [], IMAGES());
}

/** True when `word` is in the file's bytes as Latin-1, as UTF-16BE, or as the body of a hex string (either case, either encoding). */
function leaks(bytes: Uint8Array, word: string, content = decompressed(bytes)): boolean {
  const latin = word;
  const wide = [...word].map((c) => `\0${c}`).join('');
  const hex = Buffer.from(word, 'latin1').toString('hex');
  const wideHex = Buffer.from(wide, 'latin1').toString('hex');
  return [latin, wide, hex, hex.toUpperCase(), wideHex, wideHex.toUpperCase()].some((w) => content.includes(w));
}

/** Runs `fn` with `bytes` open, destroying the document after. */
function withDoc<T>(bytes: Uint8Array, fn: (doc: PDFDocument) => T): T {
  const doc = new PDFDocument(bytes);
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

/** The rendered page at scale 1: `at(x, y)` is the RGB of the pixel at view point (x, y). */
function rendered(bytes: Uint8Array, index: number): { at: (x: number, y: number) => number[] } {
  return withDoc(bytes, (doc) => {
    const page = doc.loadPage(index);
    const pixmap = page.toPixmap([1, 0, 0, 1, 0, 0], ColorSpace.DeviceRGB, false);
    try {
      const samples = pixmap.getPixels().slice();
      const width = pixmap.getWidth();
      return { at: (x: number, y: number) => Array.from(samples.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)) };
    } finally {
      pixmap.destroy();
      page.destroy();
    }
  });
}

const near = (got: number[], want: number[], tolerance = 3) => got.forEach((c, i) => expect(Math.abs(c - want[i]), `${got} vs ${want}`).toBeLessThanOrEqual(tolerance));

type Decoded = { width: number; height: number; at: (x: number, y: number) => number[]; alphaAt: (x: number, y: number) => number | null };

/** Every image XObject in the file (every object, referenced or not once decompressed), decoded. */
function allImages(bytes: Uint8Array): Decoded[] {
  return withDoc(bytes, (doc) => {
    const out: Decoded[] = [];
    for (let n = 1; n < doc.countObjects(); n++) {
      const ref = doc.newIndirect(n);
      const obj = ref.resolve();
      if (!obj.isStream() && !obj.isDictionary()) continue;
      const subtype = obj.get('Subtype');
      if (!subtype.isName() || subtype.asName() !== 'Image') continue;
      const image = doc.loadImage(ref);
      const pixmap = image.toPixmap();
      try {
        const samples = pixmap.getPixels().slice();
        const width = pixmap.getWidth();
        const comps = pixmap.getNumberOfComponents();
        const stride = comps + (pixmap.getAlpha() ? 1 : 0);
        out.push({
          width,
          height: pixmap.getHeight(),
          at: (x, y) => Array.from(samples.subarray((y * width + x) * stride, (y * width + x) * stride + comps)),
          alphaAt: (x, y) => (pixmap.getAlpha() ? samples[(y * width + x) * stride + comps] : null),
        });
      } finally {
        pixmap.destroy();
        image.destroy();
      }
    }
    return out;
  });
}

// ---- the fixture's geometry, from its character quads --------------------------------------------------------

type Rect = { x: number; y: number; width: number; height: number };

/**
 * The fixture's glyph geometry. MuPDF's extraction reads /ActualText (inline, named and on structure elements)
 * instead of the glyphs, so a twin with those removed is read: the glyphs, and so their quads, are the same.
 */
function twinText(): PageText {
  return withDoc(fixture('redact.pdf'), (doc) => {
    const page = doc.findPage(0);
    const contents = page.get('Contents');
    const buf = contents.readStream();
    try {
      const clean = stripReplacementText(buf.asUint8Array().slice());
      if (clean) contents.writeStream(clean);
    } finally {
      buf.destroy();
    }
    page.getInheritable('Resources').get('Properties').get('MC9').delete('ActualText');
    const form = page.getInheritable('Resources').get('XObject').get('Fm1');
    const formBuf = form.readStream();
    try {
      const cleanForm = stripReplacementText(formBuf.asUint8Array().slice());
      if (cleanForm) form.writeStream(cleanForm);
    } finally {
      formBuf.destroy();
    }
    form.get('Resources', 'Properties', 'MC8').delete('ActualText');
    const document = doc.getTrailer().get('Root', 'StructTreeRoot', 'K');
    const first = document.isArray() ? document.get(0) : document;
    const paragraph = first.get('K', 0);
    paragraph.delete('ActualText');
    paragraph.delete('Alt');
    return pageChars(doc, 0);
  });
}

/** The quads' bounds of characters `from` to `to` (exclusive) of the line holding `word`, padded. */
function charsOf(twin: PageText, word: string, from = 0, to = word.length, pad = 0): { x0: number; y0: number; x1: number; y1: number; first: number[]; last: number[] } {
  for (const line of twin.lines) {
    const at = line.chars.join('').indexOf(word);
    if (at < 0) continue;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = at + from; i < at + to; i++) {
      const q = line.quads.slice(i * 8, i * 8 + 8);
      for (let k = 0; k < 8; k += 2) {
        xs.push(q[k]);
        ys.push(q[k + 1]);
      }
    }
    const quad = (i: number) => line.quads.slice(i * 8, i * 8 + 8);
    return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad, first: quad(at + from), last: quad(at + to - 1) };
  }
  throw new Error(`${word} not found`);
}

const box = (id: string, r: { x0: number; y0: number; x1: number; y1: number }, o: Partial<RedactObject> = {}): RedactObject =>
  redactObject({ id, x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0, ...o });

/** Boxes A to E on page 1 of redact.pdf, from the fixture's geometry. */
function boxes(o: Partial<RedactObject> = {}): { all: RedactObject[]; byId: Record<string, RedactObject> } {
  const twin = twinText();
  // A: from 40% into the S of SECRETNUMBER4417 to the right edge of its last 7: a partly covered character.
  const s = charsOf(twin, 'SECRETNUMBER4417', 0, 1);
  const seven = charsOf(twin, 'SECRETNUMBER4417', 15, 16);
  const a = { x0: s.x0 + 0.4 * (s.x1 - s.x0), y0: s.y0, x1: seven.x1, y1: s.y1 };
  const word = (w: string) => charsOf(twin, w, 0, w.length, 1);
  const list: RedactObject[] = [
    box('A', a, o),
    box('B1', word('HIDDENOCRWORD'), o),
    box('B2', word('Covered'), o),
    box('B3', word('Named'), o),
    box('B4', word('FORMWORD'), o),
    // C: the image's right half, view x 410 to 490, y 302 to 382.
    box('C', { x0: 410, y0: PAGE_HEIGHT - 540, x1: 490, y1: PAGE_HEIGHT - 460 }, o),
    // D: 10 by 10 on the middle of the green line (user y 400, from x 72 to 520).
    box('D', { x0: 291, y0: PAGE_HEIGHT - 405, x1: 301, y1: PAGE_HEIGHT - 395 }, o),
    // E: the Secret widget's page 1 rectangle, the note and the link: user [72 560 290 615].
    box('E', { x0: 72, y0: PAGE_HEIGHT - 615, x1: 290, y1: PAGE_HEIGHT - 560 }, o),
  ];
  return { all: list, byId: Object.fromEntries(list.map((b) => [b.id, b])) };
}

const SECRETS = [
  'SECRETNUMBER', '4417', 'HIDDENOCRWORD', 'Covered', 'Named', 'ACTUALREPLACEMENT', 'NAMEDREPLACEMENT', 'ALTREPLACEMENT', 'STRUCTREPLACEMENT',
  'FORMWORD', 'FORMINLINEACT', 'FORMNAMEDACT', 'FIELDSECRETVALUE', 'NOTESECRET', 'REPLYSECRET', 'secret.example', 'PIECESECRET', 'PAGEXMPSECRET',
];

let memo: Uint8Array | null = null;
/** redact.pdf saved with boxes A to E (redact, black). */
function allSaved(): Uint8Array {
  memo ??= saved('redact.pdf', boxes().all);
  return memo;
}

describe('the fixture', () => {
  test('holds every secret the save must remove', () => {
    const raw = fixture('redact.pdf');
    const content = decompressed(raw);
    for (const word of SECRETS) expect(leaks(raw, word, content), word).toBe(true);
  });

  test('has the geometry the boxes are computed from', () => {
    const twin = twinText();
    const b = boxes().byId;
    expect(b.A.width).toBeGreaterThan(80);
    expect(charsOf(twin, 'Account').x0).toBeCloseTo(72, 0);
    expect(b.E).toMatchObject({ x: 72, y: PAGE_HEIGHT - 615 });
  });
});

describe('what is under the boxes is gone from the saved file', () => {
  test('no secret survives anywhere in the file', () => {
    const bytes = allSaved();
    const content = decompressed(bytes);
    for (const word of SECRETS) expect(leaks(bytes, word, content), word).toBe(false);
  });

  test('none is extracted from either page', () => {
    const bytes = allSaved();
    withDoc(bytes, (doc) => {
      for (const i of [0, 1]) for (const word of SECRETS) expect(pageText(doc, i), `${word} on page ${i + 1}`).not.toContain(word);
    });
  });

  test('the S of the secret, only partly covered, is gone', () => {
    withDoc(allSaved(), (doc) => {
      // Between "Account" and "end" nothing is left of the secret, not even its first letter.
      expect(pageText(doc, 0)).toMatch(/Account\s+end\b/);
    });
  });

  test('text outside the boxes survives and still extracts', () => {
    withDoc(allSaved(), (doc) => {
      const one = pageText(doc, 0);
      expect(one).toContain('Public heading stays');
      expect(one).toContain('Account');
      expect(one).toContain('end');
      expect(pageText(doc, 1)).toContain('Page two text');
    });
  });

  test('the image is white under the box and still red elsewhere', () => {
    const images = allImages(allSaved()).filter((i) => i.width === 200 && i.height === 100);
    expect(images.length).toBeGreaterThan(0);
    // Whatever 200 by 100 picture is in the file: no original pixel of the covered half survives anywhere.
    for (const image of images) {
      const covered = image.at(150, 50);
      near(covered, [255, 255, 255]);
      if (image.alphaAt(150, 50) !== null) expect(image.alphaAt(150, 50)).toBe(255);
    }
    withDoc(allSaved(), (doc) => {
      const xobjects = doc.findPage(0).getInheritable('Resources').get('XObject');
      let found = 0;
      xobjects.forEach((ref, name) => {
        if (ref.resolve().get('Subtype').asName() !== 'Image' || String(name) === 'Thumb') return;
        found++;
        const image = doc.loadImage(ref);
        const pixmap = image.toPixmap();
        try {
          const px = pixmap.getPixels();
          const n = pixmap.getNumberOfComponents() + (pixmap.getAlpha() ? 1 : 0);
          const at = (x: number, y: number) => Array.from(px.subarray((y * pixmap.getWidth() + x) * n, (y * pixmap.getWidth() + x) * n + 3));
          near(at(150, 50), [255, 255, 255]);
          near(at(20, 50), [255, 0, 0]);
        } finally {
          pixmap.destroy();
          image.destroy();
        }
      });
      expect(found).toBe(1);
    });
  });

  test('the line art the box touches is gone and the rest stays', () => {
    const page = rendered(allSaved(), 0);
    const [r, g, b] = page.at(100, 442);
    expect(g).not.toBeGreaterThan(r + 20);
    // No path is drawn anywhere along the line, not only under the box.
    for (const x of [80, 150, 250, 350, 450, 510]) {
      const [pr, pg] = page.at(x, 442);
      expect(pg > pr + 20 && pg > 80, `green at ${x}`).toBe(false);
    }
    expect(b).toBeDefined();
    near(page.at(510, 732), [0, 0, 255]);
  });

  test('each box is filled black at its centre', () => {
    const { all } = boxes();
    const page = rendered(allSaved(), 0);
    for (const b of all) near(page.at(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)), [0, 0, 0]);
  });

  test('a whiteout is white at its centre and removes just the same', () => {
    const { byId } = boxes({ kind: 'whiteout', fill: '#FFFFFF' });
    const bytes = saved('redact.pdf', [byId.A]);
    const b = byId.A;
    near(rendered(bytes, 0).at(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)), [255, 255, 255]);
    expect(leaks(bytes, 'SECRETNUMBER')).toBe(false);
    expect(leaks(bytes, '4417')).toBe(false);
  });

  test('the page has none of the leftovers', () => {
    withDoc(allSaved(), (doc) => {
      const page = doc.findPage(0);
      expect(page.get('Thumb').isNull()).toBe(true);
      expect(page.get('Metadata').isNull()).toBe(true);
      expect(page.get('PieceInfo').isNull()).toBe(true);
      expect(doc.getTrailer().get('Root', 'Pages').get('Resources').isNull()).toBe(true);
      const two = doc.findPage(1).getInheritable('Resources');
      const names = (key: string): string[] => {
        const dict = two.get(key);
        const out: string[] = [];
        if (dict.isDictionary()) dict.forEach((_v, k) => out.push(String(k)));
        return out;
      };
      expect(names('XObject')).not.toContain('Fm1');
      expect(names('XObject')).not.toContain('Im1');
      expect(names('Properties')).not.toContain('MC9');
    });
  });

  test('no original picture or form survives in a list, a structure reference or a resource', () => {
    const images = allImages(allSaved());
    // Every 200 by 100 picture in the file, referenced or not, is the redacted copy.
    for (const image of images.filter((i) => i.width === 200)) near(image.at(150, 50), [255, 255, 255]);
    expect(images.some((i) => i.width === 8)).toBe(false);
  });

  test('every box is drawn as an artifact in a tagged PDF, after the redaction', () => {
    const content = decompressed(allSaved());
    expect(content).toContain('/Artifact BMC');
  });
});

describe('forms and annotations', () => {
  test('the covered field goes whole, the other stays', () => {
    withDoc(allSaved(), (doc) => {
      const root = doc.getTrailer().get('Root');
      const form = root.get('AcroForm');
      const names: string[] = [];
      const fields = form.get('Fields');
      for (let i = 0; i < fields.length; i++) names.push(fields.get(i).resolve().get('T').asString());
      expect(names).toEqual(['Keep']);
      const keep = fields.get(0).resolve();
      expect(keep.get('V').asString()).toBe('FIELDKEEPVALUE');
      expect(form.get('XFA').isNull()).toBe(true);
      const co = form.get('CO');
      expect(co.isNull() || co.length === 0).toBe(true);
      const widgets = (index: number): string[] => {
        const annots = doc.findPage(index).get('Annots');
        const out: string[] = [];
        if (annots.isArray()) {
          for (let i = 0; i < annots.length; i++) {
            const a = annots.get(i).resolve();
            out.push(`${a.get('Subtype').asName()}:${a.get('T').isNull() ? (a.get('Parent').isNull() ? '' : a.get('Parent').resolve().get('T').asString()) : a.get('T').asString()}`);
          }
        }
        return out;
      };
      expect(widgets(0)).toEqual(['Widget:Keep']);
      expect(widgets(1)).toEqual([]);
    });
  });

  test('no note, pop-up, reply or link is left', () => {
    withDoc(allSaved(), (doc) => {
      const annots = doc.findPage(0).get('Annots');
      for (let i = 0; i < annots.length; i++) {
        const subtype = annots.get(i).resolve().get('Subtype').asName();
        expect(['Text', 'Popup', 'Link', 'Redact']).not.toContain(subtype);
      }
    });
  });

  test('a structure reference to a removed link or a redacted picture is gone', () => {
    withDoc(allSaved(), (doc) => {
      const content = decompressed(allSaved());
      expect(content).not.toMatch(/\/OBJR/);
      expect(doc.getTrailer().get('Root', 'StructTreeRoot').isNull()).toBe(false);
    });
  });
});

describe('items and the record', () => {
  const A = (): RedactObject => redactObject({ id: 'cover', kind: 'whiteout', fill: '#FFFFFF', x: 60, y: 40, width: 240, height: 40 });

  test('a text box typed over a whiteout stays, one under it is cut', () => {
    const objects: PageObject[] = [
      text({ id: 'under', page: 0, x: 72, y: 50, text: 'CUTBOXWORD' }),
      A(),
      text({ id: 'over', page: 0, x: 72, y: 50, text: 'TYPEDOVER' }),
      text({ id: 'far', page: 0, x: 72, y: 300, text: 'ELSEWHERE' }),
    ];
    const bytes = saved('redact.pdf', objects);
    withDoc(bytes, (doc) => {
      const one = pageText(doc, 0);
      expect(one).toContain('TYPEDOVER');
      expect(one).toContain('ELSEWHERE');
      expect(one).not.toContain('CUTBOXWORD');
      expect(one).not.toContain('Public heading');
      // The record holds the two kept boxes, and nothing else of Leaflet's.
      const restorable = findRestorable(doc);
      expect(restorable).toHaveLength(1);
      expect(restorable[0].page).toBe(0);
      expect(restorable[0].objects).toEqual([objects[2], objects[3]]);
      const stream = doc.findPage(0).get('PieceInfo', 'Leaflet', 'Private');
      const buf = stream.readStream();
      const json = new TextDecoder().decode(buf.asUint8Array());
      buf.destroy();
      expect(json).not.toContain('redact');
      expect(json).not.toContain('whiteout');
      expect(json).not.toContain('CUTBOXWORD');
      expect(json).toContain('TYPEDOVER');
    });
    expect(leaks(bytes, 'CUTBOXWORD')).toBe(false);
    expect(leaks(bytes, 'Public heading')).toBe(false);
  });

  test('items elsewhere on a page with boxes are recorded and restore', () => {
    const objects: PageObject[] = [text({ id: 'far', page: 0, x: 72, y: 300, text: 'ELSEWHERE' }), redactObject({ id: 'r', x: 72, y: 50, width: 120, height: 20 })];
    const bytes = saved('redact.pdf', objects);
    withDoc(bytes, (doc) => expect(findRestorable(doc)).toEqual([{ page: 0, objects: [objects[0]] }]));
  });

  test('a page with only boxes and cut items records nothing', () => {
    const objects: PageObject[] = [text({ id: 'under', page: 0, x: 72, y: 50, text: 'CUTBOXWORD' }), A()];
    const bytes = saved('redact.pdf', objects);
    withDoc(bytes, (doc) => {
      expect(findRestorable(doc)).toEqual([]);
      expect(doc.findPage(0).get('PieceInfo').isNull()).toBe(true);
    });
  });

  test('a picture placed over the image and then partly covered is cut', () => {
    const item = imageObject({ id: 'pic', page: 0, x: 330, y: 305, width: 120, height: 70 });
    const cover = redactObject({ id: 'cover', x: 380, y: 300, width: 40, height: 80 });
    const bytes = saved('redact.pdf', [item, cover]);
    const pictures = allImages(bytes).filter((i) => i.width === 40 && i.height === 20);
    expect(pictures.length).toBeGreaterThan(0);
    // The picture is 3 pt per pixel: the box covers its pixels 17 to 30.
    for (const p of pictures) {
      near(p.at(20, 10), [255, 255, 255]);
      near(p.at(2, 10), [100, 100, 100], 8);
    }
    withDoc(bytes, (doc) => expect(findRestorable(doc)).toEqual([]));
  });

  test('a picture placed after the box is kept whole and restores', () => {
    const item = imageObject({ id: 'pic', page: 0, x: 330, y: 305, width: 120, height: 70 });
    const cover = redactObject({ id: 'cover', x: 380, y: 300, width: 40, height: 80 });
    const bytes = saved('redact.pdf', [cover, item]);
    const pictures = allImages(bytes).filter((i) => i.width === 40 && i.height === 20);
    expect(pictures).toHaveLength(1);
    near(pictures[0].at(20, 10), [100, 100, 100], 8);
    withDoc(bytes, (doc) => expect(findRestorable(doc)).toHaveLength(1));
  });
});

describe('other documents', () => {
  test('a box over the first word of a rotated page removes it and leaves the rest', () => {
    const raw = fixture('rotated.pdf');
    const twin = withDoc(raw, (doc) => pageChars(doc, 0));
    const first = charsOf(twin, 'Leaflet');
    const bytes = saved('rotated.pdf', [box('w', first)]);
    withDoc(bytes, (doc) => {
      const got = pageText(doc, 0);
      expect(got).not.toContain('Leaflet');
      expect(got).toContain('rotated fixture');
    });
    expect(leaks(bytes, 'Leaflet')).toBe(false);
  });

  test('a tagged PDF with a box and a kept text box saves tagged, and the kept box restores', () => {
    const raw = fixture('tagged.pdf');
    const twin = withDoc(raw, (doc) => pageChars(doc, 0));
    const first = charsOf(twin, 'Tagged');
    const kept = text({ id: 'kept', page: 0, x: 72, y: 300, text: 'Kept box' });
    const bytes = saved('tagged.pdf', [box('w', first), kept]);
    const content = decompressed(bytes);
    expect(content).toMatch(/\/LeafletId\s*\(kept\)/);
    expect(content).toContain('/StructTreeRoot');
    withDoc(bytes, (doc) => {
      expect(pageText(doc, 0)).not.toContain('Tagged');
      expect(findRestorable(doc)).toEqual([{ page: 0, objects: [kept] }]);
    });
    expect(leaks(bytes, 'Tagged page 1')).toBe(false);
  });

  test('saving with no boxes is the pipeline it always was', () => {
    const objects: PageObject[] = [text({ id: 'a', page: 0, x: 72, y: 100, text: 'Plain save' })];
    const got = decompressed(saved('plain.pdf', objects)).replace(/D:\d{14}[^)]*/g, 'D:');
    expect(got).not.toContain('/Artifact');
    expect(got).toContain('Leaflet');
    expect(got).not.toMatch(/\/XFA/);
  });
});

describe('the open document', () => {
  test('is never changed by a save with boxes', () => {
    const handle = createDispatcher();
    const open = handle({ id: 1, op: 'open', bytes: fixture('redact.pdf') });
    expect(open.response.ok).toBe(true);
    const objects = boxes().all;
    const files: Record<string, Uint8Array> = {};
    for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
    handle({ id: 2, op: 'fonts', files });
    const result = handle({ id: 3, op: 'save', objects });
    expect(result.response.ok).toBe(true);
    const after = handle({ id: 4, op: 'text', index: 0 });
    if (!after.response.ok) throw new Error(after.response.error);
    const all = (after.response.value as { text: PageText }).text.lines.map((l) => l.chars.join('')).join('\n');
    // Extraction reads replacement text where the file has it (line B, Covered, Named and the form's text), so the
    // open document is recognised by that; the invisible line reads as drawn.
    expect(all).toContain('HIDDENOCRWORD');
    expect(all).toContain('FORMINLINEACT');
    expect(all).toContain('ACTUALREPLACEMENT');
    expect(all).toContain('Public heading stays');
    // And the original still renders what is under the boxes.
    const page = handle({ id: 5, op: 'render', index: 0, scale: 1 });
    expect(page.response.ok).toBe(true);
  });
});

// ---- small documents for the cases the fixture doesn't hold ---------------------------------------------------

const A4: [number, number, number, number] = [0, 0, 595, 842];

/** One MuPDF-built document as bytes: `build` gets the document and a Helvetica font to make pages with. */
function built(build: (doc: PDFDocument, helv: PDFObject) => void): Uint8Array {
  const doc = new PDFDocument();
  try {
    const font = new Font('Helvetica');
    const helv = doc.addSimpleFont(font);
    font.destroy();
    build(doc, helv);
    const buf = doc.saveToBuffer('compress');
    try {
      return buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/** A box over view x 60 to 400, y 100 to 130: the line with baseline 720 in user space (view 122). */
const COVER = redactObject({ id: 'cover', x: 60, y: 100, width: 340, height: 30 });

describe('structure elements above a tied one', () => {
  test('a section that sums up the covered text loses its replacement text too', () => {
    const bytes = built((doc, helv) => {
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, '/P <</MCID 0>> BDC BT /F1 12 Tf 72 720 Td (SECTIONTEXT here) Tj ET EMC'));
      const page = doc.findPage(0);
      const treeRoot = doc.addObject({ Type: 'StructTreeRoot' });
      const section = doc.addObject({ Type: 'StructElem', S: 'Sect', P: treeRoot, ActualText: '(SECTIONSUMMARY SECTIONTEXT here)', Alt: '(SECTIONALT)' });
      const para = doc.addObject({ Type: 'StructElem', S: 'P', P: section, Pg: page, K: 0 });
      section.put('K', [para]);
      treeRoot.put('K', section);
      treeRoot.put('ParentTree', { Nums: [0, [para]] });
      page.put('StructParents', 0);
      const root = doc.getTrailer().get('Root');
      root.put('MarkInfo', { Marked: true });
      root.put('StructTreeRoot', treeRoot);
    });
    expect(leaks(bytes, 'SECTIONSUMMARY')).toBe(true);
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    for (const word of ['SECTIONSUMMARY', 'SECTIONTEXT', 'SECTIONALT']) expect(leaks(out, word), word).toBe(false);
  });

  test('a save redone untagged still cleans the structure tree', () => {
    const doc = new PDFDocument(fixture('redact.pdf'));
    try {
      applyRemovals(doc, boxes().all, false);
      const out = savePdf(doc);
      for (const word of ['STRUCTREPLACEMENT', 'ALTREPLACEMENT', 'SECRETNUMBER']) expect(leaks(out, word), word).toBe(false);
      expect(decompressed(out)).not.toContain('/Artifact');
    } finally {
      doc.destroy();
    }
  });
});

describe('resources', () => {
  /** Two pages sharing resources with a form Fm1 (APFORMTEXT) and an unused Fm2. Page 1 holds `content1`, page 2 `content2`. */
  function twoPages(content1: string, content2: string, extra: (doc: PDFDocument, page: PDFObject) => void = () => {}): Uint8Array {
    return built((doc, helv) => {
      const form = (text: string) =>
        doc.addStream(`BT /F1 12 Tf 0 0 Td (${text}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: helv } } });
      const resources = { Font: { F1: helv }, XObject: { Fm1: form('APFORMTEXT'), Fm2: form('UNUSEDFORMTEXT') } };
      doc.insertPage(-1, doc.addPage(A4, 0, resources, content1));
      doc.insertPage(-1, doc.addPage(A4, 0, resources, content2));
      extra(doc, doc.findPage(0));
    });
  }
  const names = (doc: PDFDocument, index: number): string[] => {
    const list = doc.findPage(index).getInheritable('Resources').get('XObject');
    const out: string[] = [];
    if (list.isDictionary()) list.forEach((_v, k) => out.push(String(k)));
    return out.sort();
  };

  test('an unused form is dropped, a used one kept', () => {
    const bytes = twoPages('BT /F1 12 Tf 72 720 Td (COVERED) Tj ET', 'BT /F1 12 Tf 72 720 Td (Other) Tj ET q 1 0 0 1 72 600 cm /Fm1 Do Q');
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    withDoc(out, (doc) => {
      expect(names(doc, 0)).toEqual([]);
      expect(names(doc, 1)).toEqual(['Fm1']);
    });
    expect(leaks(out, 'UNUSEDFORMTEXT')).toBe(false);
    expect(leaks(out, 'APFORMTEXT')).toBe(true);
  });

  test('an appearance with no resources of its own keeps what it draws with', () => {
    // Page 2 has no box (MuPDF rewrites the resources of pages that have), and its widget's appearance uses the page's Fm1.
    const bytes = twoPages('BT /F1 12 Tf 72 720 Td (COVERED) Tj ET', 'BT /F1 12 Tf 72 720 Td (Other) Tj ET', (doc) => {
      const page = doc.findPage(1);
      const appearance = doc.addStream('q /Fm1 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 30] });
      const widget = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(F)', Rect: [300, 100, 400, 130], P: page, AP: { N: appearance } });
      page.put('Annots', [widget]);
      doc.getTrailer().get('Root').put('AcroForm', { Fields: [widget] });
    });
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    withDoc(out, (doc) => {
      expect(names(doc, 1)).toEqual(['Fm1']);
      expect(names(doc, 0)).toEqual([]);
    });
    expect(leaks(out, 'COVERED')).toBe(false);
  });

  test('a page whose content cannot be read keeps its resources whole', () => {
    const bytes = twoPages('BT /F1 12 Tf 72 720 Td (COVERED) Tj ET', 'BT /F1 12 Tf 72 720 Td (Other) Tj ET q /Fm1 Do Q (unterminated');
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    withDoc(out, (doc) => {
      expect(names(doc, 1)).toEqual(['Fm1', 'Fm2']);
      expect(names(doc, 0)).toEqual([]);
    });
    expect(leaks(out, 'COVERED')).toBe(false);
  });

  test('broken content on a redacted page is rewritten by MuPDF, so what is covered still goes and the save succeeds', () => {
    // A drawn form and the page both end inside a string; MuPDF's own parser drops what it can't read when it rewrites them.
    const bytes = built((doc, helv) => {
      const broken = doc.addStream('BT /F1 12 Tf 0 0 Td (HIDDENINFORM) Tj ET (oops', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: helv } } });
      const resources = { Font: { F1: helv }, XObject: { Fm9: broken } };
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'BT /F1 12 Tf 72 720 Td (COVERED) Tj ET q 1 0 0 1 72 100 cm /Fm9 Do Q (broken'));
    });
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'COVERED')).toBe(false);
    expect(leaks(out, 'HIDDENINFORM')).toBe(true);
  });
});

describe('page geometry', () => {
  test.each(['rotated.pdf', 'rotated-180.pdf'])('%s: the box removes the first word and is filled where it was drawn', (name) => {
    const raw = fixture(name);
    const twin = withDoc(raw, (doc) => pageChars(doc, 0));
    const word = twin.lines.map((l) => l.chars.join('')).join(' ').split(/\s+/)[0];
    const first = charsOf(twin, word);
    const b = box('w', first);
    const out = saved(name, [b]);
    withDoc(out, (doc) => expect(pageText(doc, 0)).not.toContain(word));
    expect(leaks(out, word)).toBe(false);
    near(rendered(out, 0).at(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)), [0, 0, 0]);
  });

  // The text of these fixtures is outside their cropped page box, so only the fill's place can be seen.
  test.each(['offset.pdf', 'offset-rotated.pdf', 'offset-rotated-90.pdf', 'rotated.pdf'])('%s: the fill is where the box was placed in view space', (name) => {
    const b = redactObject({ id: 'f', x: 20, y: 30, width: 60, height: 40 });
    const out = saved(name, [b, redactObject({ id: 'g', x: 100, y: 120, width: 30, height: 30, fill: '#FF0000' })]);
    const page = rendered(out, 0);
    near(page.at(50, 50), [0, 0, 0]);
    near(page.at(115, 135), [255, 0, 0]);
    near(page.at(90, 90), [255, 255, 255]);
  });
});

describe('annotations without a usable rectangle, and offset pages', () => {
  /** The view-space bounds of a user-space rectangle on page 1 of `bytes`, through MuPDF's page transform. */
  function viewBounds(bytes: Uint8Array, rect: [number, number, number, number]): { x0: number; y0: number; x1: number; y1: number } {
    return withDoc(bytes, (doc) => {
      const page = doc.loadPage(0);
      try {
        const [a, b, c, d, e, f] = page.getTransform();
        const xs: number[] = [];
        const ys: number[] = [];
        for (const [x, y] of [[rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]]]) {
          xs.push(a * x + c * y + e);
          ys.push(b * x + d * y + f);
        }
        return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      } finally {
        page.destroy();
      }
    });
  }

  /** One page whose page box is [100 50 400 300] turned `rotate`: text and a text widget (with a value) inside it, and the same again, away from the box. */
  function offsetPage(rotate: 0 | 90 | 180 | 270, extra: (doc: PDFDocument, page: PDFObject, helv: PDFObject) => PDFObject[] = () => []): Uint8Array {
    return built((doc, helv) => {
      const content = ['BT /F1 12 Tf 120 250 Td (OFFSETSECRET) Tj ET', 'BT /F1 12 Tf 120 90 Td (OUTSIDEKEEP) Tj ET'].join('\n');
      doc.insertPage(-1, doc.addPage([100, 50, 400, 300], rotate, { Font: { F1: helv } }, content));
      const page = doc.findPage(0);
      const appearance = (value: string) =>
        doc.addStream(`BT /Helv 12 Tf 2 4 Td (${value}) Tj ET`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 160, 22], Resources: { Font: { Helv: helv } } });
      const widget = (name: string, value: string, rect: number[]) =>
        doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: `(${name})`, V: `(${value})`, P: page, Rect: rect, AP: { N: appearance(value) } });
      const secret = widget('Secret', 'OFFSETWIDGETVALUE', [220, 240, 380, 262]);
      const keep = widget('Keep', 'KEEPWIDGETVALUE', [220, 80, 380, 102]);
      const more = extra(doc, page, helv);
      page.put('Annots', [secret, keep, ...more]);
      doc.getTrailer().get('Root').put('AcroForm', { Fields: [secret, keep] });
    });
  }

  test.each([0, 90] as const)('an offset crop box turned %i: the covered text and widget value go, the rest stays', (rotate) => {
    const raw = offsetPage(rotate);
    const twin = withDoc(raw, (doc) => pageChars(doc, 0));
    const text = charsOf(twin, 'OFFSETSECRET', 0, 12, 1);
    const widget = viewBounds(raw, [220, 240, 380, 262]);
    const b = box('offset', { x0: Math.min(text.x0, widget.x0), y0: Math.min(text.y0, widget.y0), x1: Math.max(text.x1, widget.x1), y1: Math.max(text.y1, widget.y1) });
    expect(leaks(raw, 'OFFSETWIDGETVALUE')).toBe(true);
    const out = saveWithObjects(raw, [b], new Map(), [], new Map());
    for (const word of ['OFFSETSECRET', 'OFFSETWIDGETVALUE']) expect(leaks(out, word), word).toBe(false);
    withDoc(out, (doc) => {
      expect(pageText(doc, 0)).not.toContain('OFFSETSECRET');
      expect(pageText(doc, 0)).toContain('OUTSIDEKEEP');
      const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
      expect(fields.length).toBe(1);
      expect(fields.get(0).resolve().get('V').asString()).toBe('KEEPWIDGETVALUE');
      expect(doc.findPage(0).get('Annots').length).toBe(1);
    });
    near(rendered(out, 0).at(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)), [0, 0, 0]);
  });

  test('an annotation with no usable rectangle on a page with a box goes with its field, one on a page without stays', () => {
    const raw = built((doc, helv) => {
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, 'BT /F1 12 Tf 72 720 Td (COVERED) Tj ET'));
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, 'BT /F1 12 Tf 72 720 Td (Other) Tj ET'));
      const annots = (page: PDFObject) => {
        const note = doc.addObject({ Type: 'Annot', Subtype: 'Text', Contents: '(NORECTNOTE)', P: page });
        const short = doc.addObject({ Type: 'Annot', Subtype: 'Text', Contents: '(SHORTRECTNOTE)', Rect: [1, 2, 3], P: page });
        const words = doc.addObject({ Type: 'Annot', Subtype: 'Text', Contents: '(TEXTRECTNOTE)', Rect: ['(a)', 1, 2, 3], P: page });
        const field = doc.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(NoRect)', V: '(NORECTFIELDVALUE)', P: page });
        return { list: [note, short, words, field], field };
      };
      const one = annots(doc.findPage(0));
      const two = annots(doc.findPage(1));
      doc.findPage(0).put('Annots', one.list);
      doc.findPage(1).put('Annots', two.list);
      doc.getTrailer().get('Root').put('AcroForm', { Fields: [one.field, two.field] });
    });
    // The box is nowhere near any of them (none can be placed).
    const out = saveWithObjects(raw, [redactObject({ id: 'far', x: 300, y: 400, width: 50, height: 20 })], new Map(), [], new Map());
    // Page 2 has no box: its copies are untouched, so each word is in the file once, from page 2 (twice would be page 1's).
    const content = decompressed(out);
    for (const word of ['NORECTNOTE', 'SHORTRECTNOTE', 'TEXTRECTNOTE', 'NORECTFIELDVALUE']) expect(content.split(word).length - 1, word).toBe(1);
    withDoc(out, (doc) => {
      const count = (i: number) => {
        const a = doc.findPage(i).get('Annots');
        return a.isArray() ? a.length : 0;
      };
      expect(count(0)).toBe(0);
      expect(count(1)).toBe(4);
      const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
      expect(fields.length).toBe(1);
    });
  });
});

describe('what still refers to removed fields and annotations keeps nothing of them', () => {
  /** One page with `content`, and the annotations `annots` makes (also given the page) as its /Annots. */
  function annotated(make: (doc: PDFDocument, page: PDFObject) => void): Uint8Array {
    return built((doc, helv) => {
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, 'BT /F1 12 Tf 72 400 Td (Keep) Tj ET'));
      make(doc, doc.findPage(0));
    });
  }
  const UNDER = [100, 715, 300, 735];
  const AWAY = [100, 100, 200, 120];

  test('a radio group and a choice field named by a submit action', () => {
    const raw = annotated((d, page) => {
      const radio = d.addObject({ FT: 'Btn', Ff: 49152, T: '(Gender)', V: '/RADIOCHOSENSECRET' });
      const w1 = d.addObject({ Type: 'Annot', Subtype: 'Widget', Parent: radio, P: page, Rect: UNDER, AS: '/RADIOCHOSENSECRET', MK: { CA: '(RADIOCAPTION)' }, AP: { N: { RADIOCHOSENSECRET: d.addStream('', {}), Off: d.addStream('', {}) } } });
      const w2 = d.addObject({ Type: 'Annot', Subtype: 'Widget', Parent: radio, P: page, Rect: [310, 715, 330, 735], AS: '/Off', AP: { N: { OTHERCHOICESECRET: d.addStream('', {}), Off: d.addStream('', {}) } } });
      radio.put('Kids', [w1, w2]);
      const ch = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Ch', T: '(Pick)', Opt: ['(OPTASECRET)', '(OPTBSECRET)'], I: [1], V: '(OPTBSECRET)', P: page, Rect: [100, 720, 200, 730] });
      const btn = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: '(Submit)', P: page, Rect: AWAY, A: { S: 'SubmitForm', F: { FS: 'URL', F: '(https://x.example)' }, Fields: [radio, ch] } });
      const reset = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: '(Reset)', P: page, Rect: [300, 100, 400, 120], A: { S: 'ResetForm', Fields: [ch] } });
      page.put('Annots', [w1, w2, ch, btn, reset]);
      d.getTrailer().get('Root').put('AcroForm', { Fields: [radio, ch, btn, reset] });
    });
    for (const word of ['RADIOCHOSENSECRET', 'OTHERCHOICESECRET', 'RADIOCAPTION', 'OPTASECRET', 'OPTBSECRET']) expect(leaks(raw, word), word).toBe(true);
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    for (const word of ['RADIOCHOSENSECRET', 'OTHERCHOICESECRET', 'RADIOCAPTION', 'OPTASECRET', 'OPTBSECRET', 'Gender', 'Pick']) expect(leaks(out, word), word).toBe(false);
    withDoc(out, (doc) => {
      expect(doc.findPage(0).get('Annots').length).toBe(2);
      const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields');
      expect(fields.length).toBe(2);
      // The submit action still lists the fields, which are now empty dictionaries.
      const listed = doc.findPage(0).get('Annots').get(0).resolve().get('A', 'Fields');
      for (let i = 0; i < listed.length; i++) {
        const f = listed.get(i).resolve();
        let keys = 0;
        if (f.isDictionary()) f.forEach(() => keys++);
        expect(keys).toBe(0);
      }
    });
  });

  test('a text field and an ink annotation named by hide actions', () => {
    const raw = annotated((d, page) => {
      const tx = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(Acct)', V: '(TXVALUESECRET)', MK: { CA: '(MKCAPTIONSECRET)' }, TU: '(TOOLTIPSECRET)', P: page, Rect: UNDER });
      const ink = d.addObject({ Type: 'Annot', Subtype: 'Ink', P: page, Rect: UNDER, InkList: [[100, 721.123456, 150, 731.987654]], Contents: '(INKNOTESECRET)' });
      const link = d.addObject({ Type: 'Annot', Subtype: 'Link', P: page, Rect: AWAY, A: { S: 'Hide', T: [tx, ink] } });
      page.put('Annots', [tx, ink, link]);
      d.getTrailer().get('Root').put('AcroForm', { Fields: [tx] });
    });
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    for (const word of ['TXVALUESECRET', 'MKCAPTIONSECRET', 'TOOLTIPSECRET', 'INKNOTESECRET', '721.12', '731.98', 'Acct']) expect(leaks(out, word), word).toBe(false);
    withDoc(out, (doc) => expect(doc.findPage(0).get('Annots').length).toBe(1));
  });

  test('a signature whose dictionary /Root /Perms names', () => {
    const raw = annotated((d, page) => {
      const sig = d.addObject({ Type: 'Sig', Filter: 'Adobe.PPKLite', Name: '(SIGNERNAMESECRET)', Reason: '(REASONSECRET)', Location: '(LOCATIONSECRET)', Contents: '<DEADBEEF>', ByteRange: [0, 0, 0, 0] });
      const w = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: '(Sig1)', V: sig, P: page, Rect: UNDER });
      page.put('Annots', [w]);
      d.getTrailer().get('Root').put('AcroForm', { Fields: [w], SigFlags: 3 });
      d.getTrailer().get('Root').put('Perms', { DocMDP: sig });
    });
    expect(leaks(raw, 'SIGNERNAMESECRET')).toBe(true);
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    for (const word of ['SIGNERNAMESECRET', 'REASONSECRET', 'LOCATIONSECRET']) expect(leaks(out, word), word).toBe(false);
    expect(decompressed(out)).not.toMatch(/DEADBEEF/i);
    withDoc(out, (doc) => expect(doc.getTrailer().get('Root', 'Perms').isNull()).toBe(true));
  });

  test('/Perms naming a signature that stays is kept', () => {
    const raw = annotated((d, page) => {
      const sig = d.addObject({ Type: 'Sig', Filter: 'Adobe.PPKLite', Name: '(KEPTSIGNER)', Contents: '<00>', ByteRange: [0, 0, 0, 0] });
      const w = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: '(Sig1)', V: sig, P: page, Rect: AWAY });
      page.put('Annots', [w]);
      d.getTrailer().get('Root').put('AcroForm', { Fields: [w], SigFlags: 3 });
      d.getTrailer().get('Root').put('Perms', { DocMDP: sig });
    });
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'KEPTSIGNER')).toBe(true);
    withDoc(out, (doc) => expect(doc.getTrailer().get('Root', 'Perms').isDictionary()).toBe(true));
  });
});

describe('patterns and soft masks under a box', () => {
  /** A tiling pattern whose tile shows `word` in blue, 60 by 20. */
  const pattern = (doc: PDFDocument, helv: PDFObject, word: string, resources?: PDFObject) =>
    doc.addStream(`0 0 1 rg 0 0 60 20 re f BT /F1 8 Tf 1 1 1 rg 2 6 Td (${word}) Tj ET`, {
      Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 60, 20], XStep: 60, YStep: 20, Resources: resources ?? { Font: { F1: helv } },
    });
  /** A soft mask graphics state whose group shows `word`. */
  const softMask = (doc: PDFDocument, helv: PDFObject, word: string) => {
    const group = doc.addStream(`BT /F1 40 Tf 1 1 1 rg 0 0 Td (${word}) Tj ET`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: { Font: { F1: helv } },
    });
    return doc.addObject({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: group } });
  };

  test('a tiling pattern that only filled what the box removed goes', () => {
    const raw = built((doc, helv) => {
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv }, Pattern: { P1: pattern(doc, helv, 'PATSECRET') } }, 'q /Pattern cs /P1 scn 100 715 200 20 re f Q BT /F1 12 Tf 72 400 Td (Keep) Tj ET'));
    });
    expect(leaks(raw, 'PATSECRET')).toBe(true);
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'PATSECRET')).toBe(false);
    withDoc(out, (doc) => expect(pageText(doc, 0)).toContain('Keep'));
  });

  test('a soft mask whose painting the box removed goes', () => {
    for (const fill of ['100 715 200 20 re f', '0 0 595 842 re f']) {
      const raw = built((doc, helv) => {
        doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv }, ExtGState: { GS1: softMask(doc, helv, 'SMASKSECRET') } }, `q /GS1 gs 0 0 1 rg ${fill} Q`));
      });
      expect(leaks(raw, 'SMASKSECRET')).toBe(true);
      expect(leaks(saveWithObjects(raw, [COVER], new Map(), [], new Map()), 'SMASKSECRET'), fill).toBe(false);
    }
  });

  test('a pattern and a soft mask that still paint elsewhere stay, and still draw', () => {
    // A known limit: what still paints keeps its whole tile or group, including what was under a box.
    const raw = built((doc, helv) => {
      const resources = { Font: { F1: helv }, Pattern: { P1: pattern(doc, helv, 'PATKEPT') }, ExtGState: { GS1: softMask(doc, helv, 'SMASKKEPT') } };
      doc.insertPage(-1, doc.addPage(A4, 0, resources, '/Pattern cs /P1 scn 100 715 200 20 re f 100 100 120 40 re f q /GS1 gs 1 0 0 rg 300 715 50 20 re f 300 300 50 50 re f Q'));
    });
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'PATKEPT')).toBe(true);
    expect(leaks(out, 'SMASKKEPT')).toBe(true);
    // The pattern's blue tile still fills the rectangle outside the box (view y = 842 - user y).
    near(rendered(out, 0).at(105, 842 - 105), [0, 0, 255], 8);
  });
});

describe('originals kept alive outside the redacted page', () => {
  const SECRET = 'SHAREDIMGSECRET'.repeat(20);
  /** One page drawing a grey image whose samples spell SECRET under COVER, from an indirect resource dictionary `extra` can share. */
  function shared(extra: (doc: PDFDocument, page: PDFObject, resources: PDFObject, helv: PDFObject) => void): Uint8Array {
    return built((doc, helv) => {
      const image = doc.addStream(new TextEncoder().encode(SECRET), { Type: 'XObject', Subtype: 'Image', Width: SECRET.length, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 });
      const resources = doc.addObject({ XObject: { Im1: image }, Font: { F1: helv } });
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'q 340 0 0 30 60 712 cm /Im1 Do Q'));
      extra(doc, doc.findPage(0), resources, helv);
    });
  }
  const check = (raw: Uint8Array) => {
    expect(leaks(raw, 'SHAREDIMGSECRET')).toBe(true);
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'SHAREDIMGSECRET')).toBe(false);
    return out;
  };

  test('the same dictionary as an annotation appearance\'s resources', () => {
    check(shared((d, page, res) => {
      const ap = d.addStream('0 0 1 rg 0 0 10 10 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10], Resources: res });
      page.put('Annots', [d.addObject({ Type: 'Annot', Subtype: 'Stamp', Rect: [500, 100, 510, 110], AP: { N: ap } })]);
    }));
  });

  test('the same dictionary as /AcroForm /DR', () => {
    const out = check(shared((d, _page, res) => d.getTrailer().get('Root').put('AcroForm', { Fields: [], DR: res })));
    withDoc(out, (doc) => {
      const dr = doc.getTrailer().get('Root', 'AcroForm', 'DR');
      expect(dr.get('XObject').isNull()).toBe(true);
      expect(dr.get('Font').isNull()).toBe(false);
    });
  });

  test('the same dictionary as a tiling pattern\'s resources, the pattern painting elsewhere', () => {
    const out = check(shared((d, page, res) => {
      const pat = d.addStream('0 0 1 rg 0 0 5 5 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: res });
      res.put('Pattern', { P1: pat });
      page.get('Contents').writeStream('q 340 0 0 30 60 712 cm /Im1 Do Q /Pattern cs /P1 scn 100 100 50 50 re f');
    }));
    near(rendered(out, 0).at(102, 842 - 102), [0, 0, 255], 8);
  });

  test('a page sharing the resources whose content cannot be read', () => {
    const raw = built((doc, helv) => {
      const form = doc.addStream('BT /F1 12 Tf 0 0 Td (NEIGHBOURSECRET) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: helv } } });
      const resources = doc.addObject({ Font: { F1: helv }, XObject: { Fm1: form } });
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'q 1 0 0 1 72 720 cm /Fm1 Do Q'));
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'BT /F1 12 Tf 72 720 Td (Other) Tj ET (unterminated'));
    });
    expect(leaks(raw, 'NEIGHBOURSECRET')).toBe(true);
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'NEIGHBOURSECRET')).toBe(false);
  });

  test('a form another readable page draws stays', () => {
    const raw = built((doc, helv) => {
      const form = doc.addStream('BT /F1 12 Tf 0 0 Td (SHAREDFORMTEXT) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50], Resources: { Font: { F1: helv } } });
      const resources = doc.addObject({ Font: { F1: helv }, XObject: { Fm1: form } });
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'q 1 0 0 1 72 720 cm /Fm1 Do Q'));
      doc.insertPage(-1, doc.addPage(A4, 0, resources, 'q 1 0 0 1 72 600 cm /Fm1 Do Q'));
    });
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    withDoc(out, (doc) => {
      expect(pageText(doc, 0)).not.toContain('SHAREDFORMTEXT');
      expect(pageText(doc, 1)).toContain('SHAREDFORMTEXT');
    });
  });

  test('a soft mask group with no resources of its own keeps what it draws with', () => {
    const raw = built((doc, helv) => {
      const form = doc.addStream('0 0 0 rg 0 0 200 200 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 200] });
      const group = doc.addStream('q /Fm1 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 595, 842], Group: { S: 'Transparency', CS: 'DeviceGray' } });
      const gs = doc.addObject({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: group } });
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, 'BT /F1 12 Tf 72 720 Td (COVERED) Tj ET'));
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv }, XObject: { Fm1: form }, ExtGState: { GS1: gs } }, 'q /GS1 gs 0 0 1 rg 0 0 300 300 re f Q'));
    });
    const out = saveWithObjects(raw, [COVER], new Map(), [], new Map());
    withDoc(out, (doc) => {
      const res = doc.findPage(1).get('Resources');
      expect(res.get('XObject', 'Fm1').isStream()).toBe(true);
      expect(res.get('ExtGState', 'GS1').isNull()).toBe(false);
    });
  });
});

describe('structure element titles', () => {
  test('an element tied to a page with a box loses its title, one elsewhere keeps it', () => {
    const bytes = built((doc, helv) => {
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, '/P <</MCID 0>> BDC BT /F1 12 Tf 72 720 Td (COVERED) Tj ET EMC'));
      doc.insertPage(-1, doc.addPage(A4, 0, { Font: { F1: helv } }, '/P <</MCID 0>> BDC BT /F1 12 Tf 72 720 Td (Other) Tj ET EMC'));
      const root = doc.addObject({ Type: 'StructTreeRoot' });
      const one = doc.addObject({ Type: 'StructElem', S: 'P', P: root, Pg: doc.findPage(0), T: '(TITLESECRET)', K: 0 });
      const two = doc.addObject({ Type: 'StructElem', S: 'P', P: root, Pg: doc.findPage(1), T: '(TITLEKEPT)', K: 0 });
      root.put('K', [one, two]);
      doc.getTrailer().get('Root').put('StructTreeRoot', root);
    });
    const out = saveWithObjects(bytes, [COVER], new Map(), [], new Map());
    expect(leaks(out, 'TITLESECRET')).toBe(false);
    expect(leaks(out, 'TITLEKEPT')).toBe(true);
  });
});
