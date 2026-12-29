// SPDX-License-Identifier: AGPL-3.0-only
// Generates every fixture PDF into tests/fixtures/out/ with MuPDF, so no binary test files live in git.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ColorSpace, Font, PDFDocument, Pixmap, type PDFObject } from 'mupdf';
import { FONT_MENU, fontFileUrl } from '../../src/text/fonts';

const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const A4: [number, number, number, number] = [0, 0, 595, 842];

function textContent(text: string): string {
  return `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
}

/** A new document with one page per entry of `texts`, all sharing a Helvetica resource. */
function build(texts: string[], box = A4, rotate: 0 | 90 | 180 | 270 = 0): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  font.destroy();
  for (const text of texts) {
    doc.insertPage(-1, doc.addPage(box, rotate, resources, textContent(text)));
  }
  return doc;
}

function plain(): PDFDocument {
  return build(['Leaflet fixture page 1', 'Leaflet fixture page 2']);
}

function save(doc: PDFDocument, options: string): Uint8Array {
  const buf = doc.saveToBuffer(options);
  const bytes = buf.asUint8Array().slice();
  buf.destroy();
  doc.destroy();
  return bytes;
}

/**
 * Writes a fixture without ever leaving a short file in view: identical bytes are left alone, anything
 * else is written to a temporary name and renamed over (atomic), so a Vitest and a Playwright run
 * sharing tests/fixtures/out/ never read a half-written file.
 */
function write(name: string, bytes: Uint8Array | string): void {
  const data = Buffer.from(bytes);
  try {
    if (readFileSync(OUT + name).equals(data)) return;
  } catch {
    // Missing: write it.
  }
  const tmp = `${OUT}${name}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, OUT + name);
}

function signed(): PDFDocument {
  const doc = plain();
  const page = doc.findPage(0);
  const sig = doc.addObject({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: '(Signature1)',
    V: { Type: 'Sig' }, Rect: [0, 0, 0, 0], P: page,
  });
  page.put('Annots', [sig]);
  doc.getTrailer().get('Root').put('AcroForm', { SigFlags: 3, Fields: [sig] });
  return doc;
}

/** A certification signature only: the catalog's /Perms /DocMDP, no /AcroForm. */
function signedCertified(): PDFDocument {
  const doc = plain();
  doc.getTrailer().get('Root').put('Perms', { DocMDP: doc.addObject({ Type: 'Sig' }) });
  return doc;
}

function xfaDynamic(): PDFDocument {
  const doc = plain();
  const root = doc.getTrailer().get('Root');
  root.put('AcroForm', { Fields: [], XFA: '(<xdp/>)' });
  root.put('NeedsRendering', true);
  return doc;
}

function xfaHybrid(): PDFDocument {
  const doc = plain();
  const page = doc.findPage(0);
  const field = doc.addObject({
    Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(Name)',
    Rect: [72, 600, 300, 630], P: page,
  });
  page.put('Annots', [field]);
  doc.getTrailer().get('Root').put('AcroForm', { Fields: [field], XFA: '(<xdp/>)' });
  return doc;
}

function revised(): Uint8Array {
  // Uncompressed, so the old revision's text is visible in the raw bytes of the result.
  const first = save(build(['OLD SECRET']), '');
  const doc = new PDFDocument(first);
  doc.findPage(0).get('Contents').writeStream(textContent('NEW TEXT'));
  return save(doc, 'incremental');
}

/** Opens fine, but the page tree's only kid is the page tree itself, so loading a page throws. */
function brokenPageTree(): PDFDocument {
  const doc = plain();
  const pages = doc.getTrailer().get('Root', 'Pages');
  pages.put('Kids', [pages]);
  pages.put('Count', 1);
  return doc;
}

/** A form field whose Kids are itself twice. Walking it naively visits 2^depth nodes. */
function cyclicFields(): PDFDocument {
  const doc = plain();
  const field = doc.addObject({ T: '(Loop)' });
  field.put('Kids', [field, field]);
  doc.getTrailer().get('Root').put('AcroForm', { Fields: [field] });
  return doc;
}

/** One A4 page with a Helvetica F1 (or the given fonts) and exactly `content`. */
function withContent(content: string, fonts = (helv: unknown): Record<string, unknown> => ({ F1: helv })): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const fontDict = fonts(doc.addSimpleFont(font));
  font.destroy();
  doc.insertPage(-1, doc.addPage(A4, 0, doc.addObject({ Font: fontDict }), content));
  return doc;
}

/** Content that leaves a scale and a red fill in effect at its end, without q/Q. */
function leaky(): PDFDocument {
  return withContent(`${textContent('Leaky')} 2 0 0 2 0 0 cm 1 0 0 rg`);
}

/** Two pages whose Resources live only on the Pages node, inherited. */
function inheritedResources(): PDFDocument {
  const doc = build(['Inherited page 1', 'Inherited page 2']);
  const resources = doc.findPage(0).get('Resources');
  for (const i of [0, 1]) doc.findPage(i).delete('Resources');
  doc.getTrailer().get('Root', 'Pages').put('Resources', resources);
  return doc;
}

/** A page whose fonts already include the name Leaflet0, which the page's own text uses. */
function leafletName(): PDFDocument {
  return withContent('BT /Leaflet0 24 Tf 72 720 Td (Existing name) Tj ET', (helv) => ({ Leaflet0: helv, F1: helv }));
}

/** A TrueType font from the bundle, embedded whole as a simple font. */
function embedded(doc: PDFDocument, index: number) {
  const id = FONT_MENU[index].id;
  const url = fileURLToPath(new URL(`../../public/${fontFileUrl(id, { bold: false, italic: false })}`, import.meta.url));
  const font = new Font(id, readFileSync(url));
  const ref = doc.addSimpleFont(font);
  font.destroy();
  return ref;
}

