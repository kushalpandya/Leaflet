// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, test } from 'vitest';
import { PDFDocument, PDFWidget, type PDFPage } from 'mupdf';
import { describe as describeDoc, saveWithObjects } from '../../src/engine/document';
import { isFillable, onState, readForm, readFormWidgets } from '../../src/engine/forms';
import { direct, terminalField } from '../../src/engine/pdfobj';
import { renderPage } from '../../src/engine/render';
import type { PageObject } from '../../src/engine/types';
import { decompressed, docOf, fixture, hasDarkPixelIn, leaks, pageText, redactObject } from './helpers';

const names = (name: string) => readForm(docOf(name)).map((f) => f.name);

test('lists the fillable fields in order and leaves the rest as the page draws them', () => {
  expect(names('form.pdf')).toEqual(['name', 'notes', 'zip', 'agree', 'size', 'color', 'fruit', 'shared', 'ticked', 'preset']);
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

test('a check box or radio group with no /V reads as on when a widget shows it through /AS', () => {
  const fields = readForm(docOf('form.pdf'));
  const by = (name: string) => fields.find((f) => f.name === name)!;
  expect(by('ticked')).toMatchObject({ kind: 'checkbox', value: 'Yes' });
  expect(by('preset')).toMatchObject({ kind: 'radio', value: 'B' });
  expect(by('preset').widgets.map((w) => w.on)).toEqual(['A', 'B']);
  // An explicit /V Off with /AS Off stays Off.
  expect(by('agree').value).toBe('Off');
});

test('a check box with no /V and /AS Off reads as Off', () => {
  const doc = new PDFDocument(fixture('form.pdf'));
  const page = doc.loadPage(0);
  try {
    const widget = page.getWidgets().find((w) => w.getName() === 'ticked')!;
    widget.getObject().put('AS', doc.newName('Off'));
  } finally {
    page.destroy();
  }
  expect(readForm(doc).find((f) => f.name === 'ticked')!.value).toBe('Off');
  doc.destroy();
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
  expect(describeDoc(doc, false).fields).toEqual(readForm(doc));
  expect(describeDoc(docOf('plain.pdf'), false).fields).toEqual([]);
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
  expect(widgets.size).toBe(13);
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
  expect(widgets.size).toBe(13);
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

// ---- Saving values ----

const form = (fields: { name: string; value: string }[], flatten = false) => ({
  fields: fields.map((f) => ({ id: `field:${f.name}`, type: 'field' as const, ...f })),
  flatten,
});

/** form.pdf (or another fixture, or its bytes) saved with the values. */
function fill(source: string | Uint8Array, values: Record<string, string>, flatten = false, objects: PageObject[] = []): Uint8Array {
  const bytes = typeof source === 'string' ? fixture(source) : source;
  const options = form(Object.entries(values).map(([name, value]) => ({ name, value })), flatten);
  return saveWithObjects(bytes, objects, new Map(), [], new Map(), options);
}

function withDoc<T>(bytes: Uint8Array, fn: (doc: PDFDocument) => T): T {
  const doc = new PDFDocument(bytes);
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

/** Runs `fn` with every widget of that name (read-only ones too, on every page) of the file. */
function widgetsOf<T>(bytes: Uint8Array, name: string, fn: (widgets: PDFWidget[], doc: PDFDocument) => T): T {
  return withDoc(bytes, (doc) => {
    const pages: PDFPage[] = [];
    try {
      const widgets: PDFWidget[] = [];
      for (let i = 0; i < doc.countPages(); i++) {
        const page = doc.loadPage(i);
        pages.push(page);
        widgets.push(...page.getWidgets().filter((w) => w.getName() === name));
      }
      return fn(widgets, doc);
    } finally {
      for (const page of pages) page.destroy();
    }
  });
}

const widgetValue = (bytes: Uint8Array, name: string): string => widgetsOf(bytes, name, (w) => w[0].getValue());
const fieldsOf = (bytes: Uint8Array) => withDoc(bytes, (doc) => readForm(doc));
/** The decoded /AP /N streams of every widget of the name. */
const appearances = (bytes: Uint8Array, name: string): string[] =>
  widgetsOf(bytes, name, (widgets) => widgets.map((w) => Buffer.from(w.getObject().get('AP', 'N').readStream().asUint8Array()).toString('latin1')));
const hexOf = (text: string) => Buffer.from(text, 'latin1').toString('hex');
const drawsText = (stream: string, text: string) => stream.includes(`(${text}) Tj`) || stream.toUpperCase().includes(`<${hexOf(text)}>`.toUpperCase());

/** `/V` and `/AS` names: the terminal field's V and each widget's AS. */
function states(bytes: Uint8Array, name: string): { v: string; as: string[] } {
  return widgetsOf(bytes, name, (widgets) => {
    const field = terminalField(widgets[0].getObject());
    const v = direct(field).get('V');
    return { v: v.isName() ? v.asName() : '', as: widgets.map((w) => w.getObject().get('AS').asName()) };
  });
}

describe('saving values into fields', () => {
  test('a text value is the field value and is drawn in every appearance, and the file stays a form', () => {
    const out = fill('form.pdf', { name: 'Ada Lovelace' });
    expect(widgetValue(out, 'name')).toBe('Ada Lovelace');
    for (const stream of appearances(out, 'name')) expect(drawsText(stream, 'Ada Lovelace')).toBe(true);
    const count = (bytes: Uint8Array) => withDoc(bytes, (doc) => doc.getTrailer().get('Root', 'AcroForm', 'Fields').length);
    expect(count(out)).toBe(count(fixture('form.pdf')));
    expect(fieldsOf(out).map((f) => f.name)).toEqual(names('form.pdf'));
  });

  test('a rich-text field loses its /RV when its value is written', () => {
    const rich = withDoc(fixture('form.pdf'), (doc) => {
      const page = doc.loadPage(0);
      try {
        const widget = page.getWidgets().find((w) => w.getName() === 'name')!;
        widget.getObject().put('RV', doc.newString('<body><p>Old name</p></body>'));
      } finally {
        page.destroy();
      }
      const buf = doc.saveToBuffer('compress');
      try {
        return buf.asUint8Array().slice();
      } finally {
        buf.destroy();
      }
    });
    const hasRv = (bytes: Uint8Array) => widgetsOf(bytes, 'name', ([w]) => !terminalField(w.getObject()).get('RV').isNull());
    expect(hasRv(rich)).toBe(true);
    const out = fill(rich, { name: 'Ada' });
    expect(hasRv(out)).toBe(false);
    expect(widgetValue(out, 'name')).toBe('Ada');
    // A value that is not changed leaves the field alone.
    expect(hasRv(fill(rich, { name: 'Old name' }))).toBe(true);
  });

  test('keeps newlines only in multi-line fields and cuts to the maximum length', () => {
    expect(widgetValue(fill('form.pdf', { notes: 'line one\nline two' }), 'notes').replace(/\r\n?/g, '\n')).toBe('line one\nline two');
    expect(widgetValue(fill('form.pdf', { name: 'a\nb' }), 'name')).toBe('a b');
    expect(widgetValue(fill('form.pdf', { zip: '1234567' }), 'zip')).toBe('12345');
  });

  test('a checkbox is on, off again, and a state it does not have is skipped', () => {
    const on = fill('form.pdf', { agree: 'Yes' });
    expect(states(on, 'agree')).toEqual({ v: 'Yes', as: ['Yes'] });
    const off = fill(on, { agree: 'Off' });
    expect(states(off, 'agree')).toEqual({ v: 'Off', as: ['Off'] });
    expect(widgetValue(fill('form.pdf', { agree: 'Nope' }), 'agree')).toBe('Off');
    expect(states(fill('form.pdf', { agree: 'Nope' }), 'agree').as).toEqual(['Off']);
  });

  test('a radio button sets the field and exactly one widget, and Off clears both', () => {
    const large = fill('form.pdf', { size: 'L' });
    expect(states(large, 'size')).toEqual({ v: 'L', as: ['Off', 'L'] });
    expect(states(fill(large, { size: 'Off' }), 'size')).toEqual({ v: 'Off', as: ['Off', 'Off'] });
  });

  test('a check box shown on only by /AS can be turned off, and a radio group can be changed', () => {
    const off = fill('form.pdf', { ticked: 'Off', preset: 'A' });
    expect(states(off, 'ticked')).toEqual({ v: 'Off', as: ['Off'] });
    expect(states(off, 'preset')).toEqual({ v: 'A', as: ['A', 'Off'] });
    expect(fieldsOf(off).find((f) => f.name === 'ticked')!.value).toBe('Off');
    expect(fieldsOf(off).find((f) => f.name === 'preset')!.value).toBe('A');
    expect(states(fill('form.pdf', { preset: 'Off' }), 'preset')).toEqual({ v: 'Off', as: ['Off', 'Off'] });
  });

  test('a combo box stores the export value and shows the display text', () => {
    const blue = fill('form.pdf', { color: 'b' });
    expect(widgetsOf(blue, 'color', ([w]) => w.getObject().get('V').asString())).toBe('b');
    const [stream] = appearances(blue, 'color');
    expect(drawsText(stream, 'Blue')).toBe(true);
    expect(drawsText(stream, 'b')).toBe(false);
    // A display text names its option too.
    expect(widgetsOf(fill('form.pdf', { color: 'Green' }), 'color', ([w]) => w.getObject().get('V').asString())).toBe('Green');
    expect(widgetsOf(fill('form.pdf', { color: 'Blue' }), 'color', ([w]) => w.getObject().get('V').asString())).toBe('b');
  });

  test('a list box picks an option', () => {
    expect(widgetValue(fill('form.pdf', { fruit: 'Pear' }), 'fruit')).toBe('Pear');
  });

  test('a field on two pages is one value with an appearance on each', () => {
    const out = fill('form.pdf', { shared: 'Both pages' });
    const streams = appearances(out, 'shared');
    expect(streams).toHaveLength(2);
    for (const stream of streams) expect(drawsText(stream, 'Both pages')).toBe(true);
  });

  test('a read-only field is never written', () => {
    expect(widgetValue(fill('form.pdf', { fixed: 'Hacked' }), 'fixed')).toBe('Cannot change');
  });

  test('values for unknown names, empty names and over-long values are ignored without failing the save', () => {
    const out = fill('form.pdf', { nope: 'x', '': 'y', name: 'z'.repeat(100_001) });
    expect(widgetValue(out, 'name')).toBe('Old name');
    expect(fieldsOf(out).map((f) => f.name)).toEqual(names('form.pdf'));
  });

  test('the last value for a name wins', () => {
    const options = form([{ name: 'name', value: 'First' }, { name: 'name', value: 'Second' }]);
    const out = saveWithObjects(fixture('form.pdf'), [], new Map(), [], new Map(), options);
    expect(widgetValue(out, 'name')).toBe('Second');
  });

  test('a form with no /AP and no /DA still takes the value', () => {
    const bare = withDoc(fixture('form.pdf'), (doc) => {
      const page = doc.loadPage(0);
      try {
        const widget = page.getWidgets().find((w) => w.getName() === 'name')!;
        widget.getObject().delete('AP');
        widget.getObject().delete('DA');
      } finally {
        page.destroy();
      }
      const buf = doc.saveToBuffer('compress');
      try {
        return buf.asUint8Array().slice();
      } finally {
        buf.destroy();
      }
    });
    const out = fill(bare, { name: 'Still saved' });
    expect(widgetValue(out, 'name')).toBe('Still saved');
  });

  test('the saved page draws the value (rendered without hiding fields)', () => {
    const rect = { x: 72, y: 122, w: 200, h: 20 };
    const dark = (bytes: Uint8Array) => {
      const r = withDoc(bytes, (doc) => renderPage(doc, 0, 1, 10_000_000));
      let count = 0;
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) {
          const i = (y * r.width + x) * 4;
          if (r.data[i] < 128 && r.data[i + 1] < 128 && r.data[i + 2] < 128) count++;
        }
      }
      return count;
    };
    const before = dark(fixture('form.pdf'));
    const after = dark(fill('form.pdf', { name: 'Ada Lovelace' }));
    expect(after).toBeGreaterThan(0);
    expect(after).not.toBe(before);
  });

  test('a value for a field under a redaction box never reaches the file', () => {
    const box = redactObject({ id: 'r1', page: 0, x: 60, y: 115, width: 230, height: 35 });
    const out = fill('form.pdf', { name: 'TYPEDSECRET', notes: 'UNCOVEREDNOTE' }, false, [box]);
    expect(leaks(out, 'TYPEDSECRET')).toBe(false);
    expect(fieldsOf(out).map((f) => f.name)).not.toContain('name');
    // Values are still applied to the fields no box covers.
    expect(widgetValue(out, 'notes')).toBe('UNCOVEREDNOTE');
  });

  test('a save that touches one field leaves an untouched combo box drawing its display text', () => {
    const first = fill('form.pdf', { color: 'b' });
    const second = fill(first, { name: 'Only the name' });
    expect(widgetValue(second, 'name')).toBe('Only the name');
    expect(widgetsOf(second, 'color', ([w]) => w.getObject().get('V').asString())).toBe('b');
    const [stream] = appearances(second, 'color');
    expect(drawsText(stream, 'Blue')).toBe(true);
    expect(drawsText(stream, 'b')).toBe(false);
  });

  test('a hybrid form loses its XFA when a value is written, and keeps it otherwise', () => {
    const xfa = (bytes: Uint8Array) => withDoc(bytes, (doc) => !doc.getTrailer().get('Root', 'AcroForm', 'XFA').isNull());
    expect(xfa(fixture('form-hybrid.pdf'))).toBe(true);
    expect(xfa(fill('form-hybrid.pdf', { name: 'New' }))).toBe(false);
    expect(xfa(fill('form-hybrid.pdf', {}))).toBe(true);
    expect(xfa(fill('form-hybrid.pdf', { nope: 'x' }))).toBe(true);
  });

  test('flattening bakes the values into the page and leaves other annotations', () => {
    const withNote = withDoc(fixture('form.pdf'), (doc) => {
      const page = doc.loadPage(0);
      try {
        page.createAnnotation('Text').setRect([20, 20, 40, 40]);
      } finally {
        page.destroy();
      }
      const buf = doc.saveToBuffer('compress');
      try {
        return buf.asUint8Array().slice();
      } finally {
        buf.destroy();
      }
    });
    const out = fill(withNote, { name: 'Flat value' }, true);
    expect(withDoc(out, (doc) => doc.getTrailer().get('Root', 'AcroForm').isNull())).toBe(true);
    expect(decompressed(out)).not.toContain('/Widget');
    expect(withDoc(out, (doc) => pageText(doc, 0))).toContain('Flat value');
    const types = withDoc(out, (doc) => {
      const page = doc.loadPage(0);
      try {
        return page.getAnnotations().map((a) => a.getType());
      } finally {
        page.destroy();
      }
    });
    expect(types).toContain('Text');
  });

  test('flattening never draws a widget the file hides (NoView, or Print and NoView)', () => {
    const doc = withDoc(fixture('form.pdf'), (d) => {
      const page = d.findPage(0);
      const add = (name: string, flags: number, rect: number[]) => {
        const ap = d.addStream(`BT 0 g /Helv 12 Tf 2 6 Td (${name}) Tj ET`, {
          Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 150, 20],
          Resources: { Font: { Helv: d.getTrailer().get('Root', 'AcroForm', 'DR', 'Font', 'Helv') } },
        });
        const widget = d.addObject({ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: `(${name})`, V: `(${name})`, F: flags, P: page, Rect: rect, AP: { N: ap } });
        page.get('Annots').push(widget);
        d.getTrailer().get('Root', 'AcroForm', 'Fields').push(widget);
      };
      add('NOVIEWSECRET', 32, [300, 100, 450, 120]);
      add('PRINTNOVIEWSECRET', 36, [300, 60, 450, 80]);
      add('PRINTEDVISIBLE', 4, [300, 20, 450, 40]);
      const buf = d.saveToBuffer('compress');
      try {
        return buf.asUint8Array().slice();
      } finally {
        buf.destroy();
      }
    });
    const out = fill(doc, {}, true);
    const text = withDoc(out, (d) => pageText(d, 0));
    expect(text).toContain('PRINTEDVISIBLE');
    expect(text).not.toContain('NOVIEWSECRET');
    expect(text).not.toContain('PRINTNOVIEWSECRET');
    expect(leaks(out, 'NOVIEWSECRET')).toBe(false);
  });

  test('flattening a hybrid form drops its XFA too', () => {
    expect(withDoc(fill('form-hybrid.pdf', {}, true), (doc) => doc.getTrailer().get('Root', 'AcroForm').isNull())).toBe(true);
  });

  test('flattening a document with no form changes nothing and does not fail', () => {
    expect(() => fill('plain.pdf', {}, true)).not.toThrow();
  });
});
