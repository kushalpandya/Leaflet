// SPDX-License-Identifier: AGPL-3.0-only
// Applies redaction and whiteout boxes to a fresh copy of a document, in the worker. MuPDF's redaction
// removes the text glyphs, image pixels and line art under each box; this file removes what MuPDF
// leaves (annotations and form fields, replacement text, a page's thumbnail and other applications'
// data, originals kept alive by shared resources and structure references) and then draws the fills.
// Anything in doubt is removed, never kept: the point is that nothing under a box survives in the file.
import { PDFDocument, PDFPage, type Matrix, type PDFObject } from 'mupdf';
import { dropUnpaintedState, stripReplacementText } from './content';
import { appendContent, fill, invert, num, ownResources } from './draw';
import { arrayOf, contentStreams, copyOf, direct, items, kidsOf, MAX_DEPTH, numberOf, readAll, REPLACEMENT_KEYS, subtypeOf, terminalField } from './pdfobj';
import { pruneResources } from './prune';
import { overlaps, type Bounds } from './removal';
import type { RedactObject, TextObject } from './types';

/** A field's values: when one is an object of its own (a signature dictionary, a rich text stream), it is emptied too. */
const FIELD_VALUES = ['V', 'DV', 'RV'];

/** Deletes every key of a dictionary (and empties a stream): what is removed keeps nothing, whatever still refers to it. */
function empty(obj: PDFObject): void {
  const d = direct(obj);
  if (!d.isDictionary()) return;
  if (obj.isStream()) obj.writeStream(new Uint8Array(0));
  const keys: string[] = [];
  d.forEach((_v, k) => keys.push(String(k)));
  for (const k of keys) if (!obj.isStream() || k !== 'Length') d.delete(k);
}

/** A page with boxes: its object, its transform to view space and its boxes. */
type PageWork = { object: PDFObject; transform: Matrix; boxes: RedactObject[] };

/** An annotation on a page: where it is in its /Annots array, and its object number when it is a reference. */
type Annot = { entry: PDFObject; dict: PDFObject; num: number | null; bounds: Bounds | null };

/** A page's annotations with their rectangles mapped to view space through `transform`; `bounds` is null when the /Rect isn't four numbers. */
function annotationsOf(page: PDFObject, transform: Matrix): Annot[] {
  const [a, b, c, d, e, f] = transform;
  return items(page.get('Annots')).map((entry) => {
    const dict = direct(entry);
    const rect = dict.isDictionary() ? direct(dict.get('Rect')) : null;
    let bounds: Bounds | null = null;
    if (rect && rect.isArray() && rect.length === 4) {
      const n = [0, 1, 2, 3].map((i) => direct(rect.get(i)));
      if (n.every((v) => v.isNumber())) {
        const [x0, y0, x1, y1] = n.map((v) => v.asNumber());
        const xs: number[] = [];
        const ys: number[] = [];
        for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
          xs.push(a * x + c * y + e);
          ys.push(b * x + d * y + f);
        }
        bounds = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
      }
    }
    return { entry, dict, num: numberOf(entry), bounds };
  });
}

/** Every node of a field's tree (the field and, through /Kids, all below it): their object numbers, and the widgets among them. */
function fieldTree(field: PDFObject): { nodes: PDFObject[]; nums: Set<number> } {
  const nodes: PDFObject[] = [];
  const nums = new Set<number>();
  const seen = new Set<number>();
  const stack = [field];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const n = numberOf(node);
    if (n !== null) {
      if (seen.has(n)) continue;
      seen.add(n);
      nums.add(n);
    }
    const dict = direct(node);
    if (!dict.isDictionary()) continue;
    nodes.push(dict);
    stack.push(...items(dict.get('Kids')));
  }
  return { nodes, nums };
}