/** An embedded page font, and an embedded form font referenced only from /AcroForm /DR. */
function embeddedFonts(): PDFDocument {
  const doc = new PDFDocument();
  const pageFont = embedded(doc, 0);
  const formFont = embedded(doc, 1);
  doc.insertPage(-1, doc.addPage(A4, 0, doc.addObject({ Font: { F1: pageFont } }), textContent('Embedded')));
  doc.getTrailer().get('Root').put('AcroForm', { Fields: [], DR: { Font: { Helv: formFont } } });
  return doc;
}

/** Two A4 pages of a tagged PDF: a /Document element holding one /P per page, each page's content marked MCID 0. */
function tagged(): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  font.destroy();
  const pages: PDFObject[] = [];
  for (const n of [1, 2]) {
    doc.insertPage(-1, doc.addPage(A4, 0, resources, `/P <</MCID 0>> BDC ${textContent(`Tagged page ${n}`)} EMC`));
    pages.push(doc.findPage(n - 1));
  }
  const treeRoot = doc.addObject({ Type: 'StructTreeRoot' });
  const document = doc.addObject({ Type: 'StructElem', S: 'Document', P: treeRoot });
  const paragraphs = pages.map((page) => doc.addObject({ Type: 'StructElem', S: 'P', P: document, Pg: page, K: 0 }));
  document.put('K', paragraphs);
  treeRoot.put('K', document);
  treeRoot.put('ParentTree', { Nums: [0, [paragraphs[0]], 1, [paragraphs[1]]] });
  treeRoot.put('ParentTreeNextKey', 2);
  pages.forEach((page, i) => page.put('StructParents', i));
  const root = doc.getTrailer().get('Root');
  root.put('MarkInfo', { Marked: true });
  root.put('StructTreeRoot', treeRoot);
  return doc;
}

/**
 * redact.pdf: every way content under a redaction can hide, for the save tests. A4, two pages that
 * both inherit one /Resources from the /Pages node (Helvetica F1; XObjects Fm1 and Im1; Properties
 * MC9, a named /ActualText). Tagged (/StructTreeRoot, /MarkInfo). Helvetica 12 pt at x 72 unless
 * stated; baselines in user space. Page 1:
 * - line A (780) `Public heading stays`;
 * - line B (720) `Account SECRETNUMBER4417 end`, in `/P <</MCID 0>> BDC`, whose structure element carries
 *   /Alt (ALTREPLACEMENT) and /ActualText (STRUCTREPLACEMENT);
 * - invisible text (`3 Tr`, 700) `HIDDENOCRWORD`;
 * - `Covered` (680) inside an inline `/Span <</ActualText (ACTUALREPLACEMENT)>> BDC`;
 * - `Named` (660) inside `/Span /MC9 BDC` (the named property's /ActualText);
 * - form XObject Fm1 at (72, 640) drawing `FORMWORD`, inside an inline `/ActualText (FORMINLINEACT)` and followed by
 *   `/Span /MC8 BDC` whose property list (the form's own /Properties) holds /ActualText (FORMNAMEDACT);
 * - image Im1, 200 by 100 px RGB (left half red, right half blue), drawn 200 by 100 pt at (300, 450);
 * - a green line (72 400 to 520 400, 2 pt) and a small blue filled square at (500, 100) far from the boxes;
 * - widgets: field Secret (V FIELDSECRETVALUE, two widgets: page 1 at [72 560 250 590], page 2 at
 *   [72 300 250 330], each with an appearance drawing the value) and field Keep (V FIELDKEEPVALUE,
 *   a merged widget at [300 100 450 130]); /AcroForm lists both, /CO lists Secret, /XFA holds the value;
 * - annotations: a Text note (NOTESECRET) at [260 565 280 585] with a Popup, a reply Text (IRT the
 *   note, REPLYSECRET) at [520 700 540 720], a Link to https://secret.example at [72 600 200 615];
 * - /Thumb, /PieceInfo (another application's PIECESECRET) and /Metadata (PAGEXMPSECRET);
 * - structure: a /Figure element holding an /OBJR to Im1 and a /Link element holding an /OBJR to the link.
 * Page 2 draws `Page two text` (720) only, and none of Fm1, Im1 or MC9.
 */
