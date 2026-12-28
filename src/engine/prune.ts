// SPDX-License-Identifier: AGPL-3.0-only
// Prunes a document's resources to what its content uses, so originals a redaction replaced (forms and pictures
// that shared or inherited /Resources still list) drop out of the saved file. Worker side, on the save's copy.
import type { PDFDocument, PDFObject } from 'mupdf';
import { contentNames } from './content';
import { ownResources } from './draw';
import { contentStreams, copyOf, direct, items, MAX_DEPTH, numberOf, readAll, subtypeOf } from './pdfobj';

type Used = { xobjects: Set<string>; properties: Set<string>; patterns: Set<string>; states: Set<string>; complete: boolean };

/** The resource kinds pruned, with the names in `Used` that keep an entry. */
const PRUNED = [['XObject', 'xobjects'], ['Properties', 'properties'], ['Pattern', 'patterns'], ['ExtGState', 'states']] as const;

/** True when `stream` draws with whoever uses it's resources: it has no /Resources of its own. */
const borrows = (stream: PDFObject): boolean => !direct(direct(stream).get('Resources')).isDictionary();

/** A form XObject (as stored: only a reference is a stream). */
const isForm = (ref: PDFObject): boolean => ref.isStream() && subtypeOf(direct(ref)) === 'Form';

/** A tiling pattern, the only kind with content of its own. */
const isTiling = (ref: PDFObject): boolean => ref.isStream() && direct(direct(ref).get('PatternType')).isNumber() && direct(direct(ref).get('PatternType')).asNumber() === 1;

/** The transparency group of a graphics state's soft mask, or null. */
function softMaskGroup(state: PDFObject): PDFObject | null {
  const d = direct(state);
  if (!d.isDictionary()) return null;
  const mask = direct(d.get('SMask'));
  if (!mask.isDictionary()) return null;
  const group = mask.get('G');
  return group.isStream() ? group : null;
}

/**
 * The names the content `streams` use from `resources`, and, through every form, tiling pattern and soft mask group
 * they use from `resources` that has no /Resources of its own (it draws with these), the names those use too.
 * `complete` is false when anything couldn't be read.
 */
function usedNames(streams: PDFObject[], resources: PDFObject, seen = new Set<number>(), depth = 0): Used {
  const used: Used = { xobjects: new Set(), properties: new Set(), patterns: new Set(), states: new Set(), complete: true };
  let bytes: Uint8Array;
  try {
    bytes = readAll(streams);
  } catch {
    // Pruning only ever leaves things as they are: a stream that can't be read keeps its holder's resources whole.
    return { ...used, complete: false };
  }
  if (depth > MAX_DEPTH) return { ...used, complete: false };
  const names = contentNames(bytes);
  used.complete = names.complete;
  for (const [, key] of PRUNED) for (const n of names[key]) used[key].add(n);
  const borrowers: PDFObject[] = [];
  const list = (key: string) => direct(direct(resources).get(key));
  const xobjects = list('XObject');
  if (xobjects.isDictionary()) for (const name of names.xobjects) if (isForm(xobjects.get(name))) borrowers.push(xobjects.get(name));
  const patterns = list('Pattern');
  if (patterns.isDictionary()) for (const name of names.patterns) if (isTiling(patterns.get(name))) borrowers.push(patterns.get(name));
  const states = list('ExtGState');
  if (states.isDictionary()) {
    for (const name of names.states) {
      const group = softMaskGroup(states.get(name));
      if (group) borrowers.push(group);
    }
  }
  for (const ref of borrowers) {
    if (!borrows(ref)) continue;
    const n = numberOf(ref);
    if (n !== null) {
      if (seen.has(n)) continue;
      seen.add(n);
    }
    const inner = usedNames([ref], resources, seen, depth + 1);
    for (const [, key] of PRUNED) inner[key].forEach((x) => used[key].add(x));
    used.complete &&= inner.complete;
  }
  return used;
}

/** Streams that draw with the resources of whoever uses them, not their own: the glyph procedures of Type 3 fonts with no /Resources, listed in `resources`. */
function type3Procedures(resources: PDFObject): PDFObject[] {
  const out: PDFObject[] = [];
  const fonts = direct(direct(resources).get('Font'));
  if (!fonts.isDictionary()) return out;
  fonts.forEach((ref) => {
    const font = direct(ref);
    if (!font.isDictionary() || subtypeOf(font) !== 'Type3' || direct(font.get('Resources')).isDictionary()) return;
    const procs = direct(font.get('CharProcs'));
    if (procs.isDictionary()) procs.forEach((proc) => out.push(proc));
  });
  return out;
}

/** Every appearance stream of a page's annotations. */
function appearances(page: PDFObject): PDFObject[] {
  const out: PDFObject[] = [];
  // A stream is only a stream through its reference: `isStream` is asked of the entry, never of what it resolves to.
  const add = (entry: PDFObject, depth = 0): void => {
    if (entry.isStream()) {
      out.push(entry);
      return;
    }
    const d = direct(entry);
    if (d.isDictionary() && depth < 2) d.forEach((v) => add(v, depth + 1));
  };
  for (const annot of items(page.get('Annots'))) {
    const d = direct(annot);
    if (d.isDictionary()) add(d.get('AP'));
  }
  return out;
}

/** `resources` with its /XObject, /Properties, /Pattern and /ExtGState cut to the names in `used` (as new dictionaries). */
function pruneTo(doc: PDFDocument, resources: PDFObject, used: Used): void {
  for (const [key, names] of PRUNED) {
    const list = direct(resources.get(key));
    if (list.isDictionary()) resources.put(key, copyOf(doc, list, (name) => used[names].has(name)));
  }
}