/**
 * Takes the annotations and fields a box touches out of the document: a widget removes its whole field
 * (every widget on every page, its place among its parent's /Kids, /AcroForm /Fields and /CO); any other
 * annotation, with its pop-up and, repeatedly, every annotation whose /Parent or /IRT is one removed.
 * Every /Annots array changed is replaced by a new array. Everything removed is then emptied (every key
 * deleted), and so is a removed field's value that is an object of its own, since an action's /Fields,
 * a Hide action's /T or /Root /Perms may still refer to them; /Root /Perms goes when it names one.
 * Returns the object numbers removed.
 */
function removeAnnotations(doc: PDFDocument, pages: Map<number, PageWork>): Set<number> {
  const gone = new Set<number>();
  const form = direct(doc.getTrailer().get('Root', 'AcroForm'));
  /** Emptied at the end, once every link through them has been followed. */
  const toEmpty: PDFObject[] = [];

  /** Takes a field out of the places that list it. */
  const unlistField = (field: PDFObject, nums: Set<number>): void => {
    let node = field;
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      const self = numberOf(node);
      const parent = direct(node).get('Parent');
      if (parent.isNull() || !direct(parent).isDictionary()) {
        if (form.isDictionary()) {
          const fields = form.get('Fields');
          form.put('Fields', arrayOf(doc, items(fields).filter((f) => !nums.has(numberOf(f) ?? -1) && numberOf(f) !== self)));
        }
        return;
      }
      const kids = items(direct(parent).get('Kids')).filter((k) => numberOf(k) !== self);
      direct(parent).put('Kids', arrayOf(doc, kids));
      if (kids.length > 0) return;
      // A parent left with no kids is removed as well.
      const p = numberOf(parent);
      if (p !== null) gone.add(p);
      toEmpty.push(parent);
      node = parent;
    }
  };

  const removeField = (widget: PDFObject): void => {
    const field = terminalField(widget);
    const { nodes, nums } = fieldTree(field);
    // The widget may sit outside the tree its /Parent chain found (a loop); it goes either way.
    const own = numberOf(widget);
    if (own !== null) nums.add(own);
    for (const n of nums) gone.add(n);
    toEmpty.push(...nodes, widget);
    unlistField(field, nums);
    // /CO lists fields by reference: calculation order must not name a field that is gone.
    if (form.isDictionary() && !form.get('CO').isNull()) form.put('CO', arrayOf(doc, items(form.get('CO')).filter((f) => !nums.has(numberOf(f) ?? -1))));
  };

  // Per page: the annotations a box overlaps, then everything that goes with them.
  for (const { object, transform, boxes } of pages.values()) {
    const annots = annotationsOf(object, transform);
    // An annotation whose /Rect is missing or not four numbers can't be placed, so it can't be shown clear of a box: it goes too.
    const hit = (a: Annot) => a.bounds === null || boxes.some((b) => overlaps(a.bounds!, { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height }));
    const removed = new Set<Annot>();
    const take = (a: Annot): void => {
      if (removed.has(a)) return;
      removed.add(a);
      if (a.num !== null) gone.add(a.num);
      // An entry that isn't a dictionary at all has nothing to follow.
      if (!a.dict.isDictionary()) return;
      if (subtypeOf(a.dict) === 'Widget') removeField(a.entry);
      else {
        // A pop-up shows its parent's text, so a removed pop-up takes its parent too; a note takes its pop-up.
        const popup = a.dict.get('Popup');
        const parent = a.dict.get('Parent');
        for (const other of annots) {
          if (other.num === null) continue;
          if (numberOf(popup) === other.num || (subtypeOf(a.dict) === 'Popup' && numberOf(parent) === other.num)) take(other);
        }
        toEmpty.push(a.dict);
      }
    };
    for (const a of annots) if (hit(a)) take(a);
    // Replies (/IRT) and children (/Parent) of anything removed, until nothing more goes.
    for (let changed = true; changed; ) {
      changed = false;
      for (const a of annots) {
        if (removed.has(a)) continue;
        const links = [numberOf(a.dict.get('IRT')), numberOf(a.dict.get('Parent'))];
        if (links.some((n) => n !== null && gone.has(n))) {
          take(a);
          changed = true;
        }
      }
    }
    if (removed.size > 0) object.put('Annots', arrayOf(doc, annots.filter((a) => !removed.has(a)).map((a) => a.entry)));
  }

  // A widget removed with its field may sit on any page, whether or not that page has a box.
  const count = gone.size > 0 ? doc.countPages() : 0;
  for (let i = 0; i < count; i++) {
    const page = doc.findPage(i);
    const annots = items(page.get('Annots'));
    if (annots.some((a) => gone.has(numberOf(a) ?? -1))) page.put('Annots', arrayOf(doc, annots.filter((a) => !gone.has(numberOf(a) ?? -1))));
  }

  // A value held as an object of its own (a signature dictionary) goes with its field; the rest is emptied in place.
  const emptied = new Set<number>(gone);
  const values = new Set<number>();
  for (const obj of toEmpty) {
    const d = direct(obj);
    if (!d.isDictionary()) continue;
    for (const key of FIELD_VALUES) {
      const value = d.get(key);
      const n = numberOf(value);
      if (n === null || values.has(n)) continue;
      emptied.add(n);
      values.add(n);
      empty(value);
    }
  }
  // Deleted outright too, so a value that isn't a dictionary (a string or name held as an object) keeps nothing either.
  for (const n of values) doc.deleteObject(n);
  for (const obj of toEmpty) empty(obj);
  // /Perms names a signature's dictionary (DocMDP, UR3): one that names anything emptied goes whole.
  const root = direct(doc.getTrailer().get('Root'));
  const perms = direct(root.get('Perms'));
  if (perms.isDictionary()) {
    let names = false;
    perms.forEach((v) => {
      if (emptied.has(numberOf(v) ?? -1)) names = true;
    });
    if (names) root.delete('Perms');
  }
  return gone;
}

