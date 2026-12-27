// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { EditModel, inputText, newTextObject } from '../../src/edit/model.svelte';
import type { InkObject } from '../../src/engine/types';

test('a new text box has the default style', () => {
  const box = newTextObject(2, 30, 40);
  expect(box).toMatchObject({
    type: 'text',
    page: 2,
    x: 30,
    y: 40,
    width: null,
    text: '',
    style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
    color: '#2A1E17',
  });
  expect(box.id).toMatch(/^[a-km-np-z2-9]{10}$/);
  expect(newTextObject(0, 0, 0).id).not.toBe(box.id);
});

test('text is composed and tabs become spaces at input', () => {
  expect(inputText('e\u0301\tx')).toBe('\u00e9    x');
});

test('add, update, remove, undo and redo', () => {
  let changes = 0;
  const model = new EditModel(() => changes++);
  const start = model.revision;
  const box = newTextObject(0, 10, 10);
  model.add({ ...box, text: 'a\t' });
  expect(model.objects).toEqual([{ ...box, text: 'a    ' }]);
  model.update(box.id, { text: 'ab' }, `type:${box.id}`);
  model.update(box.id, { text: 'abc' }, `type:${box.id}`);
  model.update(box.id, { x: 20 });
  expect(model.objects[0]).toMatchObject({ text: 'abc', x: 20 });
  expect(model.canUndo).toBe(true);
  model.undo();
  expect(model.objects[0]).toMatchObject({ text: 'abc', x: 10 });
  model.undo();
  expect(model.objects[0]).toMatchObject({ text: 'a    ' });
  expect(model.canRedo).toBe(true);
  model.redo();
  expect(model.objects[0]).toMatchObject({ text: 'abc' });
  model.remove(box.id);
  expect(model.objects).toEqual([]);
  model.undo();
  model.undo();
  model.undo();
  expect(model.objects).toEqual([]);
  expect(model.revision).toBe(start);
  expect(changes).toBe(11);
});

test('an update that changes nothing is not a step', () => {
  const model = new EditModel();
  const box = newTextObject(0, 10, 10);
  model.add(box);
  const revision = model.revision;
  model.update(box.id, { x: 10 });
  model.update('missing', { x: 99 });
  expect(model.revision).toBe(revision);
});

test('load replaces the boxes and forgets history', () => {
  const model = new EditModel();
  model.add(newTextObject(0, 1, 1));
  const before = model.revision;
  const loaded = { ...newTextObject(1, 5, 5), text: 'kept' };
  model.load([loaded]);
  expect(model.objects).toEqual([loaded]);
  expect(model.canUndo).toBe(false);
  expect(model.revision).not.toBe(before);
});

test('a box created and removed in one editing session leaves no step', () => {
  const model = new EditModel();
  const start = model.revision;
  const box = newTextObject(0, 10, 10);
  const key = `text:${box.id}`;
  model.add(box, key);
  model.update(box.id, { text: 'x' }, key);
  model.update(box.id, { text: '' }, key);
  model.remove(box.id, key);
  expect(model.objects).toEqual([]);
  expect(model.canUndo).toBe(false);
  expect(model.revision).toBe(start);
});

test('stored boxes without underline load as not underlined', () => {
  const model = new EditModel();
  const old = newTextObject(0, 5, 5);
  const { underline: _, ...style } = old.style;
  model.load([{ ...old, style } as unknown as typeof old]);
  expect(model.objects[0]).toMatchObject({ style: { underline: false } });
});

test('updating an ink object without strokes keeps the same strokes array', () => {
  const model = new EditModel();
  const strokes = [{ points: [[0.1, 0.2, 0.5], [0.8, 0.7, 0.5]] as [number, number, number][] }];
  model.add({ id: 'ink2', type: 'ink', page: 0, x: 10, y: 10, width: 100, height: 50, rotation: 0, color: '#2A1E17', strokes });
  const first = (model.objects[0] as InkObject).strokes;
  model.update('ink2', { x: 5 });
  model.update('ink2', { rotation: 30, width: 120 });
  expect(model.objects[0]).toMatchObject({ x: 5, rotation: 30, width: 120 });
  expect((model.objects[0] as InkObject).strokes).toBe(first);
  // New strokes in a patch are taken (and parsed) as before.
  model.update('ink2', { strokes: [{ points: [[0.5, 0.5, 0.5]] }] } as never);
  expect((model.objects[0] as InkObject).strokes).not.toBe(first);
});

test('rotating an ink object is one undo step', () => {
  const model = new EditModel();
  const ink = {
    id: 'ink1',
    type: 'ink' as const,
    page: 0,
    x: 10,
    y: 10,
    width: 144,
    height: 48,
    rotation: 0,
    color: '#2A1E17',
    strokes: [{ points: [[0.1, 0.5, 0.5] as [number, number, number], [0.9, 0.5, 0.5] as [number, number, number]] }],
  };
  model.add(ink);
  model.update('ink1', { rotation: 90 });
  expect(model.objects[0]).toMatchObject({ type: 'ink', rotation: 90 });
  model.undo();
  expect(model.objects[0]).toMatchObject({ rotation: 0 });
  model.redo();
  expect(model.objects[0]).toMatchObject({ rotation: 90 });
});

test('an item that is not finite is not taken in', () => {
  const model = new EditModel();
  const added = model.add({
    id: 'img1',
    type: 'image',
    page: 0,
    x: 0,
    y: 0,
    width: 50,
    height: 50,
    rotation: 450,
    image: 'b'.repeat(64),
    signature: false,
  });
  expect(model.objects[0]).toMatchObject({ rotation: 90, page: 0 });
  expect(added).toBe(true);
  expect(model.update('img1', { width: Number.NaN })).toBe(false);
  expect(model.objects[0]).toMatchObject({ width: 50 });
  expect(model.update('img1', { width: 60 })).toBe(true);
  expect(model.update('img1', { width: 60 })).toBe(true); // no change is not a rejection
  expect(model.update('nope', { width: 60 })).toBe(false);
  expect(model.add({ id: 'img2', type: 'image', page: 0, x: 0, y: 0, width: 5, height: 50, rotation: 0, image: 'b'.repeat(64), signature: false })).toBe(false);
  expect(model.objects).toHaveLength(1);
});
