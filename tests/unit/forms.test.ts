// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { PDFDocument, PDFWidget } from 'mupdf';
import { describe } from '../../src/engine/document';
import { isFillable, onState, readForm, readFormWidgets } from '../../src/engine/forms';
import { renderPage } from '../../src/engine/render';
import { docOf, fixture, hasDarkPixelIn } from './helpers';

const names = (name: string) => readForm(docOf(name)).map((f) => f.name);

test('lists the fillable fields in order and leaves the rest as the page draws them', () => {
  expect(names('form.pdf')).toEqual(['name', 'notes', 'zip', 'agree', 'size', 'color', 'fruit', 'shared']);
});

test('has no fields when there is no form, or only a signature', () => {
  expect(readForm(docOf('plain.pdf'))).toEqual([]);
  expect(readForm(docOf('signed.pdf'))).toEqual([]);
  expect(readForm(docOf('cyclic-fields.pdf'))).toEqual([]);
});

test('reads a text field', () => {
  const field = readForm(docOf('form.pdf')).find((f) => f.name === 'name');
  expect(field).toMatchObject({
    kind: 'text', value: 'Old name', label: 'Full name', required: true, multiline: false, password: false, comb: false,
    maxLen: 0, options: [], size: 12, color: '#000000', font: 'sans', align: 'left',
  });
  expect(field?.widgets).toEqual([{ page: 0, rect: [72, 122, 272, 142], on: null }]);
});

test('reads multi-line, comb, checkbox, radio, choice and shared fields', () => {
  const fields = readForm(docOf('form.pdf'));
  const by = (name: string) => fields.find((f) => f.name === name)!;
  expect(by('notes')).toMatchObject({ kind: 'text', multiline: true, size: 0, color: '#0000FF', label: 'notes', value: '' });
  expect(by('zip')).toMatchObject({ kind: 'text', comb: true, maxLen: 5, font: 'mono' });
  expect(by('agree')).toMatchObject({ kind: 'checkbox', value: 'Off' });
  expect(by('agree').widgets.map((w) => w.on)).toEqual(['Yes']);
  expect(by('size')).toMatchObject({ kind: 'radio', value: 'Off' });
  expect(by('size').widgets.map((w) => w.on)).toEqual(['S', 'L']);
  expect(by('color')).toMatchObject({
    kind: 'combo',
    options: [{ value: 'Red', label: 'Red' }, { value: 'Green', label: 'Green' }, { value: 'b', label: 'Blue' }],
  });
  expect(by('fruit')).toMatchObject({ kind: 'list', options: [{ value: 'Apple', label: 'Apple' }, { value: 'Pear', label: 'Pear' }, { value: 'Plum', label: 'Plum' }] });
  expect(by('shared').widgets.map((w) => w.page)).toEqual([0, 1]);
});

test('every widget rectangle is ordered, in view space', () => {
  for (const field of readForm(docOf('form.pdf'))) {
    for (const { rect } of field.widgets) {
      expect(rect[0]).toBeLessThan(rect[2]);
      expect(rect[1]).toBeLessThan(rect[3]);
    }
  }
});

test('the hybrid fixture still lists its field', () => {
  expect(names('form-hybrid.pdf')).toEqual(['name']);
});

test('describe gives the fields', () => {
  const doc = docOf('form.pdf');
  expect(describe(doc, false).fields).toEqual(readForm(doc));
  expect(describe(docOf('plain.pdf'), false).fields).toEqual([]);
});

test('isFillable and onState judge widgets one by one', () => {
  const doc = docOf('form.pdf');
  const page = doc.loadPage(0);
  try {
    const by = new Map(page.getWidgets().map((w) => [w.getName(), w]));
    for (const [name, fillable] of [['name', true], ['fixed', false], ['sig', false], ['push', false], ['hidden', false], ['multi', false]] as const) {
      expect(isFillable(by.get(name)!), name).toBe(fillable);
    }
    expect(onState(by.get('agree')!)).toBe('Yes');
    expect(onState(by.get('name')!)).toBeNull();
    expect(isFillable({ getFieldType: () => { throw new Error('x'); } } as unknown as PDFWidget)).toBe(false);
  } finally {
    page.destroy();
  }
});

/** `doc` saved and reopened. */
function reopened(doc: PDFDocument): PDFDocument {
  const buf = doc.saveToBuffer('compress');
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  doc.destroy();
  return new PDFDocument(bytes);
}

/** form.pdf with `name` set to `value` and its appearance regenerated, then `change` applied, saved and reopened. */
function filled(value: string, change?: (doc: PDFDocument) => void): PDFDocument {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  try {
    const widget = page.getWidgets().find((w) => w.getName() === 'name')!;
    widget.setTextValue(value);
    widget.update();
  } finally {
    page.destroy();
  }
  change?.(doc);
  return reopened(doc);
}

