// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { expect, test, vi } from 'vitest';
import { PDFDocument, PDFObject } from 'mupdf';
import { savePdf } from '../../src/engine/document';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response, SaveResult } from '../../src/engine/protocol';
import { findRestorable, jpegSize, rawMax, RECORD_HEAD_MAX, RECORD_MAX_BYTES, RECORD_TAIL_MAX, stripPages } from '../../src/engine/record';
import type { DocInfo, OpenOutcome, PageObject, RenderedPage, RestoredImage, RestoreResult, TextObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { decodedPixels, decompressed, fixture, imageObject, inkObject, JPEG, JPEG_HASH, pageText, PNG, PNG_HASH, rampPngFixture, sendImages, lineObject, shapeObject, commentObject, markupObject, penObject } from './helpers';
import { sha256Hex } from '../../src/engine/sha256';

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

function save(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  loadFonts(handle, objects);
  if (objects.some((o) => o.type === 'image')) sendImages(handle);
  return value<SaveResult>(handle({ id: 91, op: 'save', objects })).bytes;
}

/** A dispatcher with `bytes` open (unlocked with `password` if given) and the document's info. */
function open(bytes: Uint8Array, password?: string): { handle: Dispatcher; info: DocInfo } {
  const handle = createDispatcher();
  const outcome = value<OpenOutcome>(handle({ id: 1, op: 'open', bytes }));
  if (password) {
    expect(outcome.status).toBe('needs-password');
    const info = value<DocInfo | null>(handle({ id: 2, op: 'unlock', password }));
    expect(info).not.toBeNull();
    return { handle, info: info! };
  }
  expect(outcome.status).toBe('ok');
  return { handle, info: (outcome as Extract<OpenOutcome, { status: 'ok' }>).info };
}

const restoreResult = (handle: Dispatcher, pages: number[]) => value<RestoreResult>(handle({ id: 92, op: 'restore', pages }));
/** The pictures of the pages restored. */
const restore = (handle: Dispatcher, pages: number[]): RestoredImage[] => restoreResult(handle, pages).pictures;
const render = (handle: Dispatcher, index: number) => value<RenderedPage>(handle({ id: 93, op: 'render', index, scale: 1 }));
const samePixels = (a: RenderedPage, b: RenderedPage) =>
  a.width === b.width && a.height === b.height && Buffer.from(a.data.buffer).equals(Buffer.from(b.data.buffer));

/** The text of one page of a saved file. */
function textOf(bytes: Uint8Array, index: number): string {
  const doc = new PDFDocument(bytes);
  try {
    return pageText(doc, index);
  } finally {
    doc.destroy();
  }
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

/** The file with `change` applied to its document, written out in full. */
function edited(bytes: Uint8Array, change: (doc: PDFDocument) => void): Uint8Array {
  const doc = new PDFDocument(bytes);
  try {
    change(doc);
    return savePdf(doc);
  } finally {
    doc.destroy();
  }
}

/** Like `edited`, but written without compressing again, so a filter the change sets stays. */
function editedAsIs(bytes: Uint8Array, change: (doc: PDFDocument) => void): Uint8Array {
  const doc = new PDFDocument(bytes);
  try {
    change(doc);
    const buf = doc.saveToBuffer('');
    try {
      return buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/** The record stream of a page, as JSON text. */
function recordStream(doc: PDFDocument, index: number): PDFObject {
  return doc.findPage(index).get('PieceInfo', 'Leaflet', 'Private');
}

function rewriteRecord(bytes: Uint8Array, index: number, change: (json: string) => string): Uint8Array {
  return edited(bytes, (doc) => {
    const stream = recordStream(doc, index);
    const buf = stream.readStream();
    try {
      stream.writeStream(new TextEncoder().encode(change(new TextDecoder().decode(buf.asUint8Array()))));
    } finally {
      buf.destroy();
    }
  });
}

/** Rewrites the record's JSON through `change`, which edits the parsed record in place. */
function patchRecord(bytes: Uint8Array, index: number, change: (record: any) => void): Uint8Array {
  return rewriteRecord(bytes, index, (json) => {
    const record = JSON.parse(json);
    change(record);
    return JSON.stringify(record);
  });
}

/** Names in a page's /Font dictionary. */
function fontNames(bytes: Uint8Array, index: number): string[] {
  const doc = new PDFDocument(bytes);
  try {
    const names: string[] = [];
    doc.findPage(index).getInheritable('Resources').get('Font').forEach((_, key) => names.push(String(key)));
    return names.sort();
  } finally {
    doc.destroy();
  }
}

/** How many pages carry a Leaflet record. */
function records(bytes: Uint8Array): number[] {
  const doc = new PDFDocument(bytes);
  try {
    const found: number[] = [];
    for (let i = 0; i < doc.countPages(); i++) if (!doc.findPage(i).get('PieceInfo', 'Leaflet').isNull()) found.push(i);
    return found;
  } finally {
    doc.destroy();
  }
}

/** Page `index`'s /Contents streams as MuPDF objects. */
function contentStreams(doc: PDFDocument, index: number): PDFObject[] {
  const streams: PDFObject[] = [];
  doc.findPage(index).get('Contents').forEach((s) => streams.push(s));
  return streams;
}

const ALPHA = box({ id: 'alpha', page: 0, x: 72, y: 72, text: 'Alpha box', style: { ...STYLE, underline: true } });
const BRAVO = box({ id: 'bravo', page: 1, x: 100, y: 200, width: 150, text: 'Bravo wraps over several words', color: '#1F4E8C' });

/** plain.pdf with a box on each page, saved. */
function savedPlain(): Uint8Array {
  return save(open(fixture('plain.pdf')).handle, [ALPHA, BRAVO]);
}

test('a saved page carries a record that restores its boxes', () => {
  const { info } = open(savedPlain());
  expect(info.restorable).toEqual([
    { page: 0, objects: [ALPHA] },
    { page: 1, objects: [BRAVO] },
  ]);
});

test('a file without a record has nothing to restore', () => {
  expect(open(fixture('plain.pdf')).info.restorable).toEqual([]);
});

test('restorable pages are found on rotated and offset pages', () => {
  for (const name of ['rotated.pdf', 'offset-rotated.pdf', 'offset-rotated-90.pdf', 'rotated-180.pdf', 'offset.pdf']) {
    const obj = box({ id: 'r', page: 0, x: 30, y: 40, text: 'Turned' });
    const { info } = open(save(open(fixture(name)).handle, [obj]));
    expect(info.restorable, name).toEqual([{ page: 0, objects: [obj] }]);
  }
});

test('a freshly added stream reads back the bytes it was given, and so does one saved and reopened', () => {
  const bytes = new TextEncoder().encode('q\nQ q 1 0 0 1 5 5 cm Q\n');
  const doc = new PDFDocument();
  try {
    const read = (s: PDFObject) => {
      const buf = s.readStream();
      try {
        return Array.from(buf.asUint8Array());
      } finally {
        buf.destroy();
      }
    };
    const stream = doc.addStream(bytes, {});
    expect(read(stream)).toEqual(Array.from(bytes));
    const page = doc.addPage([0, 0, 100, 100], 0, {}, '');
    doc.insertPage(-1, page);
    page.put('Contents', stream);
    const again = new PDFDocument(savePdf(doc));
    try {
      expect(read(again.findPage(0).get('Contents'))).toEqual(Array.from(bytes));
    } finally {
      again.destroy();
    }
  } finally {
    doc.destroy();
  }
});

test('stripping gives back the original page', () => {
  const saved = savedPlain();
  const { handle } = open(saved);
  restore(handle, [0, 1]);
  const original = open(fixture('plain.pdf')).handle;
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(true);
  expect(samePixels(render(handle, 1), render(original, 1))).toBe(true);

  const doc = new PDFDocument(saved);
  const plain = new PDFDocument(fixture('plain.pdf'));
  try {
    expect(pageText(doc, 0)).toContain('Alpha box');
    stripPages(doc, [0, 1]);
    expect(pageText(doc, 0)).toBe(pageText(plain, 0));
    expect(pageText(doc, 1)).toBe(pageText(plain, 1));
    expect(doc.findPage(0).get('PieceInfo').isNull()).toBe(true);
  } finally {
    doc.destroy();
    plain.destroy();
  }
});

test('saving again draws once and renders the same', () => {
  const a = savedPlain();
  const { handle: first } = open(a);
  const { handle } = open(a);
  restore(handle, [0, 1]);
  const b = save(handle, [ALPHA, BRAVO]);
  for (const [i, text] of ['Alpha box', 'Bravo'].entries()) expect(occurrences(textOf(b, i), text)).toBe(1);
  const reopened = open(b).handle;
  expect(samePixels(render(reopened, 0), render(first, 0))).toBe(true);
  expect(records(b)).toEqual([0, 1]);
  expect(fontNames(b, 0)).toEqual(fontNames(a, 0));
  expect(fontNames(b, 0).filter((n) => n.startsWith('Leaflet'))).toEqual(['Leaflet0']);
});

test('five open-save cycles leave one record and one set of fonts', () => {
  const first = savedPlain();
  let bytes = first;
  for (let i = 0; i < 5; i++) {
    const { handle, info } = open(bytes);
    restore(handle, info.restorable.map((r) => r.page));
    bytes = save(handle, info.restorable.flatMap((r) => r.objects));
  }
  expect(fontNames(bytes, 0)).toHaveLength(fontNames(first, 0).length);
  expect(fontNames(bytes, 1)).toHaveLength(fontNames(first, 1).length);
  expect(records(bytes)).toEqual([0, 1]);
  expect(occurrences(textOf(bytes, 0), 'Alpha box')).toBe(1);
  expect(open(bytes).info.restorable).toEqual([
    { page: 0, objects: [ALPHA] },
    { page: 1, objects: [BRAVO] },
  ]);
});

test('a changed page stays as it is, other pages restore', () => {
  const saved = savedPlain();
  const changes: Record<string, (doc: PDFDocument) => void> = {
    'a space appended to the last stream': (doc) => {
      const last = contentStreams(doc, 1).at(-1)!;
      const buf = last.readStream();
      try {
        last.writeStream(new Uint8Array([...buf.asUint8Array(), 32]));
      } finally {
        buf.destroy();
      }
    },
    'one merged stream': (doc) => {
      const parts: number[] = [];
      for (const s of contentStreams(doc, 1)) {
        const buf = s.readStream();
        try {
          parts.push(...buf.asUint8Array(), 10);
        } finally {
          buf.destroy();
        }
      }
      doc.findPage(1).put('Contents', doc.addStream(new Uint8Array(parts), {}));
    },
    'a rotation': (doc) => doc.findPage(1).put('Rotate', 90),
    'a different crop box': (doc) => doc.findPage(1).put('CropBox', [0, 0, 300, 300]),
  };
  for (const [what, change] of Object.entries(changes)) {
    const { info } = open(edited(saved, change));
    expect(info.restorable.map((r) => r.page), what).toEqual([0]);
  }
});

test('an unknown record version or object type leaves the page', () => {
  const one = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  expect(open(one).info.restorable).toHaveLength(1);
  expect(open(patchRecord(one, 0, (r) => (r.v = 2))).info.restorable).toEqual([]);
  expect(open(patchRecord(one, 0, (r) => (r.objects[0].type = 'image'))).info.restorable).toEqual([]);
});

test('bad records leave the page as it is', () => {
  const one = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  expect(open(one).info.restorable).toHaveLength(1);
  const bad: Record<string, Uint8Array> = {
    'not JSON': rewriteRecord(one, 0, () => 'this is not json'),
    'a position that is not a number': patchRecord(one, 0, (r) => (r.objects[0].x = NaN)),
    'an unknown font': patchRecord(one, 0, (r) => (r.objects[0].style.font = 'comic-sans')),
    'a size of 1000': patchRecord(one, 0, (r) => (r.objects[0].style.size = 1000)),
    'a font name that is not Leaflet\u2019s': patchRecord(one, 0, (r) => (r.fonts = ['F1'])),
    '2 MB of JSON': rewriteRecord(one, 0, (json) => json + ' '.repeat(2_000_000)),
    'a private entry that is a string': edited(one, (doc) => doc.findPage(0).get('PieceInfo', 'Leaflet').put('Private', doc.newString('x'))),
  };
  for (const [what, bytes] of Object.entries(bad)) {
    const { handle, info } = open(bytes);
    expect(info.restorable, what).toEqual([]);
    expect(render(handle, 0).width, what).toBeGreaterThan(0);
  }
});

test('a duplicated page restores with unique ids', () => {
  const second = box({ id: 'alpha-p3', page: 0, x: 72, y: 150, text: 'Second box' });
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA, second]);
  // Another app copies page 1 as a new last page: same streams, same record.
  const duplicated = edited(saved, (doc) => {
    const copy = doc.newDictionary();
    doc.findPage(0).forEach((v, k) => copy.put(k, v));
    doc.insertPage(-1, doc.addObject(copy));
  });
  const { handle, info } = open(duplicated);
  expect(info.restorable.map((r) => r.page)).toEqual([0, 2]);
  expect(info.restorable[0].objects.map((o) => o.id)).toEqual(['alpha', 'alpha-p3']);
  // 'alpha' is taken, so is 'alpha-p3', so the id gets a number.
  expect(info.restorable[1].objects.map((o) => o.id)).toEqual(['alpha-p3-2', 'alpha-p3-p3']);
  expect(info.restorable[1].objects.map((o) => o.page)).toEqual([2, 2]);

  restore(handle, [0, 2]);
  const again = save(handle, info.restorable.flatMap((r) => r.objects));
  for (const index of [0, 2]) {
    expect(occurrences(textOf(again, index), 'Alpha box'), `page ${index + 1}`).toBe(1);
    expect(occurrences(textOf(again, index), 'Second box'), `page ${index + 1}`).toBe(1);
  }
  expect(records(again)).toEqual([0, 2]);
});

test('objects sharing an id within one page restore with unique ids', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA, box({ id: 'alpha', page: 0, x: 72, y: 150, text: 'Twin box' })]);
  const { info } = open(saved);
  expect(info.restorable[0].objects.map((o) => o.id)).toEqual(['alpha', 'alpha-p1']);
  const twice = patchRecord(saved, 0, (r) => r.objects.push({ ...r.objects[0] }));
  const ids = open(twice).info.restorable[0].objects.map((o) => o.id);
  expect(ids).toEqual(['alpha', 'alpha-p1', 'alpha-p1-2']);
});