function redact(): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const helv = doc.addSimpleFont(font);
  font.destroy();
  const line = (text: string, y: number, extra = '') => `BT ${extra}/F1 12 Tf 72 ${y} Td (${text}) Tj ET`;
  const formNamed = doc.addObject({ ActualText: '(FORMNAMEDACT)' });
  const form = doc.addStream('/Span <</ActualText (FORMINLINEACT)>> BDC BT /F1 12 Tf 0 0 Td (FORMWORD) Tj ET EMC /Span /MC8 BDC EMC', {
    Type: 'XObject', Subtype: 'Form', BBox: [-10, -10, 200, 50], Resources: { Font: { F1: helv }, Properties: { MC8: formNamed } },
  });
  const rgb = new Uint8Array(200 * 100 * 3);
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 200; x++) rgb.set(x < 100 ? [255, 0, 0] : [0, 0, 255], (y * 200 + x) * 3);
  }
  const image = doc.addStream(rgb, { Type: 'XObject', Subtype: 'Image', Width: 200, Height: 100, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
  const named = doc.addObject({ ActualText: '(NAMEDREPLACEMENT)' });
  const resources = doc.addObject({ Font: { F1: helv }, XObject: { Fm1: form, Im1: image }, Properties: { MC9: named } });
  const content1 = [
    line('Public heading stays', 780),
    `/P <</MCID 0>> BDC ${line('Account SECRETNUMBER4417 end', 720)} EMC`,
    line('HIDDENOCRWORD', 700, '3 Tr '),
    `/Span <</ActualText (ACTUALREPLACEMENT)>> BDC ${line('Covered', 680)} EMC`,
    `/Span /MC9 BDC ${line('Named', 660)} EMC`,
    'q 1 0 0 1 72 640 cm /Fm1 Do Q',
    'q 200 0 0 100 300 450 cm /Im1 Do Q',
    '0 0.5 0 RG 2 w 72 400 m 520 400 l S',
    '0 0 1 rg 500 100 20 20 re f',
  ].join('\n');
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content1));
  doc.insertPage(-1, doc.addPage(A4, 0, resources, line('Page two text', 720)));
  const pages = [doc.findPage(0), doc.findPage(1)];
  // Both pages inherit the resources from the /Pages node.
  for (const page of pages) page.delete('Resources');
  doc.getTrailer().get('Root', 'Pages').put('Resources', resources);

  const appearance = (value: string, width: number, height: number) =>
    doc.addStream(`BT /Helv 12 Tf 2 8 Td (${value}) Tj ET`, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], Resources: { Font: { Helv: helv } },
    });
  const secret = doc.addObject({ FT: 'Tx', T: '(Secret)', V: '(FIELDSECRETVALUE)' });
  const widget = (parent: PDFObject, page: PDFObject, rect: number[]) =>
    doc.addObject({
      Type: 'Annot', Subtype: 'Widget', Parent: parent, P: page, Rect: rect,
      AP: { N: appearance('FIELDSECRETVALUE', rect[2] - rect[0], rect[3] - rect[1]) },
    });
  const secret1 = widget(secret, pages[0], [72, 560, 250, 590]);
  const secret2 = widget(secret, pages[1], [72, 300, 250, 330]);
  secret.put('Kids', [secret1, secret2]);
  const keep = doc.addObject({
    Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: '(Keep)', V: '(FIELDKEEPVALUE)', P: pages[0], Rect: [300, 100, 450, 130],
    AP: { N: appearance('FIELDKEEPVALUE', 150, 30) },
  });
  const note = doc.addObject({ Type: 'Annot', Subtype: 'Text', Contents: '(NOTESECRET)', Rect: [260, 565, 280, 585], P: pages[0] });
  const popup = doc.addObject({ Type: 'Annot', Subtype: 'Popup', Rect: [300, 500, 400, 560], Parent: note, P: pages[0] });
  note.put('Popup', popup);
  const reply = doc.addObject({
    Type: 'Annot', Subtype: 'Text', Contents: '(REPLYSECRET)', Rect: [520, 700, 540, 720], IRT: note, RT: 'R', P: pages[0],
  });
  const link = doc.addObject({
    Type: 'Annot', Subtype: 'Link', Rect: [72, 600, 200, 615], P: pages[0], StructParent: 1,
    A: { S: 'URI', URI: '(https://secret.example)' },
  });
  pages[0].put('Annots', [secret1, keep, note, popup, reply, link]);
  pages[1].put('Annots', [secret2]);
  const root = doc.getTrailer().get('Root');
  root.put('AcroForm', { Fields: [secret, keep], CO: [secret], XFA: '(<xdp>FIELDSECRETVALUE</xdp>)' });

  const thumb = doc.addStream(new Uint8Array(8 * 8 * 3), { Type: 'XObject', Subtype: 'Image', Width: 8, Height: 8, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 });
  pages[0].put('Thumb', thumb);
  pages[0].put('PieceInfo', { OtherApp: { Private: '(PIECESECRET)', LastModified: '(D:20260101)' } });
  pages[0].put('Metadata', doc.addStream('<x:xmpmeta>PAGEXMPSECRET</x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' }));

  const treeRoot = doc.addObject({ Type: 'StructTreeRoot' });
  const document = doc.addObject({ Type: 'StructElem', S: 'Document', P: treeRoot });
  const paragraph = doc.addObject({
    Type: 'StructElem', S: 'P', P: document, Pg: pages[0], K: 0, Alt: '(ALTREPLACEMENT)', ActualText: '(STRUCTREPLACEMENT)',
  });
  const figure = doc.addObject({ Type: 'StructElem', S: 'Figure', P: document, Pg: pages[0], K: { Type: 'OBJR', Obj: image } });
  const linkElem = doc.addObject({ Type: 'StructElem', S: 'Link', P: document, Pg: pages[0], K: { Type: 'OBJR', Obj: link, Pg: pages[0] } });
  document.put('K', [paragraph, figure, linkElem]);
  treeRoot.put('K', document);
  treeRoot.put('ParentTree', { Nums: [0, [paragraph], 1, linkElem] });
  treeRoot.put('ParentTreeNextKey', 2);
  pages[0].put('StructParents', 0);
  root.put('MarkInfo', { Marked: true });
  root.put('StructTreeRoot', treeRoot);
  return doc;
}

/**
 * A form: A4, two pages sharing a Helvetica resource, /AcroForm with /DA (/Helv 0 Tf 0 g) and /DR.
 * `only` keeps just the `name` field on one page (form-hybrid.pdf adds /XFA to that). Page 1 draws `Form fixture`.
 * Page 1 (user-space rects):
 * - name: text [72 700 272 720], 12 pt, V (Old name), TU (Full name), required (Ff 2);
 * - notes: multi-line text (Ff 4096) [72 600 272 680], DA size 0 (auto), blue;
 * - fixed: read-only text (Ff 1) [300 700 500 720], V (Cannot change), an /AP /N drawing it;
 * - zip: comb (Ff 16777216), MaxLen 5, [300 650 400 670], Courier;
 * - agree: checkbox [72 550 86 564], V Off, AS Off, /AP /N << /Yes /Off >>;
 * - size: radio (Ff 49152, V Off) with kids S [72 500 86 514] and L [100 500 114 514];
 * - color: combo (Ff 131072) [72 450 200 470], Opt (Red) (Green) [(b) (Blue)];
 * - fruit: list box [300 400 400 470], Opt (Apple) (Pear) (Plum);
 * - shared: text field with two widget kids, [72 400 200 420] here and on page 2 at the same place;
 * - ticked: checkbox [72 350 86 364] with /AS /Yes and no /V (shown on by its appearance state only);
 * - preset: radio group (Ff 49152, no /V) with kids A [72 320 86 334] (AS Off) and B [100 320 114 334] (AS B, on);
 * - left as the page draws them: sig (signature) [300 300 400 330], push (push button, Ff 65536) [300 250 400 280],
 *   hidden (text, annotation F 2) [300 200 400 220], multi (multi-select list box, Ff 2097152) [420 400 520 470].
 */