/** What a holder of resources provably draws: the object numbers of the XObjects its pruned resources keep. Null holder: a page. */
type Drawn = { holder: number | null; xobjects: Set<number> };

/** The XObject numbers `resources` lists. */
function listedXObjects(resources: PDFObject): Set<number> {
  const out = new Set<number>();
  const list = direct(resources.get('XObject'));
  if (list.isDictionary()) list.forEach((ref) => numberOf(ref) !== null && out.add(numberOf(ref)!));
  return out;
}

class Pruner {
  readonly drawn: Drawn[] = [];
  private readonly done = new Set<number>();

  constructor(private readonly doc: PDFDocument) {}

  /** Prunes `resources` (already the holder's own) by `streams`, records what it draws, then every holder below it. */
  prune(holder: number | null, streams: PDFObject[], resources: PDFObject): void {
    const used = usedNames([...streams, ...type3Procedures(resources)], resources);
    if (used.complete) {
      pruneTo(this.doc, resources, used);
      this.drawn.push({ holder, xobjects: listedXObjects(resources) });
    }
    this.children(resources);
  }

  /** Every holder with /Resources of its own that `resources` lists: forms, tiling patterns, soft mask groups and Type 3 fonts. */
  private children(resources: PDFObject): void {
    const each = (key: string, visit: (ref: PDFObject) => void) => {
      const list = direct(resources.get(key));
      if (list.isDictionary()) list.forEach((ref) => visit(ref));
    };
    each('XObject', (ref) => isForm(ref) && this.stream(ref));
    each('Pattern', (ref) => isTiling(ref) && this.stream(ref));
    each('ExtGState', (ref) => {
      const group = softMaskGroup(ref);
      if (group) this.stream(group);
    });
    each('Font', (ref) => {
      const font = direct(ref);
      if (!font.isDictionary() || subtypeOf(font) !== 'Type3' || !direct(font.get('Resources')).isDictionary() || this.seen(ref)) return;
      const procs: PDFObject[] = [];
      const list = direct(font.get('CharProcs'));
      if (list.isDictionary()) list.forEach((proc) => procs.push(proc));
      const own = copyOf(this.doc, font.get('Resources'));
      font.put('Resources', own);
      this.prune(numberOf(ref), procs, own);
    });
  }

  /** A stream (form, pattern, group, appearance) with /Resources of its own: pruned by its own content, once. */
  stream(ref: PDFObject): void {
    if (borrows(ref) || this.seen(ref)) return;
    const own = copyOf(this.doc, direct(ref).get('Resources'));
    direct(ref).put('Resources', own);
    this.prune(numberOf(ref), [ref], own);
  }

  /** True when `ref` was visited before (and marks it visited). Direct objects are never shared this way, so always visited. */
  private seen(ref: PDFObject): boolean {
    const n = numberOf(ref);
    if (n === null) return false;
    if (this.done.has(n)) return true;
    this.done.add(n);
    return false;
  }
}

/**
 * Every page gets its own copy of its resources with /XObject, /Properties, /Pattern and /ExtGState cut to the names
 * its content uses, so the original forms and pictures a redacted page listed but did not draw, or that came from a
 * shared or inherited dictionary, drop out of the file; every form, tiling pattern, soft mask group, Type 3 font and
 * annotation appearance with resources of its own is pruned the same way by its own content. /AcroForm /DR loses
 * /XObject (nothing draws from it). Then the page tree's inner nodes lose their /Resources, so nothing inherited keeps
 * an original alive. A holder whose content can't be read keeps its resources whole.
 *
 * Then every `victims` object (an XObject a redacted page reached before redaction) that no holder whose content was
 * read still draws is deleted from the document, so an original is never kept alive by a holder that can't be read or
 * by a reference outside drawing. A holder that is itself deleted counts for nothing.
 */
export function pruneResources(doc: PDFDocument, victims: Set<number> = new Set()): void {
  const pruner = new Pruner(doc);
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    const page = doc.findPage(i);
    const resources = ownResources(doc, page);
    const shown = appearances(page);
    // Streams with no resources of their own use the page's, so what they draw with is kept too.
    pruner.prune(null, [...contentStreams(page), ...shown.filter(borrows)], resources);
    for (const ap of shown) pruner.stream(ap);
  }
  const form = direct(doc.getTrailer().get('Root', 'AcroForm'));
  if (form.isDictionary() && direct(form.get('DR')).isDictionary()) form.put('DR', copyOf(doc, form.get('DR'), (k) => k !== 'XObject'));

  const root = doc.getTrailer().get('Root', 'Pages');
  const seen = new Set<number>();
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const n = numberOf(node);
    if (n !== null) {
      if (seen.has(n)) continue;
      seen.add(n);
    }
    const dict = direct(node);
    if (!dict.isDictionary()) continue;
    const kids = dict.get('Kids');
    if (kids.isNull()) continue;
    dict.delete('Resources');
    stack.push(...items(kids));
  }

  // Victims nothing readable still draws go; deleting one may leave others drawn only by it, so until nothing changes.
  const deleted = new Set<number>();
  for (let changed = true; changed; ) {
    changed = false;
    const drawn = new Set<number>();
    for (const d of pruner.drawn) if (d.holder === null || !deleted.has(d.holder)) d.xobjects.forEach((x) => drawn.add(x));
    for (const v of victims) {
      if (deleted.has(v) || drawn.has(v)) continue;
      deleted.add(v);
      changed = true;
    }
  }
  for (const v of deleted) doc.deleteObject(v);
}