test('an incremental save by another app still restores', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  const doc = new PDFDocument(saved);
  let incremental: Uint8Array;
  try {
    const page = doc.loadPage(0);
    try {
      page.createAnnotation('Text').setRect([10, 10, 30, 30]);
    } finally {
      page.destroy();
    }
    const buf = doc.saveToBuffer('incremental');
    try {
      incremental = buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
  expect(incremental.length).toBeGreaterThan(saved.length);
  expect(open(incremental).info.restorable).toEqual([{ page: 0, objects: [ALPHA] }]);
});

test('records on pages not restored are removed on save', () => {
  const saved = savedPlain();
  const changed = edited(saved, (doc) => {
    const last = contentStreams(doc, 1).at(-1)!;
    const buf = last.readStream();
    try {
      last.writeStream(new Uint8Array([...buf.asUint8Array(), 32]));
    } finally {
      buf.destroy();
    }
  });
  const { handle, info } = open(changed);
  expect(info.restorable.map((r) => r.page)).toEqual([0]);
  restore(handle, [0]);
  const result = save(handle, [ALPHA]);
  expect(records(result)).toEqual([0]);
  expect(occurrences(textOf(result, 0), 'Alpha box')).toBe(1);
  // Page 2's old drawing is ordinary content now.
  expect(textOf(result, 1)).toContain('Bravo');
});

test('restorable pages are reported after unlock', () => {
  const doc = new PDFDocument(savedPlain());
  let encrypted: Uint8Array;
  try {
    const buf = doc.saveToBuffer('encrypt=aes-256,user-password=pw,owner-password=own');
    try {
      encrypted = buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
  const { handle, info } = open(encrypted, 'pw');
  expect(info.restorable).toEqual([
    { page: 0, objects: [ALPHA] },
    { page: 1, objects: [BRAVO] },
  ]);
  restore(handle, [0, 1]);
  const result = save(handle, [ALPHA, BRAVO]);
  expect(occurrences(textOf(result, 0), 'Alpha box')).toBe(1);
  expect(occurrences(textOf(result, 1), 'Bravo')).toBe(1);
});

test('restore is additive and idempotent', () => {
  const { handle } = open(savedPlain());
  restore(handle, [0]);
  restore(handle, [0]);
  restore(handle, [0, 1]);
  const original = open(fixture('plain.pdf')).handle;
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(true);
  expect(samePixels(render(handle, 1), render(original, 1))).toBe(true);
  const result = save(handle, [ALPHA, BRAVO]);
  expect(occurrences(textOf(result, 0), 'Alpha box')).toBe(1);
  expect(occurrences(textOf(result, 1), 'Bravo')).toBe(1);
});

const RAMP = rampPngFixture();
const RAMP_HASH = sha256Hex(RAMP);

/** An image of each kind and an ink object, with the bytes of the pictures. */
function pictures(): { objects: PageObject[]; files: Record<string, Uint8Array> } {
  return {
    objects: [
      imageObject({ id: 'png', image: PNG_HASH, x: 20, y: 20, width: 80, height: 40 }),
      imageObject({ id: 'jpeg', image: JPEG_HASH, x: 120, y: 20, width: 80, height: 40, rotation: 30 }),
      imageObject({ id: 'ramp', image: RAMP_HASH, x: 20, y: 120, width: 64, height: 32, signature: true }),
      inkObject({ id: 'pen', x: 20, y: 220 }),
    ],
    files: { [PNG_HASH]: PNG.slice(), [JPEG_HASH]: JPEG.slice(), [RAMP_HASH]: RAMP.slice() },
  };
}

function savedPictures(): Uint8Array {
  const { objects, files } = pictures();
  const { handle } = open(fixture('plain.pdf'));
  sendImages(handle, files);
  return save(handle, objects);
}

test('image objects round trip', () => {
  const { objects } = pictures();
  const { handle, info } = open(savedPictures());
  expect(info.restorable).toHaveLength(1);
  const [page] = info.restorable;
  expect(page.objects).toEqual(objects);
  // Opening reads no pixels: the pictures come with the restore.
  const restoredImages = restore(handle, [0]);
  expect(restoredImages.map((i) => i.hash).sort()).toEqual([JPEG_HASH, PNG_HASH, RAMP_HASH].sort());
  const byHash = new Map(restoredImages.map((i) => [i.hash, i]));
  // The JPEG comes back byte for byte.
  expect(byHash.get(JPEG_HASH)!.type).toBe('image/jpeg');
  expect(Buffer.from(byHash.get(JPEG_HASH)!.bytes).equals(Buffer.from(JPEG))).toBe(true);
  // PNGs come back as PNG with the same pixels, alpha included, still keyed by the recorded hash.
  const back = byHash.get(PNG_HASH)!;
  expect(back.type).toBe('image/png');
  expect(decodedPixels(back.bytes)).toEqual(decodedPixels(PNG));
  // With partly transparent pixels the file holds colour apart from alpha (unmultiplied, in 8 bits),
  // so a premultiplied sample can come back one off; alpha and size are exact.
  const ramp = decodedPixels(byHash.get(RAMP_HASH)!.bytes);
  const wanted = decodedPixels(RAMP);
  expect(byHash.get(RAMP_HASH)!.type).toBe('image/png');
  expect([ramp.width, ramp.height, ramp.n]).toEqual([wanted.width, wanted.height, wanted.n]);
  ramp.samples.forEach((v, i) => {
    if (i % 4 === 3) expect(v).toBe(wanted.samples[i]);
    else expect(Math.abs(v - wanted.samples[i])).toBeLessThanOrEqual(1);
  });
  expect(decodedPixels(byHash.get(PNG_HASH)!.bytes).n).toBe(4);
});

test('one hash used twice is read back once', () => {
  const first = open(fixture('plain.pdf')).handle;
  sendImages(first);
  const saved = save(first, [imageObject({ id: 'a' }), imageObject({ id: 'b', x: 200 })]);
  const { handle, info } = open(saved);
  expect(info.restorable[0].objects.map((o) => o.id)).toEqual(['a', 'b']);
  expect(restore(handle, [0]).map((i) => i.hash)).toEqual([JPEG_HASH]);
});

test('the record names each picture\'s XObject', () => {
  const doc = new PDFDocument(savedPictures());
  try {
    const stream = doc.findPage(0).get('PieceInfo', 'Leaflet', 'Private');
    const buf = stream.readStream();
    let record: { v: number; xobjects: Record<string, string> };
    try {
      record = JSON.parse(new TextDecoder().decode(buf.asUint8Array()));
    } finally {
      buf.destroy();
    }
    expect(record.v).toBe(1);
    expect(Object.keys(record.xobjects).sort()).toEqual(['jpeg', 'png', 'ramp']);
    expect(new Set(Object.values(record.xobjects)).size).toBe(3);
  } finally {
    doc.destroy();
  }
});

test('a record naming a missing or non-image XObject leaves the page as it is', () => {
  const saved = savedPictures();
  expect(open(saved).info.restorable).toHaveLength(1);
  const bad: Record<string, Uint8Array> = {
    'a name that is not on the page': patchRecord(saved, 0, (r) => (r.xobjects.png = 'LeafletImg9')),
    'a picture with no name': patchRecord(saved, 0, (r) => delete r.xobjects.jpeg),
    'a name that is not Leaflet\u2019s': patchRecord(saved, 0, (r) => (r.xobjects.png = 'Im0')),
    'an XObject that is a form': edited(saved, (doc) => {
      const x = doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1');
      x.put('Subtype', doc.newName('Form'));
    }),
    'an image larger than 2400 pixels': edited(saved, (doc) => {
      doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1').put('Width', doc.newInteger(2401));
    }),
    'an XObject entry that is not a stream': edited(saved, (doc) => {
      const resources = doc.findPage(0).getInheritable('Resources');
      resources.get('XObject').put('LeafletImg1', doc.newInteger(3));
    }),
  };
  for (const [what, bytes] of Object.entries(bad)) {
    const { handle, info } = open(bytes);
    expect(info.restorable, what).toEqual([]);
    expect(render(handle, 0).width, what).toBeGreaterThan(0);
  }
});

test('a record from before pictures (no xobjects) still restores its text', () => {
  const one = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  const old = patchRecord(one, 0, (r) => delete r.xobjects);
  expect(open(old).info.restorable).toEqual([{ page: 0, objects: [ALPHA] }]);
});

/** plain.pdf with an XObject of its own on page 1. */
function withOtherXObject(): Uint8Array {
  return edited(fixture('plain.pdf'), (doc) => {
    const page = doc.findPage(0);
    const resources = doc.newDictionary();
    page.getInheritable('Resources').resolve().forEach((v, k) => resources.put(k, v));
    const xobjects = doc.newDictionary();
    xobjects.put('Other', doc.addStream(new Uint8Array([0x20]), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] }));
    resources.put('XObject', xobjects);
    page.put('Resources', resources);
  });
}

function xobjectNames(doc: PDFDocument, index: number): string[] {
  const names: string[] = [];
  const x = doc.findPage(index).getInheritable('Resources').get('XObject');
  if (x.isDictionary()) x.forEach((_, k) => names.push(String(k)));
  return names.sort();
}

test('stripPages removes the drawn XObject names and nothing else\'s', () => {
  const { handle } = open(withOtherXObject());
  sendImages(handle);
  const saved = save(handle, [imageObject({ id: 'a' }), imageObject({ id: 'b', image: PNG_HASH, x: 200 }), imageObject({ id: 'c', page: 1 })]);
  const doc = new PDFDocument(saved);
  try {
    expect(xobjectNames(doc, 0)).toEqual(['LeafletImg1', 'LeafletImg2', 'Other']);
    expect(xobjectNames(doc, 1)).toEqual(['LeafletImg1']);
    stripPages(doc, [0, 1]);
    expect(xobjectNames(doc, 0)).toEqual(['Other']);
    expect(xobjectNames(doc, 1)).toEqual([]);
  } finally {
    doc.destroy();
  }
});

test('a restored page saves without its old picture', () => {
  const { handle } = open(savedPictures());
  restore(handle, [0]);
  const again = save(handle, []);
  expect(open(again).info.restorable).toEqual([]);
  expect(samePixels(render(handle, 0), render(open(fixture('plain.pdf')).handle, 0))).toBe(true);
  expect(decompressed(again)).not.toContain('LeafletImg');
});

test('restoring and saving again, twice over, brings the same objects and pictures back', () => {
  const { objects } = pictures();
  let bytes = savedPictures();
  const first = new Map<string, ReturnType<typeof decodedPixels>>();
  for (let cycle = 0; cycle < 3; cycle++) {
    const { handle, info } = open(bytes);
    const [page] = info.restorable;
    expect(page.objects).toEqual(objects);
    const got = restore(handle, [0]);
    expect(got.map((i) => i.hash).sort()).toEqual([JPEG_HASH, PNG_HASH, RAMP_HASH].sort());
    // What this cycle read back is what the first one did: nothing drifts from one save to the next.
    for (const image of got) {
      const pixels = decodedPixels(image.bytes);
      if (cycle === 0) first.set(image.hash, pixels);
      else expect(pixels, image.hash).toEqual(first.get(image.hash));
    }
    sendImages(handle, Object.fromEntries(got.map((i) => [i.hash, i.bytes])));
    bytes = save(handle, page.objects);
    expect(open(bytes).info.restorable).toHaveLength(1);
  }
});

/** A one-bit image mask stream 60,000 columns wide. */
function hugeMask(doc: PDFDocument): PDFObject {
  return doc.addStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image', Width: 60000, Height: 1, BitsPerComponent: 1, ImageMask: true });
}

/** `[/ICCBased <stream>]`, the stream a profile that is not a profile. */
function iccSpace(doc: PDFDocument, bytes = 16): PDFObject {
  const space = doc.newArray();
  space.push(doc.newName('ICCBased'));
  space.push(doc.addStream(new Uint8Array(bytes).map((_, i) => (i * 7919) % 251), { N: 3 }));
  return space;
}

test('hostile picture dictionaries leave the page as it is, and opening still succeeds', () => {
  const saved = savedPictures();
  // LeafletImg1 is the PNG (with a soft mask), LeafletImg2 the JPEG.
  const xobject = (doc: PDFDocument, name: string) => doc.findPage(0).getInheritable('Resources').get('XObject').get(name);
  const bad: Record<string, Uint8Array> = {
    'a soft mask larger than 2400 pixels': edited(saved, (doc) => xobject(doc, 'LeafletImg1').get('SMask').put('Width', doc.newInteger(5000))),
    'a soft mask with no size': edited(saved, (doc) => xobject(doc, 'LeafletImg1').get('SMask').delete('Height')),
    'a JPEG that is smaller than it says': edited(saved, (doc) => xobject(doc, 'LeafletImg2').put('Width', doc.newInteger(2400))),
    'a JPEG that is larger than it says': edited(saved, (doc) => xobject(doc, 'LeafletImg2').put('Width', doc.newInteger(20))),
    'a soft mask with a filter that carries its own size': edited(saved, (doc) =>
      xobject(doc, 'LeafletImg1').get('SMask').put('Filter', doc.newName('JPXDecode')),
    ),
    'a soft mask with a fax row of a million columns': edited(saved, (doc) => {
      const parms = doc.newDictionary();
      parms.put('Columns', doc.newInteger(1_000_000));
      xobject(doc, 'LeafletImg1').get('SMask').put('DecodeParms', parms);
    }),
    'a predictor with a row of a million columns': edited(saved, (doc) => {
      const parms = doc.newDictionary();
      parms.put('Predictor', doc.newInteger(15));
      parms.put('Columns', doc.newInteger(1_000_000));
      xobject(doc, 'LeafletImg1').put('DecodeParms', parms);
    }),
    // MuPDF reads these in place of the full keys (or when the full key is absent), so none is allowed.
    'an /F next to the /Filter': edited(saved, (doc) => xobject(doc, 'LeafletImg1').put('F', doc.newName('FlateDecode'))),
    'a /DP with a million columns': edited(saved, (doc) => {
      const parms = doc.newDictionary();
      parms.put('Columns', doc.newInteger(1_000_000));
      xobject(doc, 'LeafletImg1').put('DP', parms);
    }),
    'a /DP on a soft mask': edited(saved, (doc) => {
      const parms = doc.newDictionary();
      parms.put('Columns', doc.newInteger(1_000_000));
      xobject(doc, 'LeafletImg1').get('SMask').put('DP', parms);
    }),
    'a /CS': edited(saved, (doc) => xobject(doc, 'LeafletImg2').put('CS', doc.newName('DeviceRGB'))),
    // MuPDF decodes a /Mask stream at its own size when there is no /SMask.
    'a /Mask stream of 60000 columns on a JPEG': edited(saved, (doc) => xobject(doc, 'LeafletImg2').put('Mask', hugeMask(doc))),
    'a /Mask stream next to a soft mask': edited(saved, (doc) => xobject(doc, 'LeafletImg1').put('Mask', hugeMask(doc))),
    'a /Mask stream on a soft mask': edited(saved, (doc) => xobject(doc, 'LeafletImg1').get('SMask').put('Mask', hugeMask(doc))),
    'a colour key /Mask': edited(saved, (doc) => {
      const key = doc.newArray();
      for (const n of [0, 0, 0, 0, 0, 0]) key.push(doc.newInteger(n));
      xobject(doc, 'LeafletImg2').put('Mask', key);
    }),
    // An ICC profile is loaded with no bound of its own.
    'an ICCBased PNG': edited(saved, (doc) => xobject(doc, 'LeafletImg1').put('ColorSpace', iccSpace(doc))),
    'an ICCBased PNG with a profile of a megabyte': edited(saved, (doc) => xobject(doc, 'LeafletImg1').put('ColorSpace', iccSpace(doc, 1_000_000))),
    'an ICCBased JPEG': edited(saved, (doc) => xobject(doc, 'LeafletImg2').put('ColorSpace', iccSpace(doc))),
    'an ICCBased soft mask': edited(saved, (doc) => xobject(doc, 'LeafletImg1').get('SMask').put('ColorSpace', iccSpace(doc))),
    'a picture with no colour space': edited(saved, (doc) => xobject(doc, 'LeafletImg2').delete('ColorSpace')),
    'a soft mask with a soft mask of its own': edited(saved, (doc) => {
      const mask = xobject(doc, 'LeafletImg1').get('SMask');
      mask.put('SMask', mask);
    }),
    'a picture with three filters': edited(saved, (doc) => {
      const filters = doc.newArray();
      for (const f of ['FlateDecode', 'FlateDecode', 'FlateDecode']) filters.push(doc.newName(f));
      xobject(doc, 'LeafletImg1').put('Filter', filters);
    }),
    // The same profile bytes, so its hash matches MuPDF's, but stored under a filter MuPDF doesn't use.
    'MuPDF\u2019s own profile stored hex-encoded': editedAsIs(saved, (doc) => {
      const profile = xobject(doc, 'LeafletImg1').get('ColorSpace').get(1);
      const buf = profile.readStream();
      const hex = Array.from(buf.asUint8Array(), (b) => b.toString(16).padStart(2, '0')).join('') + '>';
      buf.destroy();
      profile.writeRawStream(new TextEncoder().encode(hex));
      profile.put('Filter', doc.newName('ASCIIHexDecode'));
    }),
    'a filter that carries its own size': edited(saved, (doc) => xobject(doc, 'LeafletImg1').put('Filter', doc.newName('JPXDecode'))),
    'a JPEG that is not a JPEG': edited(saved, (doc) => xobject(doc, 'LeafletImg2').writeRawStream(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))),
  };
  for (const [what, bytes] of Object.entries(bad)) {
    const { handle, info } = open(bytes);
    expect(info.restorable, what).toEqual([]);
    expect(render(handle, 0).width, what).toBeGreaterThan(0);
  }
});