function form(only = false): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const helv = doc.addSimpleFont(font);
  font.destroy();
  const resources = doc.addObject({ Font: { F1: helv } });
  const content = 'BT /F1 24 Tf 72 780 Td (Form fixture) Tj ET';
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content));
  if (!only) doc.insertPage(-1, doc.addPage(A4, 0, resources, textContent('Form page two')));
  const page1 = doc.findPage(0);
  const page2 = only ? null : doc.findPage(1);
  const stream = (ops: string, rect: number[]) =>
    doc.addStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]], Resources: { Font: { Helv: helv } } });
  const widget = (extra: Record<string, unknown>) =>
    doc.addObject({ Type: 'Annot', Subtype: 'Widget', P: page1, ...extra });
  const da = (font: string, size: number, colour = '0 g') => `(/${font} ${size} Tf ${colour})`;

  const name = widget({ FT: 'Tx', T: '(name)', TU: '(Full name)', Ff: 2, V: '(Old name)', DA: da('Helv', 12), Rect: [72, 700, 272, 720] });
  if (only) {
    page1.put('Annots', [name]);
    doc.getTrailer().get('Root').put('AcroForm', { Fields: [name], DA: '(/Helv 0 Tf 0 g)', DR: { Font: { Helv: helv } } });
    return doc;
  }
  const notes = widget({ FT: 'Tx', T: '(notes)', Ff: 4096, DA: da('Helv', 0, '0 0 1 rg'), Rect: [72, 600, 272, 680] });
  const fixedRect = [300, 700, 500, 720];
  const fixed = widget({
    FT: 'Tx', T: '(fixed)', Ff: 1, V: '(Cannot change)', DA: da('Helv', 12), Rect: fixedRect,
    AP: { N: stream('0 g BT /Helv 12 Tf 2 6 Td (Cannot change) Tj ET', fixedRect) },
  });
  const zip = widget({ FT: 'Tx', T: '(zip)', Ff: 16777216, MaxLen: 5, DA: da('Cour', 12), Rect: [300, 650, 400, 670] });
  const box = (rect: number[]) => ({ Yes: stream('0 g 2 2 10 10 re f', rect), Off: stream('', rect) });
  const agreeRect = [72, 550, 86, 564];
  const agree = widget({ FT: 'Btn', T: '(agree)', V: 'Off', AS: 'Off', Rect: agreeRect, AP: { N: box(agreeRect) } });
  const size = doc.addObject({ FT: 'Btn', T: '(size)', Ff: 49152, V: 'Off' });
  const radio = (on: string, rect: number[]) =>
    widget({
      Parent: size, AS: 'Off', Rect: rect,
      AP: { N: { [on]: stream('0 g 2 2 10 10 re f', rect), Off: stream('', rect) } },
    });
  const small = radio('S', [72, 500, 86, 514]);
  const large = radio('L', [100, 500, 114, 514]);
  size.put('Kids', [small, large]);
  const color = widget({ FT: 'Ch', T: '(color)', Ff: 131072, Opt: ['(Red)', '(Green)', ['(b)', '(Blue)']], DA: da('Helv', 12), Rect: [72, 450, 200, 470] });
  const fruit = widget({ FT: 'Ch', T: '(fruit)', Opt: ['(Apple)', '(Pear)', '(Plum)'], DA: da('Helv', 12), Rect: [300, 400, 400, 470] });
  const shared = doc.addObject({ FT: 'Tx', T: '(shared)', DA: da('Helv', 12) });
  const shared1 = widget({ Parent: shared, Rect: [72, 400, 200, 420] });
  const shared2 = doc.addObject({ Type: 'Annot', Subtype: 'Widget', P: page2, Parent: shared, Rect: [72, 400, 200, 420] });
  shared.put('Kids', [shared1, shared2]);
  const ticked = widget({ FT: 'Btn', T: '(ticked)', AS: 'Yes', Rect: [72, 350, 86, 364], AP: { N: box([72, 350, 86, 364]) } });
  const preset = doc.addObject({ FT: 'Btn', T: '(preset)', Ff: 49152 });
  const presetRadio = (on: string, state: string, rect: number[]) =>
    widget({ Parent: preset, AS: state, Rect: rect, AP: { N: { [on]: stream('0 g 2 2 10 10 re f', rect), Off: stream('', rect) } } });
  const presetA = presetRadio('A', 'Off', [72, 320, 86, 334]);
  const presetB = presetRadio('B', 'B', [100, 320, 114, 334]);
  preset.put('Kids', [presetA, presetB]);
  const sig = widget({ FT: 'Sig', T: '(sig)', Rect: [300, 300, 400, 330] });
  const push = widget({ FT: 'Btn', T: '(push)', Ff: 65536, Rect: [300, 250, 400, 280] });
  const hidden = widget({ FT: 'Tx', T: '(hidden)', F: 2, DA: da('Helv', 12), Rect: [300, 200, 400, 220] });
  const multi = widget({ FT: 'Ch', T: '(multi)', Ff: 2097152, Opt: ['(One)', '(Two)'], DA: da('Helv', 12), Rect: [420, 400, 520, 470] });
  page1.put('Annots', [name, notes, fixed, zip, agree, small, large, color, fruit, shared1, ticked, presetA, presetB, sig, push, hidden, multi]);
  page2?.put('Annots', [shared2]);
  const courier = new Font('Courier');
  const cour = doc.addSimpleFont(courier);
  courier.destroy();
  doc.getTrailer().get('Root').put('AcroForm', {
    Fields: [name, notes, fixed, zip, agree, size, color, fruit, shared, ticked, preset, sig, push, hidden, multi],
    DA: '(/Helv 0 Tf 0 g)',
    DR: { Font: { Helv: helv, Cour: cour } },
  });
  return doc;
}

