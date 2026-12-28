// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { PDFDocument } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response, SaveResult } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject, RenderedPage, RestoreResult } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import { fixture, imageObject, PNG, PNG_HASH, pageText, redPage, sendImages } from './helpers';

// Stripping page 2 (index 1) fails, as it would if MuPDF threw halfway through a document.
vi.mock('../../src/engine/record', async (original) => {
  const actual = await original<typeof import('../../src/engine/record')>();
  return {
    ...actual,
    stripPages: (doc: PDFDocument, pages: number[]) => {
      if (pages.includes(1) && failing.on) throw new Error('strip failed');
      actual.stripPages(doc, pages);
    },
  };
});
const failing = vi.hoisted(() => ({ on: false }));

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false } as const;

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

function boxOn(page: number, id: string, text: string): PageObject {
  return { id, type: 'text', page, x: 72, y: 72, width: null, text, style: STYLE, color: '#2A1E17' };
}

function saveWith(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
  value(handle({ id: 90, op: 'fonts', files }));
  return value<SaveResult>(handle({ id: 91, op: 'save', objects })).bytes;
}

test('pages stripped before a restore fails are still stripped by later saves', () => {
  const objects = [boxOn(0, 'one', 'First words'), boxOn(1, 'two', 'Second words')];
  const first = createDispatcher();
  first({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  const saved = saveWith(first, objects);

  const handle = createDispatcher();
  const { info } = value<Extract<OpenOutcome, { status: 'ok' }>>(handle({ id: 1, op: 'open', bytes: saved }));
  expect((info as DocInfo).restorable.map((r) => r.page)).toEqual([0, 1]);

  failing.on = true;
  try {
    expect(handle({ id: 2, op: 'restore', pages: [0, 1] }).response).toMatchObject({ ok: false, error: 'strip failed' });
  } finally {
    failing.on = false;
  }

  // Page 1 was stripped from the open document; the save must strip it too, or it would draw twice.
  const result = saveWith(handle, [objects[0]]);
  const doc = new PDFDocument(result);
  try {
    expect(pageText(doc, 0).split('First words').length - 1).toBe(1);
  } finally {
    doc.destroy();
  }
});

/** How many image XObjects (colour images and soft masks alike) the file has, and how many have a soft mask. */
function imageObjects(bytes: Uint8Array): { images: number; masked: number } {
  const doc = new PDFDocument(bytes);
  try {
    let images = 0;
    let masked = 0;
    for (let n = 1; n < doc.countObjects(); n++) {
      const o = doc.newIndirect(n).resolve();
      if (!o.isDictionary()) continue;
      const subtype = o.get('Subtype');
      if (!subtype.isName() || subtype.asName() !== 'Image') continue;
      images++;
      if (!o.get('SMask').isNull()) masked++;
    }
    return { images, masked };
  } finally {
    doc.destroy();
  }
}

test('a restored image saves once with its transparency', () => {
  const objects: PageObject[] = [imageObject({ image: PNG_HASH, x: 0, y: 0, width: 200, height: 100 })];
  const first = createDispatcher();
  first({ id: 1, op: 'open', bytes: redPage() });
  sendImages(first, { [PNG_HASH]: PNG.slice() });
  const saved = value<SaveResult>(first({ id: 2, op: 'save', objects })).bytes;
  expect(imageObjects(saved)).toEqual({ images: 2, masked: 1 }); // the colours and their soft mask

  // A fresh worker: it has no bytes but those the page gives back.
  const handle = createDispatcher();
  const { info } = value<Extract<OpenOutcome, { status: 'ok' }>>(handle({ id: 1, op: 'open', bytes: saved }));
  const [page] = (info as DocInfo).restorable;
  expect(page.objects).toEqual(objects);
  const { pages: restoredPages, pictures } = value<RestoreResult>(handle({ id: 2, op: 'restore', pages: [0] }));
  expect(restoredPages).toEqual([0]);
  expect(pictures.map((i) => i.hash)).toEqual([PNG_HASH]);
  sendImages(handle, Object.fromEntries(pictures.map((i) => [i.hash, i.bytes])));
  const again = value<SaveResult>(handle({ id: 3, op: 'save', objects: page.objects })).bytes;

  expect(imageObjects(again)).toEqual({ images: 2, masked: 1 });
  expect(Math.abs(again.length - saved.length) / saved.length).toBeLessThan(0.05);
  const draw = (bytes: Uint8Array): RenderedPage => {
    const d = createDispatcher();
    d({ id: 1, op: 'open', bytes });
    return value<RenderedPage>(d({ id: 2, op: 'render', index: 0, scale: 1 }));
  };
  const [a, b] = [draw(saved), draw(again)];
  expect(Buffer.from(a.data.buffer).equals(Buffer.from(b.data.buffer))).toBe(true);
  // The transparent half still shows the red page through it.
  const at = (r: RenderedPage, x: number, y: number) => Array.from(r.data.subarray((y * r.width + x) * 4, (y * r.width + x) * 4 + 3));
  expect(at(b, 50, 50)).toEqual([0, 0, 255]);
  expect(at(b, 150, 50)).toEqual([255, 0, 0]);
});