const NAME = { x: 72, y: 122, w: 200, h: 20 };
const FIXED = { x: 300, y: 122, w: 200, h: 20 };

test('rendering hides the widgets it is given but keeps the others, the read-only ones included', () => {
  const doc = filled('Hidden check');
  const { widgets } = readFormWidgets(doc);
  expect(widgets.size).toBe(10);
  const hidden = renderPage(doc, 0, 1, undefined, widgets);
  const shown = renderPage(doc, 0, 1);
  expect(hasDarkPixelIn(hidden, FIXED)).toBe(true);
  expect(hasDarkPixelIn(shown, FIXED)).toBe(true);
  expect(hasDarkPixelIn(hidden, NAME)).toBe(false);
  expect(hasDarkPixelIn(shown, NAME)).toBe(true);
  // Hiding is on the loaded page only: the next render of the same document is not affected.
  expect(hasDarkPixelIn(renderPage(doc, 0, 1), NAME)).toBe(true);
  // An empty set hides nothing.
  expect(hasDarkPixelIn(renderPage(doc, 0, 1, undefined, new Set()), NAME)).toBe(true);
  doc.destroy();
});

test('a form with an empty /Fields has no fields and nothing is hidden', () => {
  const doc = filled('Still drawn', (d) => d.getTrailer().get('Root', 'AcroForm').put('Fields', []));
  expect(readFormWidgets(doc)).toEqual({ fields: [], widgets: new Set() });
  expect(hasDarkPixelIn(renderPage(doc, 0, 1, undefined, readFormWidgets(doc).widgets), NAME)).toBe(true);
  doc.destroy();
});

test('a form with no /Fields at all has no fields and nothing is hidden', () => {
  const doc = filled('Still drawn', (d) => d.getTrailer().get('Root', 'AcroForm').delete('Fields'));
  expect(readFormWidgets(doc).fields).toEqual([]);
  expect(readFormWidgets(doc).widgets.size).toBe(0);
  doc.destroy();
});

test('a widget of another kind than its field stays drawn, with the widgets that have controls hidden', () => {
  const doc = filled('Hidden check', (d) => {
    const page = d.findPage(0);
    const appearance = d.addStream('0 g 0 0 100 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20] });
    // Named like the text field `name`, but a check box: left out of the field, so nothing replaces it.
    const odd = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Btn', T: '(name)', P: page, Rect: [300, 100, 400, 120], AP: { N: appearance } });
    page.get('Annots').push(odd);
  });
  const { fields, widgets } = readFormWidgets(doc);
  const name = fields.find((f) => f.name === 'name')!;
  expect(name.kind).toBe('text');
  expect(name.widgets).toHaveLength(1);
  expect(widgets.size).toBe(10);
  const odd = { x: 300, y: 722, w: 100, h: 20 };
  const hidden = renderPage(doc, 0, 1, undefined, widgets);
  expect(hasDarkPixelIn(renderPage(doc, 0, 1), odd)).toBe(true);
  expect(hasDarkPixelIn(hidden, odd)).toBe(true);
  expect(hasDarkPixelIn(hidden, NAME)).toBe(false);
  doc.destroy();
});

test('onState ignores an appearance that is a stream and falls through to the next source', () => {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  try {
    const agree = page.getWidgets().find((w) => w.getName() === 'agree')!;
    const ap = agree.getObject().get('AP');
    const stream = doc.addStream('0 g 0 0 10 10 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] });
    ap.put('N', stream);
    expect(onState(agree)).toBe('Yes');
    ap.put('D', { Chosen: stream });
    expect(onState(agree)).toBe('Chosen');
    ap.put('D', stream);
    expect(onState(agree)).toBe('Yes');
  } finally {
    page.destroy();
  }
});

test('a malformed /Opt keeps its place as an empty option and never throws', () => {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  try {
    const color = page.getWidgets().find((w) => w.getName() === 'color')!;
    color.getObject().put('Opt', ['(Red)', 5, ['(only)'], ['(a)', '(b)', '(c)'], { X: 1 }, '(Last)']);
  } finally {
    page.destroy();
  }
  const field = readForm(doc).find((f) => f.name === 'color')!;
  // MuPDF reads an entry that is neither a string nor a pair of strings as an empty string, so it keeps
  // its place as `{ value: '', label: '' }`; Leaflet passes that through and the controls skip empty values.
  const empty = { value: '', label: '' };
  expect(field.options).toEqual([{ value: 'Red', label: 'Red' }, empty, empty, empty, empty, { value: 'Last', label: 'Last' }]);
});
