// SPDX-License-Identifier: AGPL-3.0-only
// Opening, unlocking, describing and saving PDFs. Pure functions over MuPDF objects, tested in Node.
import { Document, Font, PDFDocument, PDFObject } from 'mupdf';
import { drawObjects } from './draw';
import { applyFormValues, flattenForm, readFormWidgets } from './forms';
import { applyRemovals, removeText } from './redact';
import { findRestorable, pageGeometry, removeRecords, stripPages } from './record';
import { cutIds } from './removal';
import { isTagged, TaggingError } from './structure';
import { isRedact, type DocInfo, type FormValue, type OpenOutcome, type PageObject, type PageSize, type TextObject, type XfaKind } from './types';

/** Full rewrite: drops earlier revisions, unused objects and any encryption. Never incremental. */
const SAVE_OPTIONS = 'garbage=compact,compress,encrypt=none';

/** Deepest field tree Leaflet walks; guards against absurdly nested fields in damaged files. */
const MAX_FIELD_DEPTH = 32;

/** What opening gives: the document, the outcome, and the object numbers of the form widgets a render hides (see `readFormWidgets`). */
export type Opened = { doc: PDFDocument | null; outcome: OpenOutcome; hidden: Set<number> };

export function openPdf(bytes: Uint8Array): Opened {
  const notPdf = { doc: null, outcome: { status: 'unsupported', reason: 'not-pdf' }, hidden: new Set<number>() } as const;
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
    if (doc.needsPassword()) return { doc, outcome: { status: 'needs-password' }, hidden: new Set() };
    if (doc.countPages() === 0) {
      doc.destroy();
      return notPdf;
    }
    if (xfaKind(doc) === 'dynamic') {
      doc.destroy();
      return { doc: null, outcome: { status: 'unsupported', reason: 'xfa' }, hidden: new Set() };
    }
    const { info, hidden } = describeForm(doc, false);
    return { doc, outcome: { status: 'ok', info }, hidden };
  } catch {
    doc.destroy();
    return notPdf;
  }
}

/** Tries a password. Returns null when it's wrong, so the caller can ask again. */
export function unlock(doc: PDFDocument, password: string): DocInfo | null {
  return unlockForm(doc, password)?.info ?? null;
}

/** `unlock`, and with the document's info the object numbers of the form widgets a render hides. */
export function unlockForm(doc: PDFDocument, password: string): { info: DocInfo; hidden: Set<number> } | null {
  if (doc.authenticatePassword(password) === 0) return null;
  return describeForm(doc, true);
}

export function describe(doc: PDFDocument, wasEncrypted: boolean): DocInfo {
  return describeForm(doc, wasEncrypted).info;
}

/** `describe`, and the object numbers of the widgets its `fields` list (the ones a render hides). */
export function describeForm(doc: PDFDocument, wasEncrypted: boolean): { info: DocInfo; hidden: Set<number> } {
  const pages = pageSizes(doc);
  const form = readFormWidgets(doc);
  const info: DocInfo = {
    pageCount: pages.length,
    pages,
    wasEncrypted,
    // MuPDF's PERMISSION_EDIT constant is misspelled in this version, so the literal is used.
    restricted: !doc.hasPermission('edit'),
    signed: isSigned(doc),
    xfa: xfaKind(doc),
    repaired: doc.wasRepaired(),
    restorable: findRestorable(doc),
    fields: form.fields,
  };
  return { info, hidden: form.widgets };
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
 * The `restored` pages (which the open document shows without Leaflet's earlier drawing) are stripped
 * of it first; every other record is removed, so the old drawing on pages not restored stays as
 * ordinary content and no stale record is left behind. Redaction and whiteout boxes are applied to the copy
 * (see redact.ts) before the items are drawn: the items under a box (`cutIds`) are drawn first as ordinary,
 * unrecorded content so the removal cuts them too, then `applyRemovals`, then the other items, recorded as
 * always (a box is never recorded). If adding the boxes to a tagged PDF's
 * structure fails, the save is redone on a fresh copy without tagging: the boxes are drawn, record
 * `struct: false`. (Taking a restored page's old elements out never fails a save: `stripPages`
 * leaves elements it can't take out where they are.) `images` holds the encoded bytes of every
 * picture by hash; one the objects need that is missing fails the save with `missing-image:<hash>`.
 * `form.fields` are written into the copy's fields after the redaction (so a field a box removed never
 * gets its value) and before Leaflet's items are drawn; `form.flatten` then bakes the form into the pages
 * (see forms.ts), so the record's wrapping streams stay outermost and the items still restore.
 * Edited lines (text boxes with a `source`, see "Edit existing text" in AGENTS.md) first lose their original glyphs
 * (`removeText`, every one including those a box cuts); then they are drawn, in the document's own fonts where
 * `textLayout` says so (`embedded`: a `Font` per program id, `missing-font:<id>` when one is missing), as ordinary
 * unrecorded, untagged content (the ones a box cuts with the other cut items, so the box removes them too).
 */
export function saveWithObjects(
  original: Uint8Array,
  objects: PageObject[],
  fonts: Map<string, Font>,
  restored: number[],
  images: Map<string, Uint8Array>,
  form: { fields?: FormValue[]; flatten?: boolean } = {},
  embedded: Map<string, Font> = new Map(),
): Uint8Array {
  const boxes = objects.filter(isRedact);
  const cut = cutIds(objects);
  // Edited lines of the page's own text, apart: their originals are removed first and they are drawn unrecorded.
  const edits = objects.filter((o): o is TextObject => o.type === 'text' && o.source !== undefined);
  const isEdit = (o: PageObject) => o.type === 'text' && o.source !== undefined;
  const under = objects.filter((o) => cut.has(o.id));
  const keptEdits = objects.filter((o) => isEdit(o) && !cut.has(o.id));
  const kept = objects.filter((o) => !isRedact(o) && !cut.has(o.id) && !isEdit(o));
  const attempt = (tag: boolean) => {
    const copy = new PDFDocument(original);
    try {
      if (copy.needsPassword()) throw new Error('The original document is still locked');
      stripPages(copy, restored);
      removeRecords(copy);
      removeText(copy, edits);
      if (boxes.length > 0) {
        // The items under a box are drawn into the page as ordinary content first, so the redaction cuts them too.
        drawObjects(copy, under, fonts, images, false, false, embedded);
        applyRemovals(copy, boxes, tag && isTagged(copy));
      }
      if (form.fields && form.fields.length > 0) applyFormValues(copy, form.fields);
      if (form.flatten) flattenForm(copy);
      // Edited lines are ordinary page text once saved: untagged and unrecorded, inside the recorded streams of the rest.
      drawObjects(copy, keptEdits, fonts, images, false, false, embedded);
      drawObjects(copy, kept, fonts, images, tag);
      return savePdf(copy);
    } finally {
      copy.destroy();
    }
  };
  try {
    return attempt(true);
  } catch (e) {
    // A structure tree that can't take the boxes never stops a save: draw them untagged, on a fresh copy.
    if (!(e instanceof TaggingError)) throw e;
    return attempt(false);
  }
}

function pageSizes(doc: PDFDocument): PageSize[] {
  const sizes: PageSize[] = [];
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    const page = doc.loadPage(i);
    try {
      sizes.push(pageGeometry(page));
    } finally {
      page.destroy();
    }
  }
  return sizes;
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

/** Signed: a signature field with a value, /SigFlags saying signatures exist, or a certification signature (/Perms /DocMDP). */
function isSigned(doc: PDFDocument): boolean {
  if (!doc.getTrailer().get('Root', 'Perms', 'DocMDP').isNull()) return true;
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
