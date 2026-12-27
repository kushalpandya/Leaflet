// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { PDFDocument } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import { fixture, pageText } from './helpers';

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
  return value<Uint8Array>(handle({ id: 91, op: 'save', objects }));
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