/** form.pdf's name field alone on one page, plus an /XFA stream: a hybrid form. */
function formHybrid(): PDFDocument {
  const doc = form(true);
  doc.getTrailer().get('Root', 'AcroForm').put('XFA', '(<xdp>Old name</xdp>)');
  return doc;
}

/** An RGB pixmap of `width` by `height` filled by `colour(x, y)`, encoded with `encode`. */
function encodePixels(
  width: number,
  height: number,
  alpha: boolean,
  colour: (x: number, y: number) => [number, number, number, number],
  encode: (pixmap: Pixmap) => Uint8Array,
): Uint8Array {
  const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, width, height], alpha);
  try {
    const px = pixmap.getPixels();
    const n = alpha ? 4 : 3;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [r, g, b, a] = colour(x, y);
        const i = (y * width + x) * n;
        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = b;
        if (alpha) px[i + 3] = a;
      }
    }
    return encode(pixmap);
  } finally {
    pixmap.destroy();
  }
}

/** A big-endian 16 bit number as bytes. */
const u16 = (n: number): number[] => [(n >> 8) & 255, n & 255];

/**
 * An EXIF APP1 segment (little endian TIFF) with Orientation 6 and a GPS IFD holding a latitude of
 * 37 degrees 46 minutes 29.7 seconds north.
 */
function exifSegment(): Uint8Array {
  const le16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
  const le32 = (n: number): number[] => [...le16(n & 0xffff), ...le16(n >>> 16)];
  // TIFF header (8), IFD0 with two entries (2 + 24 + 4), then the GPS IFD at offset 38.
  const gpsAt = 8 + 2 + 24 + 4;
  const latitudeAt = gpsAt + 2 + 24 + 4;
  const tiff = [
    ...[0x49, 0x49], ...le16(42), ...le32(8),
    ...le16(2),
    ...le16(0x0112), ...le16(3), ...le32(1), ...le16(6), 0, 0,
    ...le16(0x8825), ...le16(4), ...le32(1), ...le32(gpsAt),
    ...le32(0),
    ...le16(2),
    ...le16(1), ...le16(2), ...le32(2), 0x4e, 0, 0, 0,
    ...le16(2), ...le16(5), ...le32(3), ...le32(latitudeAt),
    ...le32(0),
    ...le32(37), ...le32(1), ...le32(46), ...le32(1), ...le32(297), ...le32(10),
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return Uint8Array.from([0xff, 0xe1, ...u16(body.length + 2), ...body]);
}

/** A JPEG with `segment` inserted after its SOI and its JFIF APP0 segment, if it has one. */
export function withSegment(jpeg: Uint8Array, segment: Uint8Array): Uint8Array {
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4] << 8) | jpeg[5]);
  const out = new Uint8Array(jpeg.length + segment.length);
  out.set(jpeg.subarray(0, at));
  out.set(segment, at);
  out.set(jpeg.subarray(at), at + segment.length);
  return out;
}

/** The sheet of a photographed signature: paper shading from #E8E4DC at the left to white at the right. */
function paperAt(x: number, width: number): [number, number, number] {
  const t = x / (width - 1);
  return [0xe8, 0xe4, 0xdc].map((c) => Math.round(c + (255 - c) * t)) as [number, number, number];
}

export const SIGNATURE_PHOTO = { width: 600, height: 300 };
const SCRIBBLE = [0x1f, 0x2a, 0x5c] as const;

/** True where the signature photo's scribble is: two waves of a thick line in the middle third. */
export function isScribble(x: number, y: number): boolean {
  return x >= 200 && x < 400 && Math.abs(y - scribbleCentre(x)) < 6;
}

/** The scribble's centre line at column `x`. */
export function scribbleCentre(x: number): number {
  return 150 + 30 * Math.sin(((x - 200) / 200) * Math.PI * 4);
}

/** The signature photo's pixels as RGBA, opaque. */
export function signaturePixels(): Uint8ClampedArray {
  const { width, height } = SIGNATURE_PHOTO;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = isScribble(x, y) ? SCRIBBLE : paperAt(x, width);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return data;
}

function signaturePhoto(): Uint8Array {
  const { width, height } = SIGNATURE_PHOTO;
  const data = signaturePixels();
  return encodePixels(
    width, height, false,
    (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)] as [number, number, number, number],
    (pixmap) => pixmap.asJPEG(90),
  );
}

/** A 64 by 32 JPEG, left half red and right half blue, that says (Orientation 6) it is to be turned a quarter clockwise, with a GPS latitude. */
export function photoExif6(): Uint8Array {
  const jpeg = encodePixels(64, 32, false, (x) => (x < 32 ? [255, 0, 0, 255] : [0, 0, 255, 255]), (p) => p.asJPEG(95));
  return withSegment(jpeg, exifSegment());
}

/** A 6000 by 4000 JPEG (a 24 MP phone photo's size), left half red and right half blue; with `exif6`, Orientation 6 too. */
export function photo6000(exif6: boolean): Uint8Array {
  const jpeg = encodePixels(6000, 4000, false, (x) => (x < 3000 ? [255, 0, 0, 255] : [0, 0, 255, 255]), (p) => p.asJPEG(80));
  return exif6 ? withSegment(jpeg, exifSegment()) : jpeg;
}

/** A 40 by 20 PNG whose right half is fully transparent. */
function alphaPng(): Uint8Array {
  return encodePixels(40, 20, true, (x) => (x < 20 ? [200, 30, 30, 255] : [0, 0, 0, 0]), (p) => p.asPNG());
}

/** A 3000 by 1500 opaque PNG, a gradient so it isn't one flat colour. */
function bigPng(): Uint8Array {
  return encodePixels(3000, 1500, false, (x, y) => [x % 256, y % 256, 128, 255], (p) => p.asPNG());
}

