// SPDX-License-Identifier: AGPL-3.0-only
// The hidden record of what Leaflet drew on a page: written on save, read and stripped on open.
// It lives in the page's /PieceInfo /Leaflet /Private, a stream of JSON. A page is restorable only
// while its record still describes it: the two streams Leaflet added are still the first and last
// of /Contents (checked by fingerprint) and the page's rotation and box are as they were.
import { Matrix, Rect, type PDFDocument, type PDFObject, type PDFPage } from 'mupdf';
import { parseObject } from './objects';
import { sha256Hex } from './sha256';
import { TaggingError, untagPage } from './structure';
import type { PageObject, PageSize, RestorablePage } from './types';

export const RECORD_VERSION = 1;
/** The longest record (decoded) that is read; a longer one is ignored. */
export const RECORD_MAX_BYTES = 1_000_000;

/**
 * What a page's record holds. `before` and `after` are the SHA-256 (lowercase hex) of the decoded
 * bytes of the first and last /Contents streams Leaflet added, `fonts` the names it added to the
 * page's /Font dictionary, and `struct` whether it also added structure elements for the objects.
 */
export type PageRecord = {
  v: 1;
  objects: Omit<PageObject, 'page'>[];
  page: { rotate: 0 | 90 | 180 | 270; box: [number, number, number, number] };
  before: string;
  after: string;
  fonts: string[];
  struct: boolean;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** The page's rotation from its transform: where user space x points once shown (y down). */
function rotationOf([a, b]: Matrix): PageSize['rotate'] {
  if (a > 0.5) return 0;
  if (b > 0.5) return 90;
  if (a < -0.5) return 180;
  return 270;
}

/** The page as shown: size in points after /Rotate, the rotation, and the shown box in user space. */
export function pageGeometry(page: PDFPage): PageSize {
  // Bounds already account for /Rotate.
  const bounds = page.getBounds();
  const [x0, y0, x1, y1] = bounds;
  // The transform maps user space to the page as shown; its inverse gives the shown box in user space.
  const ctm = page.getTransform();
  const [ux0, uy0, ux1, uy1] = Rect.transform(bounds, Matrix.invert(ctm));
  return {
    width: round2(x1 - x0),
    height: round2(y1 - y0),
    rotate: rotationOf(ctm),
    box: [round2(ux0), round2(uy0), round2(ux1), round2(uy1)],
  };
}

/** `D:YYYYMMDDHHmmSSZ`, the PDF date form, for now. */
function pdfDate(): string {
  return `D:${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;
}

/** The object itself when `obj` is a reference to it (a missing entry stays null, which can't be resolved). */
function direct(obj: PDFObject): PDFObject {
  return obj.isNull() ? obj : obj.resolve();
}

/** The page's /PieceInfo as a dictionary of its own (so a dictionary shared with another page is never changed), without Leaflet's entry. */
function ownPieceInfo(doc: PDFDocument, page: PDFObject): PDFObject {
  const info = doc.newDictionary();
  const old = direct(page.get('PieceInfo'));
  if (old.isDictionary()) {
    old.forEach((v, k) => {
      if (k !== 'Leaflet') info.put(k, v);
    });
  }
  return info;
}

/** Writes `record` as the page's /PieceInfo /Leaflet (keeping other applications' entries) and stamps /LastModified. */
export function writeRecord(doc: PDFDocument, page: PDFObject, record: PageRecord): void {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  // A record that would be ignored on reading isn't worth the bytes: the page simply stays drawn content.
  if (bytes.length > RECORD_MAX_BYTES) return;
  const date = doc.newString(pdfDate());
  const entry = doc.newDictionary();
  entry.put('LastModified', date);
  entry.put('Private', doc.addStream(bytes, {}));
  const info = ownPieceInfo(doc, page);
  info.put('Leaflet', entry);
  page.put('PieceInfo', info);
  page.put('LastModified', date);
}

/** The decoded bytes of a stream, or null when it is longer than `max`. */
function decoded(stream: PDFObject, max = Infinity): Uint8Array | null {
  const buf = stream.readStream();
  try {
    return buf.getLength() > max ? null : buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The record's fields once checked, or null when anything is missing or of the wrong kind. The objects are parsed (page 0). */
function checked(value: unknown): { record: PageRecord; objects: PageObject[] } | null {
  if (!isRecord(value) || value.v !== RECORD_VERSION) return null;
  const { objects, page, before, after, fonts, struct } = value;
  if (!Array.isArray(objects) || !isRecord(page)) return null;
  if (typeof before !== 'string' || typeof after !== 'string' || typeof struct !== 'boolean') return null;
  // Only names Leaflet gives its fonts are ever removed from a page.
  if (!Array.isArray(fonts) || !fonts.every((f) => typeof f === 'string' && /^Leaflet\d+$/.test(f))) return null;
  const parsed: PageObject[] = [];
  for (const o of objects) {
    const p = parseObject(o);
    if (!p) return null;
    parsed.push(p);
  }
  const { rotate, box } = page;
  if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) return null;
  if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const record: PageRecord = {
    v: 1,
    objects: parsed.map(({ page: _page, ...rest }) => rest),
    page: { rotate, box: box as PageRecord['page']['box'] },
    before,
    after,
    fonts: fonts as string[],
    struct,
  };
  return { record, objects: parsed };
}

/** The page's record and objects when the record is valid and still describes the page, else null. Never throws. */
function readRecord(doc: PDFDocument, index: number): { record: PageRecord; objects: PageObject[] } | null {
  try {
    const page = doc.findPage(index);
    // A stream is only a stream through its reference, so these are not resolved.
    const stream = page.get('PieceInfo', 'Leaflet', 'Private');
    if (!stream.isStream()) return null;
    const json = decoded(stream, RECORD_MAX_BYTES);
    if (!json) return null;
    const found = checked(JSON.parse(new TextDecoder().decode(json)));
    if (!found) return null;

    const contents = direct(page.get('Contents'));
    if (!contents.isArray() || contents.length < 2) return null;
    const first = contents.get(0);
    const last = contents.get(contents.length - 1);
    if (!first.isStream() || !last.isStream()) return null;
    const head = decoded(first);
    const tail = decoded(last);
    if (!head || !tail) return null;
    if (sha256Hex(head) !== found.record.before || sha256Hex(tail) !== found.record.after) return null;

    const loaded = doc.loadPage(index);
    try {
      const { rotate, box } = pageGeometry(loaded);
      const want = found.record.page;
      if (rotate !== want.rotate || box.some((n, i) => n !== want.box[i])) return null;
    } finally {
      loaded.destroy();
    }
    return { record: found.record, objects: found.objects.map((o) => ({ ...o, page: index })) };
  } catch {
    return null;
  }
}

/**
 * The pages whose record is valid and whose drawing is intact, with their objects (`page` set).
 * Reads only. An id already used by an earlier page (a page another app duplicated shares its
 * streams and record) becomes `<id>-p<page>` (page 1-based), then `-2`, `-3` while still taken.
 */
export function findRestorable(doc: PDFDocument): RestorablePage[] {
  const out: RestorablePage[] = [];
  const used = new Set<string>();
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    const found = readRecord(doc, i);
    if (!found) continue;
    const objects = found.objects.map((o) => {
      let id = o.id;
      if (used.has(id)) {
        const base = `${o.id}-p${i + 1}`;
        id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      }
      used.add(id);
      return id === o.id ? o : { ...o, id };
    });
    out.push({ page: i, objects });
  }
  return out;
}

/**
 * Takes Leaflet's drawing back out of each of `pages` that is restorable (others are skipped): the
 * first and last /Contents streams go, the record's fonts leave the page's /Font dictionary and the
 * record is removed; when the record says it tagged them, so do the page's structure elements (best effort: a failure there leaves them).
 * Dictionaries and arrays are replaced with copies, never changed in place, since
 * a page another app duplicated shares them with its twin.
 */
export function stripPages(doc: PDFDocument, pages: number[]): void {
  for (const index of new Set(pages)) {
    const found = readRecord(doc, index);
    if (!found) continue;
    const page = doc.findPage(index);
    if (found.record.struct) {
      try {
        untagPage(doc, page);
      } catch (e) {
        // Elements that can't be taken out stay, pointing at marked content that is gone: harmless, and no reason to fail.
        if (!(e instanceof TaggingError)) throw e;
      }
    }

    const old = direct(page.get('Contents'));
    const contents = doc.newArray();
    for (let i = 1; i < old.length - 1; i++) contents.push(old.get(i));
    page.put('Contents', contents);

    const inherited = direct(page.getInheritable('Resources'));
    if (inherited.isDictionary()) {
      const resources = doc.newDictionary();
      inherited.forEach((v, k) => resources.put(k, v));
      const fonts = doc.newDictionary();
      const was = direct(inherited.get('Font'));
      if (was.isDictionary()) {
        was.forEach((v, k) => {
          if (!found.record.fonts.includes(String(k))) fonts.put(k, v);
        });
      }
      resources.put('Font', fonts);
      page.put('Resources', resources);
    }

    dropRecord(doc, page);
  }
}

/** Removes the page's /PieceInfo /Leaflet, and /PieceInfo itself when nothing else is left in it. */
function dropRecord(doc: PDFDocument, page: PDFObject): void {
  if (page.get('PieceInfo', 'Leaflet').isNull()) return;
  const info = ownPieceInfo(doc, page);
  let empty = true;
  info.forEach(() => {
    empty = false;
  });
  if (empty) page.delete('PieceInfo');
  else page.put('PieceInfo', info);
}

/** Removes every page's Leaflet record, valid or not: a save writes fresh ones for the pages it draws. */
export function removeRecords(doc: PDFDocument): void {
  const count = doc.countPages();
  for (let i = 0; i < count; i++) dropRecord(doc, doc.findPage(i));
}
