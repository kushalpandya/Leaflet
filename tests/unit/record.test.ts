// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { PDFDocument, type PDFObject } from 'mupdf';
import { savePdf } from '../../src/engine/document';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response } from '../../src/engine/protocol';
import { stripPages } from '../../src/engine/record';
import type { DocInfo, OpenOutcome, PageObject, RenderedPage, TextObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { fixture, pageText } from './helpers';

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
  return value<Uint8Array>(handle({ id: 91, op: 'save', objects }));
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

const restore = (handle: Dispatcher, pages: number[]) => value(handle({ id: 92, op: 'restore', pages }));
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
