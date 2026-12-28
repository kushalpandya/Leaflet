// SPDX-License-Identifier: AGPL-3.0-only
// Generates every fixture PDF into tests/fixtures/out/ with MuPDF, so no binary test files live in git.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  write('markup.pdf', save(markup(), 'compress'));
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
  write('photo-exif6.jpg', photoExif6());
  write('photo-6000.jpg', photo6000(false));
  write('photo-6000-exif6.jpg', photo6000(true));
  write('alpha.png', alphaPng());
  write('big.png', bigPng());
  write('signature-photo.jpg', signaturePhoto());
  write('not-a-pdf.pdf', 'hello');
  write('empty.pdf', new Uint8Array(0));
}

/** Vitest globalSetup entry point. */
export default function setup(): void {
  makeFixtures();
}