/**
 * Page 1: three Helvetica 12 pt lines at x 72 (baselines at user y 720, 700 and 680) and a black
 * 100 pt square, for markup and blend tests. Page 2: no content at all, so no text.
 */
function markup(): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  font.destroy();
  const line = (text: string, y: number) => `BT /F1 12 Tf 72 ${y} Td (${text}) Tj ET`;
  const content = [
    line('The quick brown fox jumps', 720),
    line('over the lazy dog again', 700),
    line('Third line of text here', 680),
    '0 0 0 rg 300 300 100 100 re f',
  ].join('\n');
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content));
  doc.insertPage(-1, doc.addPage(A4, 0, resources, ''));
  return doc;
}

/**
 * A flat form, for snapping: A4, Helvetica 12 pt. `Name: ` then 20 underscores at x 72, baseline user y 700;
 * `Address:` at baseline 650 with a stroked line (0.75 w, 140 to 400 at y 648); a thin filled rectangle
 * (72 598 300 1); and three lines that are not rules: a short one (18 pt), a thick one (6 w) and a vertical one.
 */
function flatForm(): PDFDocument {
  const content = [
    `BT /F1 12 Tf 72 700 Td (Name: ${'_'.repeat(20)}) Tj ET`,
    'BT /F1 12 Tf 72 650 Td (Address:) Tj ET',
    '0.75 w 140 648 m 400 648 l S',
    '72 598 300 1 re f',
    '0.5 w 72 550 m 90 550 l S',
    '6 w 72 500 m 300 500 l S',
    '0.5 w 450 400 m 450 700 l S',
  ].join('\n');
  return withContent(content);
}

/**
 * edit.pdf: text to edit, in the fonts the edit tests need. A4. Positions are view space (y down); the content
 * puts each baseline at 842 minus it. Fonts: A is Arimo (Type0 TrueType, subset), B a second, separately embedded
 * Arimo (its own subset, drawing other characters), Tinos a simple TrueType (subset), Times an embedded CFF (Type0),
 * Helvetica not embedded. Page 1 (all black, 12 pt unless stated):
 * - `Invoice 2026` (A, 24 pt, x 72, baseline 100);
 * - amounts `1,250.00`, `980.50`, `12.75` (A) with right edges at 500, baselines 160, 180, 200, a light grey
 *   rectangle (0.85 grey, which renders as #D8D8D8, x 430 to 510, y 166 to 186) behind `980.50`;
 * - `Total due` (A, x 72, baseline 240) with a blue rule under it (72 to 200 at y 246, 1 pt);
 * - `Centred heading` (Tinos, 18 pt) centred on the page's centre (x 297.5), baseline 300;
 * - a decimal pair `3.5` and `14.25` (A) whose decimal points are both at x 400, baselines 380 and 400;
 * - `Plain Helvetica text` (Helvetica, x 72, baseline 460);
 * - `Times copy one` (Times, x 72, baseline 500);
 * - `Zebra 7` (B, x 72, baseline 540) and `Invoices 2026` (B, x 72, baseline 560): B has every character of
 *   `Invoice 2026` and a Z, which A lacks.
 * Page 2 is turned 90 degrees (view 842 by 595) and holds `Rotated page line` (A, 12 pt) upright in view space at x 72,
 * baseline 100 (so drawn with a quarter turn in user space).
 */
function edit(): PDFDocument {
  const doc = new PDFDocument();
  const fontFile = (family: string) => readFileSync(fileURLToPath(new URL(`../../public/fonts/${family}/regular.ttf`, import.meta.url)));
  const arimo = fontFile('arimo');
  const fonts = {
    A: new Font('Arimo-Regular', arimo),
    // addFont embeds one program per distinct font file, so the second copy's bytes differ by trailing padding.
    B: new Font('Arimo-Regular', Uint8Array.from([...arimo, 0, 0, 0, 0])),
    Tinos: new Font('Tinos', fontFile('tinos')),
    Times: new Font('Times-Roman'),
    Helv: new Font('Helvetica'),
  };
  const refs = {
    A: doc.addFont(fonts.A),
    B: doc.addFont(fonts.B),
    Tinos: doc.addSimpleFont(fonts.Tinos),
    Times: doc.addFont(fonts.Times),
    Helv: doc.addSimpleFont(fonts.Helv),
  };
  const resources = doc.addObject({ Font: refs });
  const simple = new Set(['Tinos', 'Helv']);
  const width = (name: keyof typeof fonts, text: string, size: number) =>
    [...text].reduce((w, c) => w + fonts[name].advanceGlyph(fonts[name].encodeCharacter(c)) * size, 0);
  const line = (name: keyof typeof fonts, size: number, x: number, baseline: number, text: string) => {
    const shown = simple.has(name)
      ? `(${text})`
      : `<${[...text].map((c) => fonts[name].encodeCharacter(c).toString(16).padStart(4, '0')).join('')}>`;
    return `BT /${name} ${size} Tf 1 0 0 1 ${x.toFixed(3)} ${(842 - baseline).toFixed(3)} Tm ${shown} Tj ET`;
  };
  const amount = (text: string, baseline: number) => line('A', 12, 500 - width('A', text, 12), baseline, text);
  const pointed = (text: string, baseline: number) => {
    const at = text.indexOf('.');
    return line('A', 12, 400 - width('A', text.slice(0, at), 12), baseline, text);
  };
  const content = [
    '0.85 g 430 656 80 20 re f 0 g',
    line('A', 24, 72, 100, 'Invoice 2026'),
    amount('1,250.00', 160),
    amount('980.50', 180),
    amount('12.75', 200),
    line('A', 12, 72, 240, 'Total due'),
    '0 0 1 RG 1 w 72 596 m 200 596 l S 0 G',
    line('Tinos', 18, 297.5 - width('Tinos', 'Centred heading', 18) / 2, 300, 'Centred heading'),
    pointed('3.5', 380),
    pointed('14.25', 400),
    line('Helv', 12, 72, 460, 'Plain Helvetica text'),
    line('Times', 12, 72, 500, 'Times copy one'),
    line('B', 12, 72, 540, 'Zebra 7'),
    line('B', 12, 72, 560, 'Invoices 2026'),
  ].join('\n');
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content));
  // View x is user y and view y is user x on a page turned 90 degrees, so a quarter turn makes the text upright.
  const turned = `BT /A 12 Tf 0 1 -1 0 100 72 Tm <${[...'Rotated page line'].map((c) => fonts.A.encodeCharacter(c).toString(16).padStart(4, '0')).join('')}> Tj ET`;
  doc.insertPage(-1, doc.addPage(A4, 90, resources, turned));
  doc.subsetFonts();
  for (const f of Object.values(fonts)) f.destroy();
  return doc;
}