/** `content` without replacement text and without pattern colours and graphics states nothing paints with; null when unchanged. Throws `unreadable-content` when it can't be tokenized. */
function cleanContent(content: Uint8Array): Uint8Array | null {
  const stripped = stripReplacementText(content);
  return dropUnpaintedState(stripped ?? content) ?? stripped;
}

/** Calls `visit` for every XObject `resources` lists, and for those every form lists in its own /Resources, each object once. */
function walkXObjects(resources: PDFObject, visit: (ref: PDFObject, dict: PDFObject) => void, seen: Set<number>, depth = 0): void {
  const list = direct(direct(resources).get('XObject'));
  if (!list.isDictionary() || depth > MAX_DEPTH) return;
  list.forEach((ref) => {
    const n = numberOf(ref);
    if (n !== null) {
      if (seen.has(n)) return;
      seen.add(n);
    }
    const dict = direct(ref);
    if (!dict.isDictionary()) return;
    visit(ref, dict);
    if (subtypeOf(dict) === 'Form') walkXObjects(dict.get('Resources'), visit, seen, depth + 1);
  });
}

/** `props` with any entry holding /ActualText, /Alt or /E replaced by a copy without them, as a new dictionary (null when there is no /Properties). */
function cleanProperties(doc: PDFDocument, props: PDFObject): PDFObject | null {
  const list = direct(props);
  if (!list.isDictionary()) return null;
  const out = doc.newDictionary();
  list.forEach((value, key) => {
    const d = direct(value);
    out.put(key, d.isDictionary() && REPLACEMENT_KEYS.some((k) => !d.get(k).isNull()) ? copyOf(doc, d, (k) => !REPLACEMENT_KEYS.includes(k)) : value);
  });
  return out;
}

/** Gives `holder` (a page or form with /Resources of its own) a copy whose /Properties hold no replacement text. A form with none uses its user's, which are cleaned there. */
function cleanHolderProperties(doc: PDFDocument, holder: PDFObject): void {
  if (!direct(holder.get('Resources')).isDictionary()) return;
  const resources = copyOf(doc, holder.get('Resources'));
  const props = cleanProperties(doc, holder.get('Resources', 'Properties'));
  if (props) resources.put('Properties', props);
  holder.put('Resources', resources);
}

