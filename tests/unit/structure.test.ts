// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { PDFDocument, type PDFObject } from 'mupdf';
import { savePdf } from '../../src/engine/document';
import { createDispatcher, type Dispatcher } from '../../src/engine/dispatch';
import { fontsFor } from '../../src/engine/objects';
import type { Response, SaveResult } from '../../src/engine/protocol';
import { isTagged } from '../../src/engine/structure';
import type { DocInfo, OpenOutcome, PageObject, RestoreResult, TextObject } from '../../src/engine/types';
import { FONT_MENU } from '../../src/text/fonts';
import type { TextStyle } from '../../src/text/layout';
import { commentObject, fixture, imageObject, inkObject, lineObject, markupObject, pageText, penObject, sendImages, shapeObject } from './helpers';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const STYLE: TextStyle = { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false };

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

function box(o: Partial<TextObject> & { page: number; x: number; y: number; text: string }): TextObject {
  return { id: 'b1', type: 'text', width: null, style: STYLE, color: '#2A1E17', ...o };
}

function save(handle: Dispatcher, objects: PageObject[]): Uint8Array {
  if (objects.some((o) => o.type === 'image')) sendImages(handle);
  const files: Record<string, Uint8Array> = {};
  for (const f of fontsFor(objects)) files[f.key] = new Uint8Array(readFileSync(PUBLIC + f.url));
  value(handle({ id: 90, op: 'fonts', files }));
  return value<SaveResult>(handle({ id: 91, op: 'save', objects })).bytes;
}

function open(bytes: Uint8Array): { handle: Dispatcher; info: DocInfo } {
  const handle = createDispatcher();
  const outcome = value<OpenOutcome>(handle({ id: 1, op: 'open', bytes }));
  expect(outcome.status).toBe('ok');
  return { handle, info: (outcome as Extract<OpenOutcome, { status: 'ok' }>).info };
}

const restore = (handle: Dispatcher, pages: number[]) => value<RestoreResult>(handle({ id: 92, op: 'restore', pages })).pictures;

/** Runs `fn` on the document in `bytes`, destroying it after. */
function withDoc<T>(bytes: Uint8Array, fn: (doc: PDFDocument) => T): T {
  const doc = new PDFDocument(bytes);
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

/** The file with `change` applied to its document, written out in full. */
function edited(bytes: Uint8Array, change: (doc: PDFDocument) => void): Uint8Array {
  return withDoc(bytes, (doc) => {
    change(doc);
    return savePdf(doc);
  });
}

const treeRoot = (doc: PDFDocument) => doc.getTrailer().get('Root', 'StructTreeRoot');

type Elem = { num: number; id: string | null; page: number; mcid: number; parent: number };

/** Every /P in the structure tree, in reading order, with the page it names (0-based, -1 if none). */
function paragraphs(doc: PDFDocument): Elem[] {
  const pages = new Map<number, number>();
  for (let i = 0; i < doc.countPages(); i++) pages.set(doc.findPage(i).asIndirect(), i);
  const out: Elem[] = [];
  const walk = (node: PDFObject, parent: number) => {
    if (node.isArray()) {
      for (let i = 0; i < node.length; i++) walk(node.get(i), parent);
      return;
    }
    const num = node.isIndirect() ? node.asIndirect() : -1;
    const elem = node.resolve();
    if (!elem.isDictionary()) return;
    if (elem.get('S').isName() && elem.get('S').asName() === 'P') {
      const id = elem.get('LeafletId');
      const pg = elem.get('Pg');
      const k = elem.get('K');
      out.push({
        num,
        id: id.isString() ? id.asString() : null,
        page: pg.isIndirect() ? (pages.get(pg.asIndirect()) ?? -1) : -1,
        mcid: k.isNumber() ? k.asNumber() : -1,
        parent,
      });
    }
    walk(elem.get('K'), num);
  };
  walk(treeRoot(doc).get('K'), -1);
  return out;
}

/** The parent tree as key to the object numbers of its entry's elements (0 for a null entry). */
function parentTree(doc: PDFDocument): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const walk = (node: PDFObject) => {
    const nums = node.resolve().get('Nums');
    for (let i = 0; nums.isArray() && i + 1 < nums.length; i += 2) {
      const entry = nums.get(i + 1).resolve();
      const list: number[] = [];
      for (let j = 0; entry.isArray() && j < entry.length; j++) {
        const e = entry.get(j);
        list.push(e.isIndirect() ? e.asIndirect() : 0);
      }
      out.set(nums.get(i).asNumber(), list);
    }
    const kids = node.resolve().get('Kids');
    for (let i = 0; kids.isArray() && i < kids.length; i++) walk(kids.get(i));
  };
  walk(treeRoot(doc).get('ParentTree'));
  return out;
}