test('jpegSize reads the frame header', () => {
  expect(jpegSize(JPEG)).toEqual({ width: 40, height: 20 });
  expect(jpegSize(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  expect(jpegSize(PNG)).toBeNull();
  expect(jpegSize(new Uint8Array())).toBeNull();
});

// Opening reads pictures' dictionaries and never their pixels, and a document may restore only so many.

const fakeHash = (n: number) => n.toString(16).padStart(64, '0');

/** The page's /XObject dictionary of `saved`'s first page. */
const xobjectsOf = (doc: PDFDocument) => doc.findPage(0).getInheritable('Resources').get('XObject');

test('a record naming one picture through thousands of image objects is not restorable, and opening stays quick', () => {
  const saved = savedPictures();
  const hostile = patchRecord(saved, 0, (r) => {
    const image = r.objects.find((o: any) => o.id === 'png');
    for (let n = 0; n < 3000; n++) {
      const id = `x${n}`;
      r.objects.push({ ...image, id, image: fakeHash(n + 1) });
      r.xobjects[id] = 'LeafletImg1';
    }
  });
  const started = performance.now();
  const { handle, info } = open(hostile);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(info.restorable).toEqual([]);
  expect(render(handle, 0).width).toBeGreaterThan(0);
});

test('one hash for two XObjects, or two hashes for one, is not restorable', () => {
  const saved = savedPictures();
  expect(open(saved).info.restorable).toHaveLength(1);
  const same = patchRecord(saved, 0, (r) => (r.objects.find((o: any) => o.id === 'jpeg').image = PNG_HASH));
  expect(open(same).info.restorable).toEqual([]);
  const twoNames = patchRecord(saved, 0, (r) => {
    // The jpeg object now names the PNG's XObject, with its own hash.
    r.xobjects.jpeg = r.xobjects.png;
  });
  expect(open(twoNames).info.restorable).toEqual([]);
});


test('a duplicated page decodes a shared picture once', () => {
  const saved = savedPictures();
  const twin = edited(saved, (doc) => {
    const copy = doc.newDictionary();
    doc.findPage(0).forEach((v, k) => copy.put(k, v));
    doc.insertPage(-1, doc.addObject(copy));
  });
  const { handle } = open(twin);
  const first = restore(handle, [0, 1]);
  expect(first.map((i) => i.hash).sort()).toEqual([JPEG_HASH, PNG_HASH, RAMP_HASH].sort());
  // Nothing is decoded again, by this call or a later one.
  expect(restore(handle, [0, 1])).toEqual([]);
});

/** Adds `count` image XObjects named `LeafletImg3...` of `side` by `side` raw grey samples to page 1, and image objects (fake hashes) for them to its record. */
function crowded(count: number, side: number, base: Uint8Array = savedPictures()): Uint8Array {
  return patchRecord(
    edited(base, (doc) => {
      const xobjects = xobjectsOf(doc);
      for (let n = 0; n < count; n++) {
        const image = doc.addStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image', Width: side, Height: side, BitsPerComponent: 8, ColorSpace: 'DeviceGray' });
        xobjects.put(`LeafletImg${n + 10}`, image);
      }
    }),
    0,
    (r) => {
      const image = r.objects.find((o: any) => o.id === 'png');
      for (let n = 0; n < count; n++) {
        r.objects.push({ ...image, id: `c${n}`, image: fakeHash(n + 1) });
        r.xobjects[`c${n}`] = `LeafletImg${n + 10}`;
      }
    },
  );
}

test('a page naming more than 64 distinct pictures is not restorable (3 of its own and 61 more are fine)', () => {
  expect(open(crowded(61, 4)).info.restorable).toHaveLength(1);
  expect(open(crowded(62, 4)).info.restorable).toEqual([]);
});

test('pictures past 64 megapixels in all are not restorable', () => {
  // The three real pictures are tiny; each crowded one is 2400 by 2400 (5.76 MP).
  expect(open(crowded(11, 2400)).info.restorable).toHaveLength(1); // 63.4 MP
  const { handle, info } = open(crowded(12, 2400)); // 69.1 MP
  expect(info.restorable).toEqual([]);
  expect(render(handle, 0).width).toBeGreaterThan(0);
});

test('the budget counts across pages: a later page that would pass it stays ordinary content', () => {
  // Two pages with 6 distinct 2400 by 2400 pictures each: 34.6 MP, then 69.1 MP in all.
  const crowdPage = (bytes: Uint8Array, index: number, first: number, count: number, side: number): Uint8Array => {
    const withPictures = edited(bytes, (doc) => {
      const page = doc.findPage(index);
      const resources = doc.newDictionary();
      page.getInheritable('Resources').resolve().forEach((v, k) => resources.put(k, v));
      const xobjects = doc.newDictionary();
      for (let n = 0; n < count; n++) {
        xobjects.put(`LeafletImg${n + 1}`, doc.addStream(new Uint8Array([n + first]), { Type: 'XObject', Subtype: 'Image', Width: side, Height: side, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }));
      }
      resources.put('XObject', xobjects);
      page.put('Resources', resources);
    });
    return patchRecord(withPictures, index, (r) => {
      const objects: any[] = [];
      for (let n = 0; n < count; n++) {
        const o = { ...imageObject({ id: `p${index}-${n}`, image: fakeHash(first + n + 1) }) } as any;
        delete o.page;
        objects.push(o);
        r.xobjects[o.id] = `LeafletImg${n + 1}`;
      }
      r.objects = objects;
    });
  };
  let bytes = save(open(fixture('plain.pdf')).handle, [ALPHA, BRAVO]);
  expect(open(bytes).info.restorable.map((r) => r.page)).toEqual([0, 1]);
  bytes = crowdPage(bytes, 0, 0, 6, 2400);
  expect(open(bytes).info.restorable.map((r) => r.page)).toEqual([0, 1]);
  bytes = crowdPage(bytes, 1, 6, 6, 2400);
  expect(open(bytes).info.restorable.map((r) => r.page)).toEqual([0]);
});

test('a picture that passes the checks but can\'t be read leaves only its page as ordinary content', () => {
  const { objects, files } = pictures();
  const first = open(fixture('plain.pdf')).handle;
  sendImages(first, files);
  const saved = save(first, [...objects, BRAVO]);
  // The PNG is damaged after the save in a way the dictionary checks don't look at (MuPDF itself
  // refuses to load an image of 7 bits per component, though the size, filter and colour space
  // are all as Leaflet wrote them).
  const damaged = editedAsIs(saved, (doc) => {
    const x = doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1');
    x.put('BitsPerComponent', doc.newInteger(7));
  });
  const { handle, info } = open(damaged);
  expect(info.restorable.map((r) => r.page)).toEqual([0, 1]);

  const result = restoreResult(handle, [0, 1]);
  expect(result.pages).toEqual([1]);
  // (Page 1 itself can't be drawn by MuPDF while the picture is damaged, restored or not.)
  expect(render(handle, 1).width).toBeGreaterThan(0);
  expect(result.pictures).toEqual([]);

  // Page 1's drawing is out, page 0's is still there as ordinary content, and a save keeps both as they are.
  const again = save(handle, []);
  expect(decompressed(again)).toContain('LeafletImg');
  expect(occurrences(textOf(again, 1), 'Bravo')).toBe(0);
  expect(records(again)).toEqual([]);
  // Asking again restores nothing more and still names only the page that was restored.
  expect(restoreResult(handle, [0, 1]).pages).toEqual([1]);
});

test('a damaged Flate stream still opens and restores: MuPDF pads what it can\'t inflate', () => {
  const { objects, files } = pictures();
  const first = open(fixture('plain.pdf')).handle;
  sendImages(first, files);
  const saved = save(first, [...objects, BRAVO]);
  const damaged = editedAsIs(saved, (doc) => {
    const x = doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1');
    x.writeRawStream(new Uint8Array([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
  });
  const { handle, info } = open(damaged);
  expect(info.restorable.map((r) => r.page)).toEqual([0, 1]);
  expect(restoreResult(handle, [0, 1]).pages).toEqual([0, 1]);
});

test('once the document\'s picture budget is used up, later pages\' pictures are not even looked at', () => {
  // Page 1 holds 64 distinct pictures (the 3 real ones and 61 more): the budget is full.
  const first = open(fixture('plain.pdf')).handle;
  sendImages(first, pictures().files);
  const base = save(first, [...pictures().objects, BRAVO]);
  const full = crowded(61, 4, base);
  // Page 2 gets a record with one more picture of its own.
  const late = patchRecord(
    edited(full, (doc) => {
      const page = doc.findPage(1);
      const resources = doc.newDictionary();
      page.getInheritable('Resources').resolve().forEach((v, k) => resources.put(k, v));
      const xobjects = doc.newDictionary();
      xobjects.put('LeafletImg1', doc.addStream(new Uint8Array([0]), { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, BitsPerComponent: 8, ColorSpace: 'DeviceGray' }));
      resources.put('XObject', xobjects);
      page.put('Resources', resources);
    }),
    1,
    (r) => {
      const o = { ...imageObject({ id: 'late', image: fakeHash(999) }) } as any;
      delete o.page;
      r.objects.push(o);
      r.xobjects.late = 'LeafletImg1';
    },
  );
  const doc = new PDFDocument(late);
  try {
    const checked = new Map<number, number | null>();
    const found = findRestorable(doc, checked);
    expect(found.map((r) => r.page)).toEqual([0]);
    // Only page 1's 64 pictures were looked at; page 2's was left alone.
    expect(checked.size).toBe(64);
  } finally {
    doc.destroy();
  }
  // Without the full page before it, that picture is looked at and the page restores.
  const alone = new PDFDocument(late);
  try {
    alone.findPage(0).delete('PieceInfo');
    const checked = new Map<number, number | null>();
    expect(findRestorable(alone, checked).map((r) => r.page)).toEqual([1]);
    expect(checked.size).toBe(1);
  } finally {
    alone.destroy();
  }
});

test('shapes and lines restore as saved, and stripping takes their drawing out', () => {
  const objects: PageObject[] = [
    shapeObject({ id: 'box', kind: 'rectangle', rotation: 30, fill: '#1F4E8C' }),
    shapeObject({ id: 'oval', kind: 'ellipse', x: 200, y: 300, thickness: 5 }),
    shapeObject({ id: 'tri', kind: 'triangle', x: 200, y: 400, rotation: 200.5 }),
    lineObject({ id: 'rule' }),
    lineObject({ id: 'arrow', arrow: true, x1: 100, y1: 500, x2: 300, y2: 450, thickness: 3.5 }),
    ALPHA,
  ];
  const saved = save(open(fixture('plain.pdf')).handle, objects.map((o) => ({ ...o, page: 0 })));
  const { handle, info } = open(saved);
  expect(info.restorable).toEqual([{ page: 0, objects: objects.map((o) => ({ ...o, page: 0 })) }]);

  const original = open(fixture('plain.pdf')).handle;
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(false);
  restore(handle, [0]);
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(true);
  // Saved again with the same objects, each is drawn once.
  const again = decompressed(save(handle, info.restorable[0].objects));
  for (const o of objects) expect(occurrences(again, `/Leaflet <</Id (${o.id})>> BDC`)).toBe(1);
  // Only the three shapes set a mitre limit (the two lines don't), once each.
  expect(occurrences(again, '\n4 M\n')).toBe(3);

  const doc = new PDFDocument(saved);
  try {
    stripPages(doc, [0]);
    expect(doc.findPage(0).get('PieceInfo').isNull()).toBe(true);
    expect(decompressed(savePdf(doc))).not.toContain('/Leaflet <<');
  } finally {
    doc.destroy();
  }
});

const ANNOTATIONS = (): PageObject[] => [
  penObject({ id: 'pn', rotation: 20 }),
  penObject({ id: 'hl', highlighter: true, thickness: 12, color: '#A8E6A1', x: 200, y: 200 }),
  markupObject({ id: 'mk', kind: 'underline', color: '#B3261E' }),
  markupObject({ id: 'mh' }),
  commentObject({ id: 'cm', x: 300, y: 400, tailX: 250, tailY: 500 }),
];

test('pens, markup and comments restore as saved, and stripping takes their drawing and graphics state out', () => {
  const objects = ANNOTATIONS();
  const saved = save(open(fixture('plain.pdf')).handle, objects);
  const { handle, info } = open(saved);
  expect(info.restorable).toEqual([{ page: 0, objects }]);

  const doc = new PDFDocument(saved);
  try {
    const record = JSON.parse(new TextDecoder().decode(recordStream(doc, 0).readStream().asUint8Array()));
    expect(record.gstates).toEqual(['LeafletGS1']);
    expect(record.v).toBe(1);
    expect(doc.findPage(0).getInheritable('Resources').get('ExtGState').get('LeafletGS1').isNull()).toBe(false);
  } finally {
    doc.destroy();
  }

  const original = open(fixture('plain.pdf')).handle;
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(false);
  restore(handle, [0]);
  expect(samePixels(render(handle, 0), render(original, 0))).toBe(true);
  // Saved again, each is drawn once and the state is named once.
  const again = decompressed(save(handle, info.restorable[0].objects));
  for (const o of objects) expect(occurrences(again, `/Leaflet <</Id (${o.id})>> BDC`)).toBe(1);
  expect(occurrences(again, '/LeafletGS1 gs')).toBe(2);

  const stripped = new PDFDocument(saved);
  try {
    stripPages(stripped, [0]);
    expect(stripped.findPage(0).get('PieceInfo').isNull()).toBe(true);
    // Nothing else was in the dictionary, so the key goes.
    expect(stripped.findPage(0).getInheritable('Resources').get('ExtGState').isNull()).toBe(true);
    expect(decompressed(savePdf(stripped))).not.toContain('LeafletGS');
  } finally {
    stripped.destroy();
  }
});

test('stripping leaves a graphics state that is not Leaflet\'s, and a copy shared by another page', () => {
  const base = edited(fixture('plain.pdf'), (doc) => {
    doc.findPage(0).get('Resources').put('ExtGState', doc.addObject({ Foo: doc.addObject({ Type: 'ExtGState', CA: 0.5 }) }));
  });
  const saved = save(open(base).handle, [penObject({ id: 'hl', highlighter: true, thickness: 12 })]);
  const doc = new PDFDocument(saved);
  try {
    const names = (index: number) => {
      const found: string[] = [];
      const d = doc.findPage(index).getInheritable('Resources').get('ExtGState');
      if (!d.isNull()) d.forEach((_, k) => found.push(String(k)));
      return found.sort();
    };
    expect(names(0)).toEqual(['Foo', 'LeafletGS1']);
    // Page 2 has no drawing, so its (shared) dictionary was never touched.
    expect(names(1)).toEqual(['Foo']);
    stripPages(doc, [0]);
    expect(names(0)).toEqual(['Foo']);
    expect(names(1)).toEqual(['Foo']);
  } finally {
    doc.destroy();
  }
});

test('a record naming a graphics state that is not Leaflet\'s leaves the page as it is', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [penObject({ id: 'hl', highlighter: true, thickness: 12 })]);
  expect(open(saved).info.restorable.map((r) => r.page)).toEqual([0]);
  for (const gstates of [['Foo'], ['LeafletGS'], ['LeafletGS1', 'Gs2'], 'LeafletGS1', [1]]) {
    const bad = patchRecord(saved, 0, (r) => {
      r.gstates = gstates;
    });
    expect(open(bad).info.restorable, JSON.stringify(gstates)).toEqual([]);
  }
});

test('a record from before graphics states (no gstates) still restores', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [penObject({ id: 'pn' }), commentObject()]);
  const old = patchRecord(saved, 0, (r) => {
    expect(r.gstates).toEqual([]);
    delete r.gstates;
  });
  const { info } = open(old);
  expect(info.restorable.map((r) => r.page)).toEqual([0]);
  expect(info.restorable[0].objects.map((o) => o.id)).toEqual(['pn', 'cm1']);
});

test('a comment, pen or markup that breaks the rules leaves the page as it is', () => {
  const saved = save(open(fixture('plain.pdf')).handle, ANNOTATIONS());
  for (const change of [
    (o: any[]) => (o[0].strokes = []),
    (o: any[]) => (o[2].quads = []),
    (o: any[]) => (o[4].width = 5),
    (o: any[]) => (o[3].kind = 'wavy'),
  ]) {
    const bad = patchRecord(saved, 0, (r) => change(r.objects));
    expect(open(bad).info.restorable).toEqual([]);
  }
});

test('a record that holds a box is not restorable', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [box({ page: 0, x: 40, y: 50, text: 'Kept' })]);
  expect(open(saved).info.restorable).toHaveLength(1);
  const withBox = patchRecord(saved, 0, (r) => r.objects.push({ id: 'rd1', type: 'redact', kind: 'redact', x: 10, y: 10, width: 50, height: 20, fill: '#000000' }));
  expect(open(withBox).info.restorable).toEqual([]);
  const whiteout = patchRecord(saved, 0, (r) => r.objects.unshift({ id: 'rd2', type: 'redact', kind: 'whiteout', x: 10, y: 10, width: 50, height: 20, fill: '#FFFFFF' }));
  expect(open(whiteout).info.restorable).toEqual([]);
});