/**
 * Cleans the reading structure of what the boxes cover: an element tied to a page with a box (its own or an
 * inherited /Pg, or an /MCR kid's) loses /ActualText, /Alt, /E and /T; an /OBJR kid goes when its object is a removed
 * annotation, or a picture or form the page used and the box page's redaction replaced. `keys` are what such an element
 * loses (by default all replacement text and the title: a box covers whatever an element says about it).
 */
function cleanStructure(doc: PDFDocument, boxPages: Set<number>, removed: Set<number>, victims: Set<number>, keys: string[] = [...REPLACEMENT_KEYS, 'T']): void {
  const root = direct(doc.getTrailer().get('Root', 'StructTreeRoot'));
  if (!root.isDictionary()) return;
  const seen = new Set<number>();
  /** An element being walked: the page it is tied to and the chain of elements above it. */
  type Visit = { node: PDFObject; pg: number | null; up: Up | null };
  type Up = { elem: PDFObject; up: Up | null };
  const stack: Visit[] = kidsOf(root).map((node) => ({ node, pg: null, up: null }));
  // A title (/T) can hold the covered text as well.
  const strip = (elem: PDFObject): void => {
    for (const key of keys) if (!elem.get(key).isNull()) elem.delete(key);
  };
  while (stack.length > 0) {
    const { node, pg, up } = stack.pop()!;
    const n = numberOf(node);
    if (n !== null) {
      if (seen.has(n)) continue;
      seen.add(n);
    }
    const elem = direct(node);
    if (!elem.isDictionary()) continue;
    const page = numberOf(elem.get('Pg')) ?? pg;
    let tied = page !== null && boxPages.has(page);
    const kept: PDFObject[] = [];
    let changed = false;
    for (const kid of kidsOf(elem)) {
      const k = direct(kid);
      if (!k.isDictionary()) {
        kept.push(kid);
        continue;
      }
      const type = k.get('Type');
      const name = type.isName() ? type.asName() : '';
      if (name === 'MCR') {
        const p = numberOf(k.get('Pg'));
        if (p !== null && boxPages.has(p)) tied = true;
        kept.push(kid);
      } else if (name === 'OBJR') {
        const target = numberOf(k.get('Obj'));
        const kidPg = numberOf(k.get('Pg')) ?? page;
        const dead = target !== null && (removed.has(target) || (kidPg !== null && boxPages.has(kidPg) && victims.has(target)));
        if (dead) {
          changed = true;
          // An element that pointed at something removed keeps no alternate text for it either.
          tied = true;
        } else kept.push(kid);
      } else {
        kept.push(kid);
        stack.push({ node: kid, pg: page, up: { elem, up } });
      }
    }
    if (changed) {
      if (kept.length === 0) elem.delete('K');
      else elem.put('K', kept.length === 1 && !direct(elem.get('K')).isArray() ? kept[0] : arrayOf(doc, kept));
    }
    if (tied) {
      strip(elem);
      // The elements above one tied to a box page sum up its text (a section's /ActualText), so they lose theirs too.
      for (let a = up; a; a = a.up) strip(a.elem);
    }
  }
}

/**
 * Replacement text, and pattern colours and graphics states nothing paints with any more, taken out of a redacted
 * page's content and of every form it reaches, once the page has resources of its own.
 */
function cleanPage(doc: PDFDocument, object: PDFObject): void {
  ownResources(doc, object);
  const streams = contentStreams(object);
  const clean = cleanContent(readAll(streams));
  if (clean) object.put('Contents', doc.addStream(clean, {}));
  walkXObjects(object.get('Resources'), (ref, dict) => {
    if (subtypeOf(dict) !== 'Form') return;
    const cleaned = cleanContent(readAll([ref]));
    if (cleaned) ref.writeStream(cleaned);
    cleanHolderProperties(doc, ref);
  }, new Set());
  cleanHolderProperties(doc, object);
}

