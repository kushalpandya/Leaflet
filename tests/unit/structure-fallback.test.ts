// SPDX-License-Identifier: AGPL-3.0-only
// Tagging that fails must never fail a save: the save is redone untagged. Real structure trees
// rarely make tagging throw, so these tests make it throw.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, expect, test, vi } from 'vitest';
import { PDFDocument } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response, SaveResult } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject, TextObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { fixture, pageText } from './helpers';

const fail = vi.hoisted(() => ({ tag: false, untag: false, tagCalls: 0 }));

vi.mock('../../src/engine/structure', async (original) => {
  const real = await original<typeof import('../../src/engine/structure')>();
  return {
    ...real,
    tagPage: (...args: Parameters<typeof real.tagPage>) => {
      fail.tagCalls++;
      if (fail.tag) throw new real.TaggingError(new RangeError('boom'));
      return real.tagPage(...args);
    },
    untagPage: (...args: Parameters<typeof real.untagPage>) => {
      if (fail.untag) throw new real.TaggingError(new Error('boom'));
      return real.untagPage(...args);
    },
  };
});

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE: TextStyle = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false };

beforeEach(() => {
  fail.tag = false;
  fail.untag = false;
  fail.tagCalls = 0;
});

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

const ALPHA: TextObject = { id: 'alpha', type: 'text', page: 0, x: 72, y: 72, width: null, text: 'Alpha box', style: STYLE, color: '#2A1E17' };

function save(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
  value(handle({ id: 90, op: 'fonts', files }));
  return value<SaveResult>(handle({ id: 91, op: 'save', objects })).bytes;
}

function open(bytes: Uint8Array): { handle: Dispatcher; info: DocInfo } {
  const handle = createDispatcher();
  const outcome = value<OpenOutcome>(handle({ id: 1, op: 'open', bytes }));
  expect(outcome.status).toBe('ok');
  return { handle, info: (outcome as Extract<OpenOutcome, { status: 'ok' }>).info };
}

function inspect<T>(bytes: Uint8Array, fn: (doc: PDFDocument) => T): T {
  const doc = new PDFDocument(bytes);
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

/** The page's record, parsed. */
function record(doc: PDFDocument, index: number): { struct: boolean } {
  const buf = doc.findPage(index).get('PieceInfo', 'Leaflet', 'Private').readStream();
  try {
    return JSON.parse(new TextDecoder().decode(buf.asUint8Array()));
  } finally {
    buf.destroy();
  }
}

test('a save whose tagging fails is redone untagged, once drawn, and still restores', () => {
  fail.tag = true;
  const bytes = save(open(fixture('tagged.pdf')).handle, [ALPHA]);
  expect(fail.tagCalls).toBe(1);
  inspect(bytes, (doc) => {
    expect(pageText(doc, 0).split('Alpha box').length - 1).toBe(1);
    expect(record(doc, 0).struct).toBe(false);
    // No structure element was added, and the page's own is untouched.
    expect(doc.getTrailer().get('Root', 'StructTreeRoot', 'ParentTreeNextKey').asNumber()).toBe(2);
  });
  const { info } = open(bytes);
  expect(info.restorable).toEqual([{ page: 0, objects: [ALPHA] }]);
});

test('a failure that is not from tagging still fails the save', () => {
  const { handle } = open(fixture('tagged.pdf'));
  expect(() => save(handle, [{ ...ALPHA, page: 9 }])).toThrow('No page 10');
});

test('a page whose elements cannot be removed still restores and saves', () => {
  const first = save(open(fixture('tagged.pdf')).handle, [ALPHA]);
  const { handle, info } = open(first);
  fail.untag = true;
  value(handle({ id: 92, op: 'restore', pages: info.restorable.map((r) => r.page) }));
  const bytes = save(handle, [ALPHA]);
  inspect(bytes, (doc) => expect(pageText(doc, 0).split('Alpha box').length - 1).toBe(1));
});