/**
 * type3.pdf: Chrome's Save as PDF writes Apple's system font as Type 3 fonts whose glyphs are filled paths. A4, one
 * page; every font is an indirect Type 3 dictionary (so MuPDF names it `Type3 (<n> 0 R)`) with
 * `/FontMatrix [1/2048 0 0 -1/2048 0 0]` (glyph space y down), `/Widths` 1100 for letters and 560 for the space, an
 * `/Encoding` of `/Differences` naming `g<code>`, `/CharProcs`, a one byte `/ToUnicode`, a descriptor with `/FontName`
 * and no `/Resources`. All lines are 24 pt at x 72 (view baselines in brackets):
 * - `Hello world` (100): one face `ABCDEF+.SFNS-Regular` split over two fonts, R1 (codes 1 H, 2 l, 3 o, 4 space, 5 w) and
 *   R2 (1 e, 2 r, 3 d); code 1 is `H` in R1 and `e` in R2, and the font switches in the middle of the word;
 * - `Bold` (160): face `ABCDEF+.SFNS-Bold` of one font, B1 (1 B, 2 o, 3 l, 4 d; ForceBold), whose `o` and `l` differ from R1's;
 * - `II` (220): `GHIJKL+Bitmap`, whose glyph is an inline image (not eligible);
 * - `CC` (280): `MNOPQR+Colour`, whose glyph is a `d0` procedure with its own colour (not eligible).
 * The glyphs are plain rectangles, one uses `m l c h f`, one `v` and `y`, `o` is two nested rectangles filled with `f*`,
 * the space is an empty `d1`.
 */
function type3(): PDFDocument {
  const doc = new PDFDocument();
  const rect = (x: number, y: number, w: number, h: number) => `${x} ${y} ${w} ${h} re f`;
  const d1 = (top: number, wx = 1100) => `${wx} 0 0 ${top} 1000 0 d1`;
  const H = `${d1(-1400)} ${rect(100, -1400, 200, 1400)} ${rect(800, -1400, 200, 1400)} ${rect(300, -800, 500, 200)}`;
  const l = `${d1(-1400)} ${rect(100, -1400, 200, 1400)}`;
  const o = `${d1(-1000)} 100 -1000 800 1000 re 300 -800 400 600 re f*`;
  const w = `${d1(-1000)} 0 -1000 m 200 -1000 l 500 -300 l 800 -1000 l 1000 -1000 l 700 0 l 300 0 l h f`;
  const e = `${d1(-1000)} 100 -500 m 100 -1000 l 900 -1000 l 900 -500 l 900 -200 700 0 500 0 c 300 0 100 -200 100 -500 c h f`;
  const r = `${d1(-1000)} 100 0 m 100 -1000 l 400 -1000 l 600 -1000 900 -800 v 900 -700 400 -600 y 300 -600 l 300 0 l h f`;
  const d = `${d1(-1400)} ${rect(100, -1000, 600, 1000)} ${rect(700, -1400, 200, 1400)}`;
  const space = '560 0 0 0 0 0 d1';
  const B = `${d1(-1400)} ${rect(100, -1400, 200, 1400)} ${rect(300, -1400, 600, 200)} ${rect(300, -800, 600, 200)} ${rect(300, -200, 600, 200)}`;
  const boldO = `${d1(-1000)} 50 -1000 900 1000 re 400 -700 200 400 re f*`;
  const boldL = `${d1(-1400)} ${rect(50, -1400, 400, 1400)}`;
  const boldD = `${d1(-1400)} ${rect(50, -1000, 700, 1000)} ${rect(650, -1400, 300, 1400)}`;
  const bitmap = `${d1(-1400)} q 1000 0 0 1400 0 -1400 cm BI /IM true /W 8 /H 8 /BPC 1 ID AAAAAAAA EI Q`;
  const colour = `1100 0 d0 1 0 0 rg ${rect(100, -1400, 200, 1400)}`;

  const font = (name: string, flags: number, glyphs: [number, string, string, number?][]): PDFObject => {
    const first = Math.min(...glyphs.map((g) => g[0]));
    const last = Math.max(...glyphs.map((g) => g[0]));
    const widths = Array.from({ length: last - first + 1 }, (_, i) => glyphs.find((g) => g[0] === first + i)?.[3] ?? 1100);
    const procs: Record<string, PDFObject> = {};
    for (const [code, , proc] of glyphs) procs[`g${code}`] = doc.addStream(proc, {});
    const unicode = glyphs.map(([code, ch]) => `<${code.toString(16).padStart(2, '0')}> <${ch.codePointAt(0)!.toString(16).padStart(4, '0')}>`).join('\n');
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${glyphs.length} beginbfchar\n${unicode}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
    return doc.addObject({
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, -1500, 1200, 500],
      FontMatrix: [1 / 2048, 0, 0, -1 / 2048, 0, 0],
      FirstChar: first,
      LastChar: last,
      Widths: widths,
      Encoding: { Type: 'Encoding', Differences: [first, ...Array.from({ length: last - first + 1 }, (_, i) => doc.newName(`g${first + i}`))] },
      CharProcs: procs,
      ToUnicode: doc.addStream(cmap, {}),
      FontDescriptor: doc.addObject({ Type: 'FontDescriptor', FontName: doc.newName(name), Flags: flags, FontBBox: [0, -1500, 1200, 500], ItalicAngle: 0, Ascent: 1500, Descent: -500, CapHeight: 1400, StemV: 80 }),
    });
  };
  const fonts = {
    R1: font('ABCDEF+.SFNS-Regular', 32, [[1, 'H', H], [2, 'l', l], [3, 'o', o], [4, ' ', space, 560], [5, 'w', w]]),
    R2: font('ABCDEF+.SFNS-Regular', 32, [[1, 'e', e], [2, 'r', r], [3, 'd', d]]),
    B1: font('ABCDEF+.SFNS-Bold', 32 | (1 << 18), [[1, 'B', B], [2, 'o', boldO], [3, 'l', boldL], [4, 'd', boldD]]),
    Bm: font('GHIJKL+Bitmap', 32, [[1, 'I', bitmap]]),
    Co: font('MNOPQR+Colour', 32, [[1, 'C', colour]]),
  };
  const resources = doc.addObject({ Font: fonts });
  const at = (baseline: number) => `1 0 0 1 72 ${842 - baseline} Tm`;
  const content = [
    `BT /R1 24 Tf ${at(100)} <01> Tj /R2 24 Tf <01> Tj /R1 24 Tf <0202 03 04 05 03> Tj /R2 24 Tf <02> Tj /R1 24 Tf <02> Tj /R2 24 Tf <03> Tj ET`,
    `BT /B1 24 Tf ${at(160)} <01 02 03 04> Tj ET`,
    `BT /Bm 24 Tf ${at(220)} <0101> Tj ET`,
    `BT /Co 24 Tf ${at(280)} <0101> Tj ET`,
  ].join('\n');
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content));
  return doc;
}