/**
 * Removes everything under `boxes` from `doc` (a fresh copy, never the open document), then draws their fills:
 * 1. per page with boxes: the annotations and form fields they touch go; MuPDF's redaction removes the text,
 *    pixels and line art under them (from the page and its forms); replacement text (/ActualText, /Alt, /E) is
 *    taken out of the page's and its forms' marked content, and the page's thumbnail, other applications' data
 *    and metadata go;
 * 2. once: the structure tree loses replacement text and references to what was removed, /XFA goes, every
 *    page's resources are pruned to what its content uses, and the originals the redacted pages reached that
 *    nothing readable still draws are deleted;
 * 3. per page: each box's fill is appended as permanent content (an artifact in a tagged PDF).
 * Content a stream can't be read for fails the save (`unreadable-content`): it is never left unredacted.
 */
export function applyRemovals(doc: PDFDocument, boxes: RedactObject[], tagged: boolean): void {
  const count = doc.countPages();
  const byPage = new Map<number, RedactObject[]>();
  for (const box of boxes) {
    if (!Number.isInteger(box.page) || box.page < 0 || box.page >= count) throw new Error(`No page ${box.page + 1}`);
    byPage.set(box.page, [...(byPage.get(box.page) ?? []), box]);
  }
  const indexes = [...byPage.keys()].sort((a, b) => a - b);
  if (indexes.length === 0) return;

  // The annotations and fields first: their page geometry is the unredacted one.
  const work = new Map<number, PageWork>();
  for (const index of indexes) {
    const page = doc.loadPage(index);
    try {
      work.set(index, { object: doc.findPage(index), transform: page.getTransform(), boxes: byPage.get(index)! });
    } finally {
      page.destroy();
    }
  }
  const removed = removeAnnotations(doc, work);

  const victims = new Set<number>();
  const boxPages = new Set<number>();
  for (const index of indexes) {
    const { object, boxes: here } = work.get(index)!;
    const pageNumber = numberOf(object);
    // The structure tree is matched to pages by object number, so a page without one can't be cleaned: fail the save.
    if (pageNumber === null) throw new Error(`Page ${index + 1} is not an indirect object, so its structure can't be cleaned`);
    boxPages.add(pageNumber);

    // The XObjects the page reached before redaction: the originals, which MuPDF leaves where a shared dictionary lists them.
    walkXObjects(object.getInheritable('Resources'), (ref) => {
      const n = numberOf(ref);
      if (n !== null) victims.add(n);
    }, new Set());

    redactPage(doc, index, here);

    cleanPage(doc, object);

    for (const key of ['Thumb', 'PieceInfo', 'Metadata']) object.delete(key);
  }

  // Whatever the fills are drawn as, a structure tree that is there is cleaned (a save redone untagged still has one).
  cleanStructure(doc, boxPages, removed, victims);
  const form = direct(doc.getTrailer().get('Root', 'AcroForm'));
  if (form.isDictionary()) form.delete('XFA');
  pruneResources(doc, victims);

  for (const index of indexes) {
    const page = doc.loadPage(index);
    try {
      const toUser = invert(page.getTransform());
      const ops: string[] = [];
      for (const box of byPage.get(index)!) {
        const drawing = ['q', `${toUser.map(num).join(' ')} cm`, fill(box.fill), `${num(box.x)} ${num(box.y)} ${num(box.width)} ${num(box.height)} re`, 'f', 'Q'];
        ops.push(...(tagged ? ['/Artifact BMC', ...drawing, 'EMC'] : drawing));
      }
      ops.push('');
      appendContent(doc, work.get(index)!.object, ops);
    } finally {
      page.destroy();
    }
  }
}

