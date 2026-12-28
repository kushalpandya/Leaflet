// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { applyChanges, History, type Change } from '../../src/edit/history';
import type { FormValue, PageObject, TextObject } from '../../src/engine/types';

function box(id: string, text: string, x = 10): TextObject {
  return {
    id,
    type: 'text',
    page: 0,
    x,
    y: 20,
    width: null,
    text,
    style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
    color: '#2A1E17',
  };
}

const add = (o: PageObject, index?: number): Change<PageObject> => ({ kind: 'add', before: null, after: o, index });
const update = (before: PageObject, after: PageObject): Change<PageObject> => ({ kind: 'update', before, after });
const remove = (o: PageObject, index?: number): Change<PageObject> => ({ kind: 'remove', before: o, after: null, index });

test('undo and redo walk steps', () => {
  const h = new History();
  const a = box('b1', 'a');
  const ab = box('b1', 'ab');
  h.push([add(a)]);
  h.push([update(a, ab)]);
  expect(h.canUndo).toBe(true);
  expect(h.canRedo).toBe(false);
  expect(h.undo()).toEqual([update(ab, a)]);
  expect(h.undo()).toEqual([remove(a)]);
  expect(h.canUndo).toBe(false);
  expect(h.undo()).toBeNull();
  expect(h.canRedo).toBe(true);
  expect(h.redo()).toEqual([add(a)]);
  expect(h.redo()).toEqual([update(a, ab)]);
  expect(h.redo()).toBeNull();
});

test('a new push clears redo', () => {
  const h = new History();
  h.push([add(box('b1', 'a'))]);
  h.undo();
  expect(h.canRedo).toBe(true);
  h.push([add(box('b2', 'b'))]);
  expect(h.canRedo).toBe(false);
});

test('pushes with the same merge key become one step', () => {
  const h = new History();
  const empty = box('b1', '');
  h.push([add(empty)]);
  let last = empty;
  for (const text of ['H', 'Hi', 'Hi!']) {
    const next = box('b1', text);
    h.push([update(last, next)], 'type:b1');
    last = next;
  }
  // One step back restores the box as it was before typing started.
  expect(h.undo()).toEqual([update(box('b1', 'Hi!'), empty)]);
  expect(h.undo()).toEqual([remove(empty)]);
  expect(h.canUndo).toBe(false);
});

test('merging stops at another key, an undo, or a seal', () => {
  const h = new History();
  const v = (text: string) => box('b1', text);
  h.push([add(v(''))]);
  h.push([update(v(''), v('a'))], 'type:b1');
  h.push([update(v('a'), { ...v('a'), x: 30 })], 'move:b1');
  h.push([update({ ...v('a'), x: 30 }, { ...v('ab'), x: 30 })], 'type:b1');
  expect(h.undo()).toEqual([update({ ...v('ab'), x: 30 }, { ...v('a'), x: 30 })]);
  h.push([update({ ...v('a'), x: 30 }, { ...v('ax'), x: 30 })], 'move:b1');
  h.seal();
  h.push([update({ ...v('ax'), x: 30 }, { ...v('ax'), x: 40 })], 'move:b1');
  expect(h.undo()).toEqual([update({ ...v('ax'), x: 40 }, { ...v('ax'), x: 30 })]);
});

test('an add and a remove of the same box in one merged step cancel out', () => {
  const h = new History();
  const a = box('b1', 'a');
  h.push([add(a)], 'k');
  h.push([remove(a)], 'k');
  expect(h.canUndo).toBe(false);
});

test('revision names the state: undo returns to an earlier revision, every change makes a new one', () => {
  const h = new History();
  const start = h.revision;
  h.push([add(box('b1', 'a'))]);
  const first = h.revision;
  expect(first).not.toBe(start);
  h.push([update(box('b1', 'a'), box('b1', 'ab'))], 'type');
  const second = h.revision;
  h.push([update(box('b1', 'ab'), box('b1', 'abc'))], 'type');
  // Merged, but the content changed: a new revision.
  expect(h.revision).not.toBe(second);
  h.undo();
  expect(h.revision).toBe(first);
  h.undo();
  expect(h.revision).toBe(start);
  h.redo();
  expect(h.revision).toBe(first);
  h.clear();
  expect([start, first]).not.toContain(h.revision);
  expect(h.canUndo || h.canRedo).toBe(false);
});

test('applying changes adds, updates and removes, keeping each box in its place', () => {
  const a = box('a', 'a');
  const b = box('b', 'b');
  const c = box('c', 'c');
  let list: PageObject[] = [a, b, c];
  list = applyChanges(list, [remove(b, 1)]);
  expect(list.map((o) => o.id)).toEqual(['a', 'c']);
  // Undoing the removal puts it back where it was.
  list = applyChanges(list, [add(b, 1)]);
  expect(list.map((o) => o.id)).toEqual(['a', 'b', 'c']);
  list = applyChanges(list, [update(b, box('b', 'B'))]);
  expect(list[1]).toEqual(box('b', 'B'));
  list = applyChanges(list, [add(box('d', 'd'))]);
  expect(list.map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
});

const field = (name: string, value: string): FormValue => ({ id: `field:${name}`, type: 'field', name, value });
const addF = (o: PageObject | FormValue, index?: number): Change => ({ kind: 'add', before: null, after: o, index });
const updateF = (before: PageObject | FormValue, after: PageObject | FormValue): Change => ({ kind: 'update', before, after });
const removeF = (o: PageObject | FormValue, index?: number): Change => ({ kind: 'remove', before: o, after: null, index });

test('one step can hold an object and a field value, and undoes them together', () => {
  const h = new History();
  const a = box('b1', 'a');
  const empty = field('name', '');
  const ann = field('name', 'Ann');
  h.push([addF(a), addF(empty)], 'together');
  h.push([updateF(empty, ann)], 'together');
  const undone = h.undo();
  expect(undone).toEqual([removeF(ann), removeF(a)]);
  // Applied to each list by type, the way the model does.
  expect(applyChanges([ann], [undone![0] as Change<FormValue>])).toEqual([]);
  expect(h.redo()).toEqual([addF(a), addF(ann)]);
});

test('an object and a field with the same name stay separate entries of one merged step', () => {
  const a = box('name', 'text');
  const f = field('name', 'x');
  const g = field('name', 'xy');
  const h = new History();
  h.push([addF(a), addF(f)], 'k');
  h.push([updateF(f, g)], 'k');
  expect(h.undo()).toEqual([removeF(g), removeF(a)]);
});

test('applyChanges is generic over entries with an id', () => {
  const one = field('a', '1');
  const two = field('a', '2');
  expect(applyChanges<FormValue>([], [{ kind: 'add', before: null, after: one }])).toEqual([one]);
  expect(applyChanges<FormValue>([one], [{ kind: 'update', before: one, after: two }])).toEqual([two]);
  expect(applyChanges<FormValue>([two], [{ kind: 'remove', before: two, after: null }])).toEqual([]);
});