test('a flattened form saved with a text box reopens with the text box restorable', () => {
  const { handle } = open(fixture('form.pdf'));
  const fields = [{ id: 'field:name', type: 'field' as const, name: 'name', value: 'Flat' }];
  const objects = [box({ page: 0, x: 72, y: 300, text: 'Typed over the form' })];
  loadFonts(handle, objects);
  const bytes = value<SaveResult>(handle({ id: 95, op: 'save', objects, fields, flatten: true })).bytes;
  const doc = new PDFDocument(bytes);
  try {
    expect(doc.getTrailer().get('Root', 'AcroForm').isNull()).toBe(true);
    expect(findRestorable(doc)).toEqual([{ page: 0, objects: [expect.objectContaining({ id: 'b1', text: 'Typed over the form' })] }]);
  } finally {
    doc.destroy();
  }
});

const KILOBYTE = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7919 + (i >> 3) * 31) % 251));

// A forged stream is measured before MuPDF decodes it: a flate bomb, a filter Leaflet never writes, a stream over its cap.

/**
 * About 0.6 MB (under any raw cap) that inflate to 90 MB, over every cap: a random kilobyte
 * repeated. A perfect zero bomb (1000 to 1) is caught by MuPDF's own ratio check once a file is
 * reopened; this one is under that ratio, so MuPDF would decode all of it. Built when first used.
 */