/** A page's content streams, decoded and joined. */
function contentOf(doc: PDFDocument, index: number): string {
  const contents = doc.findPage(index).get('Contents').resolve();
  const streams: PDFObject[] = [];
  if (contents.isArray()) contents.forEach((s) => streams.push(s));
  else streams.push(contents);
  return streams
    .map((s) => {
      const buf = s.readStream();
      try {
        return Buffer.from(buf.asUint8Array()).toString('latin1');
      } finally {
        buf.destroy();
      }
    })
    .join('\n');
}

const ALPHA = box({ id: 'alpha', page: 0, x: 72, y: 72, text: 'Alpha box' });
const BRAVO = box({ id: 'bravo', page: 0, x: 72, y: 150, text: 'Bravo box' });

function savedTagged(objects: PageObject[] = [ALPHA, BRAVO]): Uint8Array {
  return save(open(fixture('tagged.pdf')).handle, objects);
}

test('the fixture is a tagged PDF with a paragraph per page', () => {
  withDoc(fixture('tagged.pdf'), (doc) => {
    expect(isTagged(doc)).toBe(true);
    expect(paragraphs(doc).map((p) => [p.id, p.page, p.mcid])).toEqual([
      [null, 0, 0],
      [null, 1, 0],
    ]);
  });
  withDoc(fixture('plain.pdf'), (doc) => expect(isTagged(doc)).toBe(false));
});

test("boxes join the reading structure after the page's content", () => {
  withDoc(savedTagged(), (doc) => {
    const elems = paragraphs(doc);
    expect(elems.map((p) => [p.id, p.page])).toEqual([
      [null, 0],
      ['alpha', 0],
      ['bravo', 0],
      [null, 1],
    ]);
    // All of them under the same /Document, and each Leaflet paragraph has its own MCID.
    expect(new Set(elems.map((p) => p.parent)).size).toBe(1);
    const [, alpha, bravo] = elems;
    expect(alpha.mcid).toBe(1);
    expect(bravo.mcid).toBe(2);

    // The box's marked content is wrapped in /P <</MCID n>> BDC, inside Leaflet's own marker.
    const content = contentOf(doc, 0);
    for (const [id, mcid] of [
      ['alpha', alpha.mcid],
      ['bravo', bravo.mcid],
    ] as const) {
      const at = content.indexOf(`/Leaflet <</Id (${id})>> BDC\n/P <</MCID ${mcid}>> BDC\nBT`);
      expect(at, id).toBeGreaterThan(0);
      const end = content.indexOf('ET', at);
      expect(content.slice(at, end)).toContain('TJ');
      expect(content.slice(end, end + 12)).toMatch(/^ET\nEMC\nEMC/);
    }
    expect(pageText(doc, 0)).toContain('Alpha box');
    expect(pageText(doc, 0)).toContain('Bravo box');
    // The page's own marked content is where it was.
    expect(content).toContain('/P <</MCID 0>> BDC');
  });
});

