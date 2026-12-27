// SPDX-License-Identifier: AGPL-3.0-only
// Opening, unlocking, describing and saving PDFs. Pure functions over MuPDF objects, tested in Node.
import { Document, Font, Matrix, PDFDocument, PDFObject, Rect } from 'mupdf';
import { drawObjects } from './draw';
import type { DocInfo, OpenOutcome, PageObject, PageSize, XfaKind } from './types';

/** Full rewrite: drops earlier revisions, unused objects and any encryption. Never incremental. */
const SAVE_OPTIONS = 'garbage=compact,compress,encrypt=none';

/** Deepest field tree Leaflet walks; guards against absurdly nested fields in damaged files. */
const MAX_FIELD_DEPTH = 32;

export function openPdf(bytes: Uint8Array): { doc: PDFDocument | null; outcome: OpenOutcome } {
  const notPdf = { doc: null, outcome: { status: 'unsupported', reason: 'not-pdf' } } as const;
  if (bytes.length === 0) return notPdf;

  let opened: Document;
  try {
    opened = Document.openDocument(bytes, 'application/pdf');
  } catch {
    return notPdf;
  }
  const doc = opened.asPDF();
  if (!doc) {
    opened.destroy();
    return notPdf;
  }
  // A damaged file can open (after repair) yet still throw while reading its pages or catalog.
  try {
    if (doc.needsPassword()) return { doc, outcome: { status: 'needs-password' } };
    if (doc.countPages() === 0) {
      doc.destroy();
      return notPdf;
    }
    if (xfaKind(doc) === 'dynamic') {
      doc.destroy();
      return { doc: null, outcome: { status: 'unsupported', reason: 'xfa' } };
    }
    return { doc, outcome: { status: 'ok', info: describe(doc, false) } };
  } catch {
    doc.destroy();
    return notPdf;
  }
}

/** Tries a password. Returns null when it's wrong, so the caller can ask again. */
export function unlock(doc: PDFDocument, password: string): DocInfo | null {
  if (doc.authenticatePassword(password) === 0) return null;
  return describe(doc, true);
}

export function describe(doc: PDFDocument, wasEncrypted: boolean): DocInfo {
  const pages = pageSizes(doc);
  return {
    pageCount: pages.length,
    pages,
    wasEncrypted,
    // MuPDF's PERMISSION_EDIT constant is misspelled in this version, so the literal is used.
    restricted: !doc.hasPermission('edit'),
    signed: isSigned(doc),
    xfa: xfaKind(doc),
    repaired: doc.wasRepaired(),
  };
}

export function savePdf(doc: PDFDocument): Uint8Array {
  const buf = doc.saveToBuffer(SAVE_OPTIONS);
  try {
    // Copy out of WebAssembly memory before the buffer is freed.
    return buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

/**
 * Saves `original` (the document's bytes, decrypted if it needed a password) with `objects` drawn
 * in. Works on a fresh copy, so every save starts from the original and the open document is left
 * as it was. Only Leaflet's own fonts are subset (drawObjects does that); the document's are untouched.
 */
export function saveWithObjects(original: Uint8Array, objects: PageObject[], fonts: Map<string, Font>): Uint8Array {
  const copy = new PDFDocument(original);
  try {
    if (copy.needsPassword()) throw new Error('The original document is still locked');
    drawObjects(copy, objects, fonts);
    return savePdf(copy);
  } finally {
    copy.destroy();
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pageSizes(doc: PDFDocument): PageSize[] {
  const sizes: PageSize[] = [];
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    const page = doc.loadPage(i);
    try {
      // Bounds already account for /Rotate.
      const bounds = page.getBounds();
      const [x0, y0, x1, y1] = bounds;
      // The transform maps user space to the page as shown; its inverse gives the shown box in user space.
      const ctm = page.getTransform();
      const [ux0, uy0, ux1, uy1] = Rect.transform(bounds, Matrix.invert(ctm));
      sizes.push({
        width: round2(x1 - x0),
        height: round2(y1 - y0),
        rotate: rotationOf(ctm),
        box: [round2(ux0), round2(uy0), round2(ux1), round2(uy1)],
      });
    } finally {
      page.destroy();
    }
  }
  return sizes;
}

/** The page's rotation from its transform: where user space x points once shown (y down). */
function rotationOf([a, b]: Matrix): PageSize['rotate'] {
  if (a > 0.5) return 0;
  if (b > 0.5) return 90;
  if (a < -0.5) return 180;
  return 270;
}

function acroForm(doc: PDFDocument): PDFObject {
  return doc.getTrailer().get('Root', 'AcroForm');
}

function xfaKind(doc: PDFDocument): XfaKind {
  const form = acroForm(doc);
  if (form.isNull() || form.get('XFA').isNull()) return 'none';
  const needsRendering = doc.getTrailer().get('Root', 'NeedsRendering');
  const fields = form.get('Fields');
  if ((!needsRendering.isNull() && needsRendering.asBoolean()) || !fields.isArray() || fields.length === 0) {
    return 'dynamic';
  }
  return 'hybrid';
}

function isSigned(doc: PDFDocument): boolean {
  const form = acroForm(doc);
  if (form.isNull()) return false;
  const sigFlags = form.get('SigFlags');
  if (sigFlags.isNumber() && (sigFlags.asNumber() & 1) !== 0) return true;
  return hasSignedField(form.get('Fields'), null, 0, new Set());
}

/**
 * Walks a Fields or Kids array looking for a signature field with a value. FT is inheritable.
 * `visited` holds the object numbers of fields already walked, so a field reached twice (a cycle,
 * or the same kid listed repeatedly) is skipped instead of walked again.
 */
function hasSignedField(fields: PDFObject, parentType: string | null, depth: number, visited: Set<number>): boolean {
  if (!fields.isArray() || depth > MAX_FIELD_DEPTH) return false;
  for (let i = 0; i < fields.length; i++) {
    const ref = fields.get(i);
    if (ref.isIndirect()) {
      const num = ref.asIndirect();
      if (visited.has(num)) continue;
      visited.add(num);
    }
    const field = ref.resolve();
    if (!field.isDictionary()) continue;
    const ft = field.get('FT');
    const type = ft.isName() ? ft.asName() : parentType;
    if (type === 'Sig' && !field.get('V').isNull()) return true;
    if (hasSignedField(field.get('Kids'), type, depth + 1, visited)) return true;
  }
  return false;
}
