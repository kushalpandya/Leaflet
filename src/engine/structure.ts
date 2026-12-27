// SPDX-License-Identifier: AGPL-3.0-only
// Leaflet's objects in the reading structure of tagged PDFs. Each text box is one /P structure
// element, each picture or signature one /Figure with alternate text (all marked /LeafletId),
// placed after the page's own content in the structure tree, and the object's marked content
// carries the element's MCID. Saving a restored page takes its elements out again.
import type { PDFDocument, PDFObject } from 'mupdf';

/** The deepest structure or parent tree level walked. */
const MAX_DEPTH = 32;

/** An error from adding Leaflet's text to (or taking it out of) the structure tree, so a save can carry on without tagging. */
export class TaggingError extends Error {
  constructor(cause: unknown) {
    super(`Tagging failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'TaggingError';
  }
}

/** The object itself when `obj` is a reference to it (a missing entry stays null, which can't be resolved). */
function direct(obj: PDFObject): PDFObject {
  return obj.isNull() ? obj : obj.resolve();
}

/** True when both are references to the same object. */
function same(a: PDFObject, b: PDFObject): boolean {
  return a.isIndirect() && b.isIndirect() && a.asIndirect() === b.asIndirect();
}

/** The catalog's /StructTreeRoot as a reference (null when there is none). */
function rootRef(doc: PDFDocument): PDFObject {
  return doc.getTrailer().get('Root', 'StructTreeRoot');
}

/** True when the document is tagged: its catalog has a /StructTreeRoot. */
export function isTagged(doc: PDFDocument): boolean {
  return direct(rootRef(doc)).isDictionary();
}

/** The entries of an array as they are stored (references stay references). */
function items(array: PDFObject): PDFObject[] {
  const out: PDFObject[] = [];
  for (let i = 0; i < array.length; i++) out.push(array.get(i));
  return out;
}

/** The kids of a structure element, as stored: an array's entries, a single kid, or none. */
function kidsOf(holder: PDFObject): PDFObject[] {
  const k = holder.get('K');
  const d = direct(k);
  return d.isArray() ? items(d) : d.isNull() ? [] : [k];
}

type Pair = { key: number; value: PDFObject };

/** A leaf's /Nums as key and value pairs (the values as stored). */
function pairsOf(leaf: PDFObject): Pair[] {
  const nums = direct(leaf.get('Nums'));
  const out: Pair[] = [];
  for (let i = 0; nums.isArray() && i + 1 < nums.length; i += 2) {
    const key = nums.get(i);
    if (key.isNumber()) out.push({ key: key.asNumber(), value: nums.get(i + 1) });
  }
  return out;
}

/** Writes `pairs` as the leaf's /Nums, a new array, never the old one changed. */
function putPairs(doc: PDFDocument, leaf: PDFObject, pairs: Pair[]): void {
  const nums = doc.newArray();
  for (const { key, value } of pairs) {
    nums.push(doc.newInteger(key));
    nums.push(value);
  }
  leaf.put('Nums', nums);
}

/**
 * The leaves of the parent tree (nodes with /Nums), each as the path of nodes from the root to the
 * leaf. Nodes are walked once each, to a depth of 32, so a tree that loops back on itself ends.
 */
function leavesOf(tree: PDFObject): PDFObject[][] {
  const out: PDFObject[][] = [];
  const visited = new Set<number>();
  const walk = (ref: PDFObject, path: PDFObject[], depth: number) => {
    if (depth > MAX_DEPTH) return;
    if (ref.isIndirect()) {
      const n = ref.asIndirect();
      if (visited.has(n)) return;
      visited.add(n);
    }
    const node = direct(ref);
    if (!node.isDictionary()) return;
    const here = [...path, node];
    if (direct(node.get('Nums')).isArray()) out.push(here);
    const kids = direct(node.get('Kids'));
    for (let i = 0; kids.isArray() && i < kids.length; i++) walk(kids.get(i), here, depth + 1);
  };
  walk(tree, [], 0);
  return out;
}

/** Widens (or sets) a node's /Limits so they include `lo` to `hi`. */
function widenLimits(doc: PDFDocument, node: PDFObject, lo: number, hi: number): void {
  const old = direct(node.get('Limits'));
  if (old.isArray() && old.length === 2 && old.get(0).isNumber() && old.get(1).isNumber()) {
    lo = Math.min(lo, old.get(0).asNumber());
    hi = Math.max(hi, old.get(1).asNumber());
  }
  const limits = doc.newArray();
  limits.push(doc.newInteger(lo));
  limits.push(doc.newInteger(hi));
  node.put('Limits', limits);
}

/** The leaf to hold `key`: the one starting last at or before it, else the first. */
function leafFor(paths: PDFObject[][], key: number): PDFObject[] {
  let best: { path: PDFObject[]; lo: number } | null = null;
  let first: { path: PDFObject[]; lo: number } | null = null;
  for (const path of paths) {
    const pairs = pairsOf(path[path.length - 1]);
    const lo = pairs.reduce((m, p) => Math.min(m, p.key), Infinity);
    if (lo <= key && (!best || lo > best.lo)) best = { path, lo };
    if (!first || lo < first.lo) first = { path, lo };
  }
  return (best ?? first)!.path;
}

/** The highest MCID the page's own content uses, or -1. A content stream that can't be read counts as none. */
function highestMcid(page: PDFObject): number {
  const contents = direct(page.get('Contents'));
  const streams = contents.isArray() ? items(contents) : contents.isNull() ? [] : [page.get('Contents')];
  let highest = -1;
  for (const stream of streams) {
    try {
      if (!stream.isStream()) continue;
      const buf = stream.readStream();
      try {
        const text = new TextDecoder('latin1').decode(buf.asUint8Array());
        for (const m of text.matchAll(/\/MCID\s+(\d+)/g)) highest = Math.max(highest, Number(m[1]));
      } finally {
        buf.destroy();
      }
    } catch {
      // Unreadable content: its MCIDs are unknown.
    }
  }
  return highest;
}

/** Where new elements go: the element that holds them, and the kid they follow (null: at the end). */
type Slot = { parent: PDFObject; holder: PDFObject; after: PDFObject | null };

/**
 * After the page's last structure element (its parent tree entry) in that element's parent, so the
 * boxes read after the page's own content. A page with none goes at the end of the root's single
 * /Document element, or of the root's /K.
 */
function slotFor(root: PDFObject, ref: PDFObject, last: PDFObject | null): Slot {
  if (last && last.isIndirect()) {
    const parent = direct(last).get('P');
    const holder = direct(parent);
    if (parent.isIndirect() && holder.isDictionary() && kidsOf(holder).some((k) => same(k, last))) {
      return { parent, holder, after: last };
    }
  }
  const k = root.get('K');
  if (k.isIndirect() && direct(k).isDictionary()) return { parent: k, holder: direct(k), after: null };
  return { parent: ref, holder: root, after: null };
}

/** Puts `kids` into the holder's /K after `after` (at the end when null): a new array, so a shared one is never changed. */
function insertKids(doc: PDFDocument, holder: PDFObject, after: PDFObject | null, kids: PDFObject[]): void {
  const old = kidsOf(holder);
  const at = after ? old.findIndex((k) => same(k, after)) + 1 : old.length;
  const array = doc.newArray();
  for (const k of [...old.slice(0, at), ...kids, ...old.slice(at)]) array.push(k);
  holder.put('K', array);
}

/** What to tag: a text box is a `P`, a picture or signature a `Figure` with `alt` as its alternate text. */
export type TagItem = { id: string; role: 'P' | 'Figure'; alt?: string };

/**
 * Adds one structure element per item (`/S` its role, with /Pg the page, /K its MCID, /LeafletId the
 * id and, when given, /Alt) to the structure tree, after the page's own elements, and returns the MCIDs in the same order. The parent
 * tree maps each MCID to its element, under the page's /StructParents (a page without one gets the
 * next free key). `page` must be a reference to the page (`doc.findPage`), and the document tagged.
 * MCIDs start past those the page's content already uses. Any failure is thrown as a
 * `TaggingError`; the structure may then be half changed, so the caller drops that copy of the document.
 */
export function tagPage(doc: PDFDocument, page: PDFObject, tagItems: TagItem[]): number[] {
  try {
    return addElements(doc, page, tagItems);
  } catch (e) {
    throw new TaggingError(e);
  }
}

function addElements(doc: PDFDocument, page: PDFObject, tagItems: TagItem[]): number[] {
  if (tagItems.length === 0) return [];
  const ref = rootRef(doc);
  const root = direct(ref);
  if (!root.isDictionary()) throw new Error('The document has no structure tree');

  let tree = direct(root.get('ParentTree'));
  if (!tree.isDictionary()) {
    tree = doc.newDictionary();
    root.put('ParentTree', tree);
  }
  let paths = leavesOf(tree);
  if (paths.length === 0) {
    tree.delete('Kids');
    tree.put('Nums', doc.newArray());
    paths = [[tree]];
  }

  // The page's key and the entry under it (the array of its elements by MCID).
  const sp = page.get('StructParents');
  let key = sp.isInteger() ? sp.asNumber() : -1;
  let found: { path: PDFObject[]; pairs: Pair[] } | null = null;
  const highestKey = paths.reduce((m, p) => pairsOf(p[p.length - 1]).reduce((n, q) => Math.max(n, q.key), m), -1);
  if (key >= 0) {
    for (const path of paths) {
      const pairs = pairsOf(path[path.length - 1]);
      if (pairs.some((p) => p.key === key)) found = { path, pairs };
    }
  } else {
    const next = root.get('ParentTreeNextKey');
    key = Math.max(next.isInteger() ? next.asNumber() : 0, highestKey + 1);
    root.put('ParentTreeNextKey', doc.newInteger(key + 1));
    page.put('StructParents', doc.newInteger(key));
  }
  const entry = found ? direct(found.pairs.find((p) => p.key === key)!.value) : null;
  const old = entry && entry.isArray() ? items(entry) : [];
  const last = [...old].reverse().find((e) => !e.isNull()) ?? null;
  const first = Math.max(old.length, highestMcid(page) + 1);

  const slot = slotFor(root, ref, last);
  const elements = tagItems.map(({ id, role, alt }, i) => {
    const element = doc.newDictionary();
    element.put('Type', doc.newName('StructElem'));
    element.put('S', doc.newName(role));
    element.put('P', slot.parent);
    element.put('Pg', page);
    element.put('K', doc.newInteger(first + i));
    element.put('LeafletId', doc.newString(id));
    if (alt !== undefined) element.put('Alt', doc.newString(alt));
    return doc.addObject(element);
  });
  insertKids(doc, slot.holder, slot.after, elements);

  // The parent tree entry: the old one, padded with nulls up to the first new MCID, then the new elements.
  const array = doc.newArray();
  for (const e of old) array.push(e);
  while (array.length < first) array.push(doc.newNull());
  for (const e of elements) array.push(e);

  const path = found ? found.path : leafFor(paths, key);
  const leaf = path[path.length - 1];
  const pairs = found ? found.pairs : pairsOf(leaf);
  const at = pairs.findIndex((p) => p.key === key);
  if (at >= 0) pairs[at] = { key, value: array };
  else {
    const before = pairs.findIndex((p) => p.key > key);
    pairs.splice(before < 0 ? pairs.length : before, 0, { key, value: array });
  }
  putPairs(doc, leaf, pairs);
  // Limits: the leaf's own, and every inner node on the way down widened to cover the key (the root has none).
  if (path.length > 1) {
    const lo = pairs.reduce((m, p) => Math.min(m, p.key), Infinity);
    const hi = pairs.reduce((m, p) => Math.max(m, p.key), -Infinity);
    widenLimits(doc, leaf, lo, hi);
  }
  for (let i = 1; i < path.length - 1; i++) widenLimits(doc, path[i], key, key);
  return elements.map((_, i) => first + i);
}

/**
 * Removes every structure element with a /LeafletId whose /Pg is `page` from its parent's /K and
 * clears the parent tree entries that point at them (trailing nulls of an entry are dropped, so MCIDs
 * don't climb with each save). `page` must be a reference to the page. Does nothing when untagged.
 * Any failure is thrown as a `TaggingError`.
 */
export function untagPage(doc: PDFDocument, page: PDFObject): void {
  try {
    removeElements(doc, page);
  } catch (e) {
    throw new TaggingError(e);
  }
}

function removeElements(doc: PDFDocument, page: PDFObject): void {
  const ref = rootRef(doc);
  const root = direct(ref);
  if (!root.isDictionary() || !page.isIndirect()) return;

  const removed = new Set<number>();
  const visited = new Set<number>();
  const mine = (kid: PDFObject): boolean => {
    if (!kid.isIndirect()) return false;
    const element = direct(kid);
    return element.isDictionary() && !element.get('LeafletId').isNull() && same(element.get('Pg'), page);
  };
  const walk = (holder: PDFObject, depth: number) => {
    if (depth > MAX_DEPTH) return;
    const kids = kidsOf(holder);
    const keep = kids.filter((kid) => {
      if (!mine(kid)) return true;
      removed.add(kid.asIndirect());
      return false;
    });
    if (keep.length !== kids.length) {
      if (keep.length === 0 && !direct(holder.get('K')).isArray()) holder.delete('K');
      else {
        const array = doc.newArray();
        for (const k of keep) array.push(k);
        holder.put('K', array);
      }
    }
    for (const kid of keep) {
      if (!kid.isIndirect() || visited.has(kid.asIndirect())) continue;
      visited.add(kid.asIndirect());
      const element = direct(kid);
      if (element.isDictionary()) walk(element, depth + 1);
    }
  };
  walk(root, 0);
  if (removed.size === 0) return;

  const tree = direct(root.get('ParentTree'));
  if (!tree.isDictionary()) return;
  for (const path of leavesOf(tree)) {
    const leaf = path[path.length - 1];
    let changed = false;
    const pairs = pairsOf(leaf).map(({ key, value }) => {
      const entry = direct(value);
      if (!entry.isArray()) return { key, value };
      const all = items(entry);
      if (!all.some((e) => e.isIndirect() && removed.has(e.asIndirect()))) return { key, value };
      changed = true;
      const cleared = all.map((e) => (e.isIndirect() && removed.has(e.asIndirect()) ? doc.newNull() : e));
      while (cleared.length > 0 && cleared[cleared.length - 1].isNull()) cleared.pop();
      const array = doc.newArray();
      for (const e of cleared) array.push(e);
      return { key, value: array };
    });
    if (changed) putPairs(doc, leaf, pairs);
  }
}