test('the parent tree maps each new MCID to its element', () => {
  withDoc(savedTagged(), (doc) => {
    const [original, alpha, bravo, other] = paragraphs(doc);
    const tree = parentTree(doc);
    expect(tree.get(0)).toEqual([original.num, alpha.num, bravo.num]);
    expect(tree.get(1)).toEqual([other.num]);
    expect(doc.findPage(0).get('StructParents').asNumber()).toBe(0);
  });
});

test('an untagged PDF gets no structure tree', () => {
  const { handle } = open(fixture('plain.pdf'));
  const bytes = save(handle, [ALPHA]);
  withDoc(bytes, (doc) => {
    expect(doc.getTrailer().get('Root', 'StructTreeRoot').isNull()).toBe(true);
    expect(contentOf(doc, 0)).not.toContain('MCID');
    expect(pageText(doc, 0)).toContain('Alpha box');
  });
});

test('a page with no StructParents gets one', () => {
  const bare = edited(fixture('tagged.pdf'), (doc) => {
    doc.findPage(1).delete('StructParents');
    const nums = treeRoot(doc).get('ParentTree', 'Nums');
    nums.delete(3);
    nums.delete(2);
  });
  const { handle } = open(bare);
  const bytes = save(handle, [box({ id: 'late', page: 1, x: 50, y: 50, text: 'Late box' })]);
  withDoc(bytes, (doc) => {
    expect(doc.findPage(1).get('StructParents').asNumber()).toBe(2);
    expect(treeRoot(doc).get('ParentTreeNextKey').asNumber()).toBe(3);
    const elems = paragraphs(doc);
    expect(elems.map((p) => [p.id, p.page])).toEqual([
      [null, 0],
      [null, 1],
      ['late', 1],
    ]);
    const tree = parentTree(doc);
    expect([...tree.keys()]).toEqual([0, 2]);
    // The page's own content already uses MCID 0, which has no element any more, so the box gets 1.
    expect(tree.get(2)).toEqual([0, elems[2].num]);
    expect(elems[2].mcid).toBe(1);
    expect(contentOf(doc, 1)).toContain('/P <</MCID 1>> BDC');
  });
});

test('a parent tree of /Kids gets its entry in the leaf that covers the key', () => {
  const split = edited(fixture('tagged.pdf'), (doc) => {
    const tree = treeRoot(doc).get('ParentTree');
    const nums = tree.get('Nums');
    const leaf = (key: number, entry: PDFObject) => doc.addObject({ Limits: [key, key], Nums: [key, entry] });
    const a = leaf(0, nums.get(1));
    const b = leaf(1, nums.get(3));
    tree.delete('Nums');
    tree.put('Kids', [a, b]);
  });
  const bytes = save(open(split).handle, [ALPHA, box({ id: 'two', page: 1, x: 50, y: 50, text: 'Second' })]);
  withDoc(bytes, (doc) => {
    const elems = paragraphs(doc);
    expect(elems.map((p) => [p.id, p.page])).toEqual([
      [null, 0],
      ['alpha', 0],
      [null, 1],
      ['two', 1],
    ]);
    const tree = parentTree(doc);
    expect(tree.get(0)).toEqual([elems[0].num, elems[1].num]);
    expect(tree.get(1)).toEqual([elems[2].num, elems[3].num]);
  });

  // A page needing a new key adds it to the last leaf, whose limits then cover it.
  const without = edited(split, (doc) => doc.findPage(1).delete('StructParents'));
  const added = save(open(without).handle, [box({ id: 'new', page: 1, x: 50, y: 50, text: 'New' })]);
  withDoc(added, (doc) => {
    const kids = treeRoot(doc).get('ParentTree', 'Kids');
    const limits = kids.get(kids.length - 1).resolve().get('Limits');
    expect([limits.get(0).asNumber(), limits.get(1).asNumber()]).toEqual([1, 2]);
    expect([...parentTree(doc).keys()].sort()).toEqual([0, 1, 2]);
  });
});