let bomb: Uint8Array | null = null;
const bombData = (): Uint8Array => (bomb ??= new Uint8Array(deflateSync(Buffer.concat(Array.from({ length: 90_000 }, () => KILOBYTE)), { level: 9 })));

/** Reads of any stream through MuPDF's decoder, recorded by size, while `run` goes. */
function decodedSizes<T>(run: () => T): { result: T; sizes: number[] } {
  const original = PDFObject.prototype.readStream;
  const sizes: number[] = [];
  const spy = vi.spyOn(PDFObject.prototype, 'readStream').mockImplementation(function (this: PDFObject) {
    const buf = original.call(this);
    sizes.push(buf.getLength());
    return buf;
  });
  try {
    return { result: run(), sizes };
  } finally {
    spy.mockRestore();
  }
}

/** `saved` with `change`'s stream-making replacement written out as it is (no compressing again). */
function withStream(saved: Uint8Array, data: Uint8Array, dict: Record<string, unknown>, put: (doc: PDFDocument, stream: PDFObject) => void): Uint8Array {
  return editedAsIs(saved, (doc) => put(doc, doc.addRawStream(data, dict)));
}

const replaceRecord = (doc: PDFDocument, stream: PDFObject) => doc.findPage(0).get('PieceInfo', 'Leaflet').put('Private', stream);
const replaceLast = (doc: PDFDocument, stream: PDFObject) => {
  const contents = doc.findPage(0).get('Contents');
  contents.put(contents.length - 1, stream);
};
const replaceFirst = (doc: PDFDocument, stream: PDFObject) => doc.findPage(0).get('Contents').put(0, stream);

