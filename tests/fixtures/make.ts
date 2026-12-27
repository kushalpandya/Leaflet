// SPDX-License-Identifier: AGPL-3.0-only
// Generates every fixture PDF into tests/fixtures/out/ with MuPDF, so no binary test files live in git.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Font, PDFDocument, type PDFObject } from 'mupdf';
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

function write(name: string, bytes: Uint8Array | string): void {
  writeFileSync(OUT + name, bytes);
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

export function makeFixtures(): void {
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
  write('tagged.pdf', save(tagged(), 'compress'));
  write('user-password.pdf', save(plain(), 'encrypt=aes-256,user-password=open1,owner-password=own1'));
  write('owner-restricted.pdf', save(plain(), 'encrypt=aes-128,owner-password=own2,permissions=-3904'));
  write('signed.pdf', save(signed(), 'compress'));
  write('xfa-dynamic.pdf', save(xfaDynamic(), 'compress'));
  write('xfa-hybrid.pdf', save(xfaHybrid(), 'compress'));
  write('revised.pdf', revised());
  write('large.pdf', save(build(Array.from({ length: 300 }, (_, i) => `Page ${i + 1}`)), 'compress'));
  write('huge-page.pdf', save(build(['Huge page'], [0, 0, 14400, 14400]), 'compress'));
  write('truncated.pdf', plainBytes.slice(0, plainBytes.length - 200));
  write('broken-page-tree.pdf', save(brokenPageTree(), ''));
  write('cyclic-fields.pdf', save(cyclicFields(), ''));
  write('no-pages.pdf', save(new PDFDocument(), ''));
  write('not-a-pdf.pdf', 'hello');
  write('empty.pdf', new Uint8Array(0));
}

/** Vitest globalSetup entry point. */
export default function setup(): void {
  makeFixtures();
}