/** MuPDF's redaction of one page: text glyphs touched, image pixels and line art touched, over every box. The annotations made are destroyed with the page. */
function redactPage(doc: PDFDocument, index: number, boxes: RedactObject[]): void {
  const page = doc.loadPage(index);
  const annots: { destroy(): void }[] = [];
  try {
    for (const box of boxes) {
      const annot = page.createAnnotation('Redact');
      annots.push(annot);
      annot.setRect([box.x, box.y, box.x + box.width, box.y + box.height]);
    }
    page.applyRedactions(false, PDFPage.REDACT_IMAGE_PIXELS, PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED, PDFPage.REDACT_TEXT_REMOVE);
  } finally {
    for (const a of annots) a.destroy();
    page.destroy();
  }
}

/** A removal square this wide (points) centred on each glyph's target: it touches that glyph's character box and no other (checked with lines set at 1.0 em). */
const TARGET_SIZE = 0.2;

/**
 * MuPDF's redaction of one page for the original glyphs of edited lines: one Redact annotation per target, a 0.2 pt
 * square, applied for text only (images and line art are kept). The annotations made are destroyed with the page.
 */
function redactGlyphs(doc: PDFDocument, index: number, targets: [number, number][]): void {
  const page = doc.loadPage(index);
  const annots: { destroy(): void }[] = [];
  try {
    const half = TARGET_SIZE / 2;
    for (const [x, y] of targets) {
      const annot = page.createAnnotation('Redact');
      annots.push(annot);
      annot.setRect([x - half, y - half, x + half, y + half]);
    }
    page.applyRedactions(false, PDFPage.REDACT_IMAGE_NONE, PDFPage.REDACT_LINE_ART_NONE, PDFPage.REDACT_TEXT_REMOVE);
  } finally {
    for (const a of annots) a.destroy();
    page.destroy();
  }
}

/**
 * Removes the original glyphs of edited lines (text boxes with a `source`, empty ones too) from `doc` (a fresh copy):
 * per page, ascending, MuPDF's text-only redaction at every target; then, as for a redaction box, the page gets its own
 * resources and its content and forms lose replacement text and unpainted state (so /ActualText holding the old words
 * can't come back through extraction), and its /Thumb, /PieceInfo and /Metadata go (as for a redaction box: another
 * application's private data, an Illustrator native copy for one, holds the old words; Leaflet's own record was taken out
 * before this runs and is written again after). Once: the structure tree loses /ActualText for those pages
 * (alt text and titles stay), and every page's resources are pruned so the originals nothing draws any more drop out.
 * Annotations and fields are left alone. Content a stream can't be read for fails the save.
 */
export function removeText(doc: PDFDocument, edits: TextObject[]): void {
  const count = doc.countPages();
  const byPage = new Map<number, [number, number][]>();
  for (const edit of edits) {
    if (!edit.source) continue;
    if (!Number.isInteger(edit.page) || edit.page < 0 || edit.page >= count) throw new Error(`No page ${edit.page + 1}`);
    byPage.set(edit.page, [...(byPage.get(edit.page) ?? []), ...edit.source.targets]);
  }
  const indexes = [...byPage.keys()].sort((a, b) => a - b);
  if (indexes.length === 0) return;

  const victims = new Set<number>();
  const pages = new Set<number>();
  for (const index of indexes) {
    const object = doc.findPage(index);
    const pageNumber = numberOf(object);
    if (pageNumber === null) throw new Error(`Page ${index + 1} is not an indirect object, so its structure can't be cleaned`);
    pages.add(pageNumber);
    // The XObjects the page reached before: the originals MuPDF leaves where a shared dictionary lists them.
    walkXObjects(object.getInheritable('Resources'), (ref) => {
      const n = numberOf(ref);
      if (n !== null) victims.add(n);
    }, new Set());
    redactGlyphs(doc, index, byPage.get(index)!);
    cleanPage(doc, object);
    for (const key of ['Thumb', 'PieceInfo', 'Metadata']) object.delete(key);
  }
  cleanStructure(doc, pages, new Set(), new Set(), ['ActualText']);
  pruneResources(doc, victims);
}