test('a record, or a content stream, that is a flate bomb is not restorable and is never decoded', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  expect(open(saved).info.restorable).toHaveLength(1);
  const bombs: Record<string, Uint8Array> = {
    'a record': withStream(saved, bombData(), { Filter: 'FlateDecode' }, replaceRecord),
    'the last content stream': withStream(saved, bombData(), { Filter: 'FlateDecode' }, replaceLast),
    'the first content stream': withStream(saved, bombData(), { Filter: 'FlateDecode' }, replaceFirst),
    'a one-element filter array': withStream(saved, bombData(), { Filter: ['FlateDecode'] }, replaceRecord),
  };
  for (const [what, bytes] of Object.entries(bombs)) {
    const doc = new PDFDocument(bytes);
    try {
      const started = performance.now();
      const { result, sizes } = decodedSizes(() => findRestorable(doc));
      expect(result, what).toEqual([]);
      expect(performance.now() - started, what).toBeLessThan(2000);
      // Nothing near the bomb's 90 MB was ever handed to MuPDF's decoder.
      expect(Math.max(0, ...sizes), what).toBeLessThan(10_000_000);
    } finally {
      doc.destroy();
    }
    const { handle, info } = open(bytes);
    expect(info.restorable, what).toEqual([]);
    expect(render(handle, 0).width, what).toBeGreaterThan(0);
  }
});