test('reopen and save keeps one element per box', () => {
  let bytes = savedTagged();
  for (let cycle = 0; cycle < 5; cycle++) {
    const { handle, info } = open(bytes);
    expect(info.restorable.map((r) => r.page)).toEqual([0]);
    restore(
      handle,
      info.restorable.map((r) => r.page),
    );
    bytes = save(
      handle,
      info.restorable.flatMap((r) => r.objects),
    );
    withDoc(bytes, (doc) => {
      const elems = paragraphs(doc);
      expect(elems.filter((p) => p.id !== null).map((p) => p.id)).toEqual(['alpha', 'bravo']);
      expect(elems).toHaveLength(4);
      // Every entry of the parent tree points at an element still in the structure.
      const known = new Set(elems.map((p) => p.num));
      for (const list of parentTree(doc).values()) for (const n of list) if (n !== 0) expect(known.has(n)).toBe(true);
      // MCIDs don't climb with each save.
      expect(elems.find((p) => p.id === 'bravo')!.mcid).toBe(2);
    });
  }
});

test('a restored page loses its elements; a page not restored keeps them', () => {
  const both = save(open(fixture('tagged.pdf')).handle, [ALPHA, box({ id: 'two', page: 1, x: 50, y: 50, text: 'Second' })]);
  const { handle, info } = open(both);
  expect(info.restorable.map((r) => r.page)).toEqual([0, 1]);
  restore(handle, [0]);
  // Saving with nothing drawn on page 0 any more leaves page 1's elements alone, and page 0 with none.
  const bytes = save(handle, []);
  withDoc(bytes, (doc) => {
    const elems = paragraphs(doc);
    expect(elems.map((p) => [p.id, p.page])).toEqual([
      [null, 0],
      [null, 1],
      ['two', 1],
    ]);
    const tree = parentTree(doc);
    expect(tree.get(0)).toEqual([elems[0].num]);
    expect(tree.get(1)).toEqual([elems[1].num, elems[2].num]);
    // Page 1 was not restored, so its old drawing stays as ordinary content and its record is gone.
    expect(doc.findPage(1).get('PieceInfo', 'Leaflet').isNull()).toBe(true);
  });
});

test('a parent tree leaf too big to spread into arguments still takes the boxes', () => {
  const big = edited(fixture('tagged.pdf'), (doc) => {
    const nums = doc.newArray();
    for (let key = 2; key < 200_002; key++) {
      nums.push(doc.newInteger(key));
      nums.push(doc.newNull());
    }
    const tree = treeRoot(doc).get('ParentTree');
    const old = tree.get('Nums');
    const all = doc.newArray();
    for (let i = 0; i < old.length; i++) all.push(old.get(i));
    for (let i = 0; i < nums.length; i++) all.push(nums.get(i));
    tree.put('Nums', all);
  });
  const bytes = save(open(big).handle, [ALPHA]);
  withDoc(bytes, (doc) => {
    expect(paragraphs(doc).map((p) => p.id)).toEqual([null, 'alpha', null]);
    expect(pageText(doc, 0)).toContain('Alpha box');
  });
});

test('a damaged structure tree never stops a save', () => {
  const damage: Record<string, (doc: PDFDocument) => void> = {
    'root kids a number': (doc) => treeRoot(doc).put('K', 5),
    'parent tree kids not dictionaries': (doc) => {
      const tree = treeRoot(doc).get('ParentTree');
      tree.delete('Nums');
      tree.put('Kids', [1, 2]);
    },
    'parent tree kids loop': (doc) => {
      const tree = treeRoot(doc).get('ParentTree');
      const node = doc.addObject({});
      node.put('Kids', [node]);
      tree.delete('Nums');
      tree.put('Kids', [node]);
    },
    'parent tree entries not arrays': (doc) => treeRoot(doc).get('ParentTree').put('Nums', [0, 5, 1, 6]),
    'parent tree a number': (doc) => treeRoot(doc).put('ParentTree', 7),
  };
  for (const [name, change] of Object.entries(damage)) {
    const bytes = save(open(edited(fixture('tagged.pdf'), change)).handle, [ALPHA]);
    withDoc(bytes, (doc) => {
      const text = pageText(doc, 0);
      expect(text.split('Alpha box').length - 1, name).toBe(1);
    });
  }
});