/**
 * `images: false` skips the photo and PNG fixtures (about 3 s of encoding). Unit tests must not read
 * image fixtures from disk; they import the generators above instead. The e2e setup keeps them.
 */
export function makeFixtures({ images = true }: { images?: boolean } = {}): void {
  mkdirSync(OUT, { recursive: true });
  const plainBytes = save(plain(), 'compress');
  write('plain.pdf', plainBytes);
  write('rotated.pdf', save(build(['Leaflet rotated fixture'], A4, 90), 'compress'));
  // A page box that doesn't start at 0,0, upright and turned a quarter the other way.
  write('offset.pdf', save(build(['Offset'], [100, 50, 400, 300]), 'compress'));
  write('offset-rotated.pdf', save(build(['Offset'], [100, 50, 400, 300], 270), 'compress'));
  write('offset-rotated-90.pdf', save(build(['Offset'], [100, 50, 400, 300], 90), 'compress'));
  write('rotated-180.pdf', save(build(['Upside down'], A4, 180), 'compress'));
  write('leaky.pdf', save(leaky(), 'compress'));
  // Graphics state left open (two q never restored), and restored once too often.
  write('open-q.pdf', save(withContent(`q 2 0 0 2 0 0 cm q 1 0 0 rg ${textContent('Open (q)')}`), 'compress'));
  // An unmatched Q right after a scale and a fill, then text: MuPDF resets to the initial state there.
  write('reset-Q.pdf', save(withContent(`2 0 0 2 0 0 cm 1 0 0 rg Q ${textContent('Reset')}`), 'compress'));
  write('extra-Q.pdf', save(withContent(`${textContent('Extra Q')} Q Q 2 0 0 2 0 0 cm`), 'compress'));
  write('inherited-resources.pdf', save(inheritedResources(), 'compress'));
  write('leaflet-name.pdf', save(leafletName(), 'compress'));
  write('embedded-fonts.pdf', save(embeddedFonts(), 'compress'));
  write('edit.pdf', save(edit(), 'compress'));
  write('type3.pdf', save(type3(), 'compress'));
  write('tagged.pdf', save(tagged(), 'compress'));
  write('markup.pdf', save(markup(), 'compress'));
  write('redact.pdf', save(redact(), 'compress'));
  write('user-password.pdf', save(plain(), 'encrypt=aes-256,user-password=open1,owner-password=own1'));
  write('owner-restricted.pdf', save(plain(), 'encrypt=aes-128,owner-password=own2,permissions=-3904'));
  write('signed.pdf', save(signed(), 'compress'));
  write('signed-certified.pdf', save(signedCertified(), 'compress'));
  write('form.pdf', save(form(), 'compress'));
  write('flat-form.pdf', save(flatForm(), 'compress'));
  write('form-hybrid.pdf', save(formHybrid(), 'compress'));
  write('xfa-dynamic.pdf', save(xfaDynamic(), 'compress'));
  write('xfa-hybrid.pdf', save(xfaHybrid(), 'compress'));
  write('revised.pdf', revised());
  write('large.pdf', save(build(Array.from({ length: 300 }, (_, i) => `Page ${i + 1}`)), 'compress'));
  write('huge-page.pdf', save(build(['Huge page'], [0, 0, 14400, 14400]), 'compress'));
  write('truncated.pdf', plainBytes.slice(0, plainBytes.length - 200));
  write('broken-page-tree.pdf', save(brokenPageTree(), ''));
  write('cyclic-fields.pdf', save(cyclicFields(), ''));
  write('no-pages.pdf', save(new PDFDocument(), ''));
  if (images) {
    const wide = photo6000(false);
    write('photo-exif6.jpg', photoExif6());
    write('photo-6000.jpg', wide);
    write('photo-6000-exif6.jpg', withSegment(wide, exifSegment()));
    write('alpha.png', alphaPng());
    write('big.png', bigPng());
    write('signature-photo.jpg', signaturePhoto());
  }
  write('not-a-pdf.pdf', 'hello');
  write('empty.pdf', new Uint8Array(0));
}

/** Vitest globalSetup entry point. */
export default function setup(): void {
  makeFixtures({ images: false });
}
