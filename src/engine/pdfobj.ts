// SPDX-License-Identifier: AGPL-3.0-only
// Small helpers over MuPDF's PDF objects, shared by the engine's MuPDF-side files.
import type { PDFDocument, PDFObject } from 'mupdf';

/** Deepest chain of /Parent links or /Kids walked from one node, a guard against loops in damaged files. */
export const MAX_DEPTH = 64;
/** Keys that hold replacement text for marked content and structure elements. */
export const REPLACEMENT_KEYS = ['ActualText', 'Alt', 'E'];

/** Destroys every object, even when one of the destroys throws (the first error is rethrown). */
export function release(...objects: { destroy(): void }[]): void {
  let failed: unknown = null;
  for (const o of objects) {
    try {
      o.destroy();
    } catch (e) {
      failed ??= e;
    }
  }
  if (failed !== null) throw failed;
}

/** The object itself when `obj` is a reference to it (a missing entry stays null, which can't be resolved). */
export const direct = (obj: PDFObject): PDFObject => (obj.isNull() ? obj : obj.resolve());

/** The object number of a reference, or null for a direct object. */
export const numberOf = (obj: PDFObject): number | null => (obj.isIndirect() ? obj.asIndirect() : null);

/** The entries of an array as stored (references stay references); none for anything else. */
export function items(array: PDFObject): PDFObject[] {
  const out: PDFObject[] = [];
  const a = direct(array);
  if (a.isArray()) for (let i = 0; i < a.length; i++) out.push(a.get(i));
  return out;
}

/** The kids of a structure node, as stored: an array's entries, a single kid, or none. */
export function kidsOf(holder: PDFObject): PDFObject[] {
  const k = holder.get('K');
  const d = direct(k);
  return d.isArray() ? items(d) : d.isNull() ? [] : [k];
}

/** A new array of `entries`. */
export function arrayOf(doc: PDFDocument, entries: PDFObject[]): PDFObject {
  const array = doc.newArray();
  for (const e of entries) array.push(e);
  return array;
}

/** A new dictionary with the entries of `dict` that `keep` accepts. */
export function copyOf(doc: PDFDocument, dict: PDFObject, keep: (key: string) => boolean = () => true): PDFObject {
  const out = doc.newDictionary();
  const d = direct(dict);
  if (d.isDictionary()) d.forEach((v, k) => keep(String(k)) && out.put(k, v));
  return out;
}

/** The decoded bytes of `streams` joined with new lines. Throws `unreadable-content` when one can't be read: a redaction must never go on with content it couldn't clean. */
export function readAll(streams: PDFObject[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const stream of streams) {
    try {
      const buf = stream.readStream();
      try {
        chunks.push(buf.asUint8Array().slice(), new Uint8Array([10]));
      } finally {
        buf.destroy();
      }
    } catch (e) {
      throw new Error(`unreadable-content: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** The /Contents streams of a page, in order. */
export function contentStreams(page: PDFObject): PDFObject[] {
  const contents = page.get('Contents');
  if (contents.isNull()) return [];
  return direct(contents).isArray() ? items(contents) : [contents];
}

export const subtypeOf = (dict: PDFObject): string => {
  const s = dict.get('Subtype');
  return s.isName() ? s.asName() : '';
};

/**
 * The field a widget belongs to: the widget itself when it has a /T (a merged widget), else the first
 * ancestor, by /Parent, that does (or the topmost one reached).
 */
export function terminalField(widget: PDFObject): PDFObject {
  let node = widget;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (!direct(node).get('T').isNull()) return node;
    const parent = direct(node).get('Parent');
    if (parent.isNull() || !direct(parent).isDictionary()) return node;
    node = parent;
  }
  return node;
}