type Figure = { id: string; role: string; alt: string | null; mcid: number; page: number };

/** Every structure element Leaflet added (those with a /LeafletId), in reading order. */
function leafletElements(doc: PDFDocument): Figure[] {
  const pages = new Map<number, number>();
  for (let i = 0; i < doc.countPages(); i++) pages.set(doc.findPage(i).asIndirect(), i);
  const out: Figure[] = [];
  const walk = (node: PDFObject) => {
    if (node.isArray()) {
      for (let i = 0; i < node.length; i++) walk(node.get(i));
      return;
    }
    const elem = node.resolve();
    if (!elem.isDictionary()) return;
    const id = elem.get('LeafletId');
    if (id.isString()) {
      const alt = elem.get('Alt');
      const pg = elem.get('Pg');
      out.push({
        id: id.asString(),
        role: elem.get('S').asName(),
        alt: alt.isString() ? alt.asString() : null,
        mcid: elem.get('K').asNumber(),
        page: pg.isIndirect() ? (pages.get(pg.asIndirect()) ?? -1) : -1,
      });
    }
    walk(elem.get('K'));
  };
  walk(treeRoot(doc).get('K'));
  return out;
}

const PICTURES = (): PageObject[] => [
  ALPHA,
  imageObject({ id: 'pic', y: 200 }),
  imageObject({ id: 'sig', signature: true, y: 300 }),
  inkObject({ id: 'pen', y: 400 }),
];

test('pictures are figures with alternate text, signatures and ink are signatures', () => {
  const bytes = save(open(fixture('tagged.pdf')).handle, PICTURES());
  withDoc(bytes, (doc) => {
    const found = leafletElements(doc);
    expect(found.map(({ id, role, alt }) => [id, role, alt])).toEqual([
      ['alpha', 'P', null],
      ['pic', 'Figure', 'Image'],
      ['sig', 'Figure', 'Signature'],
      ['pen', 'Figure', 'Signature'],
    ]);
    // Each element has its own MCID, named by its marked content, and the parent tree reaches it.
    expect(new Set(found.map((f) => f.mcid)).size).toBe(4);
    const content = contentOf(doc, 0);
    for (const f of found) expect(content).toContain(`/${f.role} <</MCID ${f.mcid}>> BDC`);
    expect(content).toMatch(/\/Leaflet <<\/Id \(pic\)>> BDC\n\/Figure <<\/MCID \d+>> BDC\nq\n[^\n]* cm\n\/LeafletImg1 Do\nQ\nEMC\nEMC/);
    const tree = parentTree(doc);
    expect([...tree.values()].flat().filter((n) => n !== 0)).toHaveLength(found.length + 2);
  });
});

test('restoring a tagged page takes its figures out', () => {
  const saved = save(open(fixture('tagged.pdf')).handle, PICTURES());
  const { handle, info } = open(saved);
  expect(info.restorable.map((r) => r.page)).toEqual([0]);
  sendImages(handle, Object.fromEntries(restore(handle, [0]).map((i) => [i.hash, i.bytes])));
  const bytes = save(handle, []);
  withDoc(bytes, (doc) => {
    expect(leafletElements(doc)).toEqual([]);
    // Only the document's own two elements are left in the parent tree.
    expect([...parentTree(doc).values()].flat().filter((n) => n !== 0)).toHaveLength(2);
  });
  // And with the objects put back there is one element each again, not two.
  const again = save(handle, info.restorable.flatMap((r) => r.objects));
  withDoc(again, (doc) => {
    expect(leafletElements(doc).map((f) => f.id)).toEqual(['alpha', 'pic', 'sig', 'pen']);
  });
});