/** The decoded bytes of the stream `pick` finds. */
function bytesOf(doc: PDFDocument, pick: (doc: PDFDocument) => PDFObject): Uint8Array {
  const buf = pick(doc).readStream();
  try {
    return buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

const recordOf = (doc: PDFDocument) => recordStream(doc, 0);
const lastOf = (doc: PDFDocument) => contentStreams(doc, 0).at(-1)!;
const firstOf = (doc: PDFDocument) => contentStreams(doc, 0)[0];

test('a record or content stream with a filter Leaflet never writes is not restorable', () => {
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  const cases: [string, (doc: PDFDocument) => PDFObject, (doc: PDFDocument, s: PDFObject) => void][] = [
    ['the record', recordOf, replaceRecord],
    ['the last content stream', lastOf, replaceLast],
    ['the first content stream', firstOf, replaceFirst],
  ];
  for (const [what, pick, put] of cases) {
    // Control: the same bytes, deflated and swapped in, still restore.
    const flate = editedAsIs(saved, (doc) => put(doc, doc.addRawStream(deflateSync(bytesOf(doc, pick)), { Filter: 'FlateDecode' })));
    expect(open(flate).info.restorable, `${what} (flate)`).toHaveLength(1);
    // The same bytes as ASCII hex decode to the same content, but are not a filter Leaflet writes.
    const hex = editedAsIs(saved, (doc) => put(doc, doc.addRawStream(Buffer.from(Buffer.from(bytesOf(doc, pick)).toString('hex') + '>'), { Filter: 'ASCIIHexDecode' })));
    expect(open(hex).info.restorable, `${what} (hex)`).toEqual([]);
    // A filter chain is refused as well.
    const chain = editedAsIs(saved, (doc) =>
      put(doc, doc.addRawStream(Buffer.from(Buffer.from(deflateSync(bytesOf(doc, pick))).toString('hex') + '>'), { Filter: ['ASCIIHexDecode', 'FlateDecode'] })),
    );
    expect(open(chain).info.restorable, `${what} (chain)`).toEqual([]);
  }
  // Parameters on the Flate filter, and the abbreviated /F, are refused too.
  const withParms = editedAsIs(saved, (doc) => {
    const parms = doc.newDictionary();
    parms.put('Predictor', doc.newInteger(1));
    recordStream(doc, 0).put('DecodeParms', parms);
  });
  expect(open(withParms).info.restorable).toEqual([]);
  const abbreviated = editedAsIs(saved, (doc) => recordStream(doc, 0).put('F', doc.newName('FlateDecode')));
  expect(open(abbreviated).info.restorable).toEqual([]);
});

test('a stream over its cap is not restorable, raw or inflated, and is never handed to MuPDF to decode', () => {
  expect([RECORD_MAX_BYTES, RECORD_HEAD_MAX, RECORD_TAIL_MAX]).toEqual([1_000_000, 1_000_000, 64_000_000]);
  expect(rawMax(1_000_000)).toBe(1_000_000 + 1000 + 1024);
  const saved = save(open(fixture('plain.pdf')).handle, [ALPHA]);
  const looked = (bytes: Uint8Array) => {
    const doc = new PDFDocument(bytes);
    try {
      return decodedSizes(() => findRestorable(doc));
    } finally {
      doc.destroy();
    }
  };
  // 1.5 MB of noise, stored as it is (no filter): over the head cap raw.
  const noise = new Uint8Array(1_500_000).map((_, i) => (i * 2654435761) >>> 24);
  let seen = looked(withStream(saved, noise, {}, replaceFirst));
  expect(seen.result).toEqual([]);
  expect(Math.max(0, ...seen.sizes)).toBeLessThanOrEqual(1_000_000);
  // 1.5 MB of zeros deflated is small raw but over the head cap inflated.
  const zeros = new Uint8Array(deflateSync(Buffer.alloc(1_500_000)));
  expect(zeros.length).toBeLessThan(rawMax(1_000_000));
  seen = looked(withStream(saved, zeros, { Filter: 'FlateDecode' }, replaceFirst));
  expect(seen.result).toEqual([]);
  expect(Math.max(0, ...seen.sizes)).toBeLessThanOrEqual(1_000_000);
  // A record just over its cap is ignored, as before, and not decoded either.
  seen = looked(rewriteRecord(saved, 0, (json) => json + ' '.repeat(RECORD_MAX_BYTES)));
  expect(seen.result).toEqual([]);
  expect(Math.max(0, ...seen.sizes)).toBeLessThanOrEqual(1_000_000);
  // Control: the page's own first stream, deflated and swapped in, still restores (the refusals above are the cap's alone).
  const own = editedAsIs(saved, (doc) => replaceFirst(doc, doc.addRawStream(deflateSync(bytesOf(doc, firstOf)), { Filter: 'FlateDecode' })));
  expect(looked(own).result).toHaveLength(1);
});
