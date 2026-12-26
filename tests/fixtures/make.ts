// SPDX-License-Identifier: AGPL-3.0-only
// Generates every fixture PDF into tests/fixtures/out/ with MuPDF, so no binary test files live in git.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Font, PDFDocument } from 'mupdf';

const OUT = fileURLToPath(new URL('./out/', import.meta.url));
const A4: [number, number, number, number] = [0, 0, 595, 842];

function textContent(text: string): string {
  return `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
}

/** A new document with one page per entry of `texts`, all sharing a Helvetica resource. */
function build(texts: string[], box = A4, rotate: 0 | 90 = 0): PDFDocument {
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

export function makeFixtures(): void {
  mkdirSync(OUT, { recursive: true });
  const plainBytes = save(plain(), 'compress');
  write('plain.pdf', plainBytes);
  write('rotated.pdf', save(build(['Leaflet rotated fixture'], A4, 90), 'compress'));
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