test('shapes and lines are artifacts, and add no structure elements', () => {
  const omega = box({ id: 'omega', page: 0, x: 72, y: 300, text: 'Omega box' });
  const bytes = save(open(fixture('tagged.pdf')).handle, [ALPHA, shapeObject(), lineObject({ arrow: true }), omega]);
  withDoc(bytes, (doc) => {
    const content = contentOf(doc, 0);
    for (const id of ['shp1', 'ln1']) {
      const at = content.indexOf(`/Leaflet <</Id (${id})>> BDC\n/Artifact BMC\nq\n`);
      expect(at, id).toBeGreaterThan(0);
      const end = content.indexOf('Q\nEMC\nEMC', at);
      expect(end, id).toBeGreaterThan(at);
      expect(content.slice(at, end)).not.toContain('/MCID');
    }
    // Only the text boxes joined the structure, and the MCIDs run on with no gap for the shapes between them.
    const elems = paragraphs(doc);
    expect(elems.map((p) => [p.id, p.page, p.mcid])).toEqual([
      [null, 0, 0],
      ['alpha', 0, 1],
      ['omega', 0, 2],
      [null, 1, 0],
    ]);
    expect(leafletElements(doc).map((f) => f.id)).toEqual(['alpha', 'omega']);
    expect(content).toMatch(/\/Leaflet <<\/Id \(omega\)>> BDC\n\/P <<\/MCID 2>> BDC\nBT/);
  });
});

test('pens and markup are artifacts, a comment is an artifact bubble and a P text, and MCIDs run on', () => {
  const comment = commentObject({ id: 'cm', page: 0, x: 200, y: 300 });
  const bytes = savedTagged([penObject({ id: 'pn', highlighter: true }), markupObject({ id: 'mk' }), comment, ALPHA]);
  withDoc(bytes, (doc) => {
    const elems = paragraphs(doc);
    // The page's own paragraph (MCID 0), then the comment (1) and the box (2): the pen and markup took none.
    expect(elems.map((p) => [p.id, p.page, p.mcid])).toEqual([
      [null, 0, 0],
      ['cm', 0, 1],
      ['alpha', 0, 2],
      [null, 1, 0],
    ]);
    const content = contentOf(doc, 0);
    expect(content).toMatch(/\/Leaflet <<\/Id \(pn\)>> BDC\n\/Artifact BMC\nq\n\/LeafletGS1 gs\n[\s\S]*?\nf\nQ\nEMC\nEMC\n/);
    expect(content).toMatch(/\/Leaflet <<\/Id \(mk\)>> BDC\n\/Artifact BMC\nq\n\/LeafletGS1 gs\n[\s\S]*?\nf\nQ\nEMC\nEMC\n/);
    expect(content).toMatch(/\/Leaflet <<\/Id \(cm\)>> BDC\n\/Artifact BMC\nq\n[\s\S]*?\nB\nQ\nEMC\n\/P <<\/MCID 1>> BDC\nBT\n[\s\S]*?\nET\nEMC\nEMC\n/);
    expect(content).toContain('/Leaflet <</Id (alpha)>> BDC\n/P <</MCID 2>> BDC\nBT');
    const tree = parentTree(doc);
    expect(tree.get(0)).toEqual([elems[0].num, elems[1].num, elems[2].num]);
    expect(pageText(doc, 0)).toContain('Check this');
  });
});

test('untagged, annotations carry no marked content beyond their own', () => {
  const bytes = save(open(fixture('plain.pdf')).handle, [penObject(), markupObject(), commentObject()]);
  withDoc(bytes, (doc) => {
    const content = contentOf(doc, 0);
    expect(content).not.toContain('MCID');
    expect(content).not.toContain('Artifact');
  });
});
