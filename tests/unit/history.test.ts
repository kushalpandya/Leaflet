// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { applyChanges, History, type Change } from '../../src/edit/history';
import type { PageObject, TextObject } from '../../src/engine/types';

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

const add = (o: PageObject, index?: number): Change => ({ kind: 'add', before: null, after: o, index });
const update = (before: PageObject, after: PageObject): Change => ({ kind: 'update', before, after });
const remove = (o: PageObject, index?: number): Change => ({ kind: 'remove', before: o, after: null, index });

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
