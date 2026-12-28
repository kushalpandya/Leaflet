// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { PDFDocument } from 'mupdf';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, PageObject, PageText, RenderedPage, Rule } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import { fixture, hasDarkPixelIn, pageText } from './helpers';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

test('opens, renders and saves, transferring result buffers', () => {
  const handle = createDispatcher();
  const opened = handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  expect(opened.response.id).toBe(1);
  expect(value<OpenOutcome>(opened).status).toBe('ok');

  const rendered = handle({ id: 2, op: 'render', index: 0, scale: 0.5 });
  const page = value<RenderedPage>(rendered);
  expect(page.index).toBe(0);
  expect(rendered.transfer).toEqual([page.data.buffer]);

  const saved = handle({ id: 3, op: 'save', objects: [] });
  const bytes = value<Uint8Array>(saved);
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
  expect(saved.transfer).toEqual([bytes.buffer]);
});

test('keeps a password-protected document open for unlock and allows retries', () => {
  const handle = createDispatcher();
  expect(value<OpenOutcome>(handle({ id: 1, op: 'open', bytes: fixture('user-password.pdf') }))).toEqual({
    status: 'needs-password',
  });
  expect(value<DocInfo | null>(handle({ id: 2, op: 'unlock', password: 'nope' }))).toBeNull();
  const info = value<DocInfo | null>(handle({ id: 3, op: 'unlock', password: 'open1' }));
  expect(info?.wasEncrypted).toBe(true);
});

test('hands out a copy of the unlocked original, which opens without a password', async () => {
  const { openPdf } = await import('../../src/engine/document');
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('user-password.pdf') });
  handle({ id: 2, op: 'unlock', password: 'open1' });
  const got = handle({ id: 3, op: 'original' });
  const bytes = value<Uint8Array>(got);
  expect(got.transfer).toEqual([bytes.buffer]);
  const reopened = openPdf(bytes);
  expect(reopened.outcome.status).toBe('ok');
  reopened.doc?.destroy();
  // A copy: the dispatcher still saves from its own.
  expect(handle({ id: 4, op: 'save', objects: [] }).response.ok).toBe(true);
  expect(handle({ id: 5, op: 'original' }).response.ok).toBe(true);
});

test('has no original to hand out without a document', () => {
  const handle = createDispatcher();
  expect(handle({ id: 1, op: 'original' }).response.ok).toBe(false);
});

test('turns failures into error responses instead of throwing', () => {
  const handle = createDispatcher();
  const noDoc = handle({ id: 1, op: 'render', index: 0, scale: 1 });
  expect(noDoc.response).toMatchObject({ id: 1, ok: false });

  handle({ id: 2, op: 'open', bytes: fixture('plain.pdf') });
  const badPage = handle({ id: 3, op: 'render', index: 99, scale: 1 });
  expect(badPage.response).toMatchObject({ id: 3, ok: false });
  if (!badPage.response.ok) expect(badPage.response.error.length).toBeGreaterThan(0);
});

test('close and unsupported open leave no document', () => {
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  expect(handle({ id: 2, op: 'close' }).response).toEqual({ id: 2, ok: true, value: undefined });
  expect(handle({ id: 3, op: 'save', objects: [] }).response.ok).toBe(false);

  handle({ id: 4, op: 'open', bytes: fixture('plain.pdf') });
  const bad = handle({ id: 5, op: 'open', bytes: fixture('not-a-pdf.pdf') });
  expect(value<OpenOutcome>(bad).status).toBe('unsupported');
  expect(handle({ id: 6, op: 'render', index: 0, scale: 1 }).response.ok).toBe(false);
});

test('passes a render request pixel limit to the renderer', () => {
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  const page = value<RenderedPage>(handle({ id: 2, op: 'render', index: 0, scale: 4, maxPixels: 500_000 }));
  expect(page.width * page.height).toBeLessThanOrEqual(500_000);
});

function boxOn(id: string, text: string): PageObject {
  const style = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false } as const;
  return { id, type: 'text', page: 0, x: 72, y: 72, width: null, text, style, color: '#2A1E17' };
}

function saveWith(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
  value(handle({ id: 90, op: 'fonts', files }));
  return value<Uint8Array>(handle({ id: 91, op: 'save', objects }));
}

test('restore without a document is an error response', () => {
  const handle = createDispatcher();
  expect(handle({ id: 1, op: 'restore', pages: [0] }).response).toMatchObject({ id: 1, ok: false });
});

test('close forgets the restored pages', () => {
  const first = createDispatcher();
  first({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  const saved = saveWith(first, [boxOn('old', 'Old words')]);

  const handle = createDispatcher();
  const info = (value<OpenOutcome>(handle({ id: 1, op: 'open', bytes: saved })) as { info: DocInfo }).info;
  expect(info.restorable.map((r) => r.page)).toEqual([0]);
  value(handle({ id: 2, op: 'restore', pages: [0] }));
  value(handle({ id: 3, op: 'close' }));

  // The same bytes again: restorable again, and a save that restores nothing keeps the old drawing.
  const again = (value<OpenOutcome>(handle({ id: 4, op: 'open', bytes: saved })) as { info: DocInfo }).info;
  expect(again.restorable.map((r) => r.page)).toEqual([0]);
  const result = saveWith(handle, [boxOn('new', 'New words')]);
  const doc = new PDFDocument(result);
  try {
    expect(pageText(doc, 0)).toContain('Old words');
    expect(pageText(doc, 0)).toContain('New words');
  } finally {
    doc.destroy();
  }
});

test('the text op answers the page text of the open document, and fails cleanly without one', () => {
  const handle = createDispatcher();
  const none = handle({ id: 1, op: 'text', index: 0 });
  expect(none.response.ok).toBe(false);
  handle({ id: 2, op: 'open', bytes: fixture('markup.pdf') });
  const { text } = value<{ text: PageText }>(handle({ id: 3, op: 'text', index: 0 }));
  expect(text.lines.map((l) => l.chars.join(''))).toEqual(['The quick brown fox jumps', 'over the lazy dog again', 'Third line of text here']);
  expect(value<{ text: PageText }>(handle({ id: 4, op: 'text', index: 1 })).text).toEqual({ lines: [] });
  expect(handle({ id: 5, op: 'text', index: 9 }).response.ok).toBe(false);
  handle({ id: 6, op: 'close' });
  expect(handle({ id: 7, op: 'text', index: 0 }).response.ok).toBe(false);
});

test('the rules op answers the form lines of the open document, and fails cleanly without one', () => {
  const handle = createDispatcher();
  expect(handle({ id: 1, op: 'rules', index: 0 }).response.ok).toBe(false);
  handle({ id: 2, op: 'open', bytes: fixture('flat-form.pdf') });
  expect(value<{ rules: Rule[] }>(handle({ id: 3, op: 'rules', index: 0 })).rules).toHaveLength(3);
  expect(handle({ id: 4, op: 'rules', index: 9 }).response.ok).toBe(false);
  handle({ id: 5, op: 'close' });
  expect(handle({ id: 6, op: 'rules', index: 0 }).response.ok).toBe(false);
});

test('render hides fillable widgets unless showFields is set', () => {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  const widget = page.getWidgets().find((w) => w.getName() === 'name')!;
  widget.setTextValue('Dispatch check');
  widget.update();
  page.destroy();
  const buf = doc.saveToBuffer('compress');
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  doc.destroy();

  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes });
  const name = { x: 72, y: 122, w: 200, h: 20 };
  const without = value<RenderedPage>(handle({ id: 2, op: 'render', index: 0, scale: 1 }));
  const withFields = value<RenderedPage>(handle({ id: 3, op: 'render', index: 0, scale: 1, showFields: true }));
  expect(hasDarkPixelIn(without, name)).toBe(false);
  expect(hasDarkPixelIn(withFields, name)).toBe(true);
});

/** form.pdf with `name` filled in, saved with `options`; `change` runs on the document first. */
function filledForm(options: string, change?: (doc: PDFDocument) => void): Uint8Array {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  const widget = page.getWidgets().find((w) => w.getName() === 'name')!;
  widget.setTextValue('Dispatch check');
  widget.update();
  page.destroy();
  change?.(doc);
  const buf = doc.saveToBuffer(options);
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  doc.destroy();
  return bytes;
}

test('render hides the fields of a document that needed a password once it is unlocked', () => {
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: filledForm('encrypt=aes-256,user-password=open1,owner-password=own1') });
  const info = value<DocInfo | null>(handle({ id: 2, op: 'unlock', password: 'open1' }));
  expect(info?.fields.map((f) => f.name)).toContain('name');
  const name = { x: 72, y: 122, w: 200, h: 20 };
  expect(hasDarkPixelIn(value<RenderedPage>(handle({ id: 3, op: 'render', index: 0, scale: 1 })), name)).toBe(false);
});

test('the widgets to hide belong to the open document: another one, or a form with no fields, hides none', () => {
  const handle = createDispatcher();
  const name = { x: 72, y: 122, w: 200, h: 20 };
  handle({ id: 1, op: 'open', bytes: filledForm('compress') });
  expect(hasDarkPixelIn(value<RenderedPage>(handle({ id: 2, op: 'render', index: 0, scale: 1 })), name)).toBe(false);
  handle({ id: 3, op: 'open', bytes: filledForm('compress', (d) => d.getTrailer().get('Root', 'AcroForm').put('Fields', [])) });
  expect(hasDarkPixelIn(value<RenderedPage>(handle({ id: 4, op: 'render', index: 0, scale: 1 })), name)).toBe(true);
});

test('save carries form values and the flatten flag to the saved file', () => {
  const handle = createDispatcher();
  value(handle({ id: 1, op: 'open', bytes: fixture('form.pdf') }));
  const fields = [{ id: 'field:name', type: 'field' as const, name: 'name', value: 'Dispatched' }];
  const filled = value<Uint8Array>(handle({ id: 2, op: 'save', objects: [], fields }));
  const text = (bytes: Uint8Array) => {
    const doc = new PDFDocument(bytes);
    try {
      const buf = doc.saveToBuffer('decompress');
      try {
        return { content: Buffer.from(buf.asUint8Array()).toString('latin1'), form: !doc.getTrailer().get('Root', 'AcroForm').isNull() };
      } finally {
        buf.destroy();
      }
    } finally {
      doc.destroy();
    }
  };
  expect(text(filled)).toMatchObject({ form: true });
  expect(text(filled).content).toContain('(Dispatched) Tj');
  const flat = value<Uint8Array>(handle({ id: 3, op: 'save', objects: [], fields, flatten: true }));
  expect(text(flat).form).toBe(false);
  expect(text(flat).content).toContain('Dispatched');
});
