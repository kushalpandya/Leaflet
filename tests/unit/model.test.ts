// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, test } from 'vitest';
import { EditModel, inputText, newTextObject } from '../../src/edit/model.svelte';
import type { InkObject, PageObject, TextObject, TextSource } from '../../src/engine/types';
import { commentObject, lineObject, markupObject, penObject, redactObject, shapeObject } from './helpers';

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

test('a shape and a line go through parseObject', () => {
  const model = new EditModel();
  expect(model.add(shapeObject({ id: 's1', rotation: 450 }))).toBe(true);
  expect(model.objects[0]).toMatchObject({ type: 'shape', rotation: 90, page: 0 });
  expect(model.add(shapeObject({ id: 's2', width: 5 }))).toBe(false);
  expect(model.add(shapeObject({ id: 's3', thickness: 100 }))).toBe(false);
  expect(model.update('s1', { width: 5 })).toBe(false);
  expect(model.objects[0]).toMatchObject({ width: 100 });
  expect(model.update('s1', { fill: '#1F4E8C', thickness: 5 })).toBe(true);
  expect(model.objects[0]).toMatchObject({ fill: '#1F4E8C', thickness: 5 });
  model.undo();
  expect(model.objects[0]).toMatchObject({ fill: null, thickness: 2 });

  expect(model.add(lineObject({ id: 'l1', page: 2 }))).toBe(true);
  expect(model.objects[1]).toMatchObject({ type: 'line', page: 2, x1: 40 });
  expect(model.add(lineObject({ id: 'l2', x2: 42 }))).toBe(false);
  // Shortening a line below 6 pt is refused and changes nothing.
  expect(model.update('l1', { x2: 43 })).toBe(false);
  expect(model.objects[1]).toMatchObject({ x2: 160 });
  expect(model.update('l1', { x2: 50, arrow: true })).toBe(true);
  expect(model.objects[1]).toMatchObject({ x2: 50, arrow: true });
  expect(model.update('l1', { y1: Number.NaN })).toBe(false);
  expect(model.objects).toHaveLength(2);
});

test('load drops shapes and lines that break the rules', () => {
  const model = new EditModel();
  model.load([shapeObject(), shapeObject({ id: 'bad', height: 1 }), lineObject(), lineObject({ id: 'short', x2: 41 })]);
  expect(model.objects.map((o) => o.id)).toEqual(['shp1', 'ln1']);
});

test('a pen, a markup and a comment go through parseObject', () => {
  const model = new EditModel();
  expect(model.add(penObject({ id: 'p1', rotation: 450, page: 2 }))).toBe(true);
  expect(model.objects[0]).toMatchObject({ type: 'pen', rotation: 90, page: 2 });
  expect(model.add(penObject({ id: 'p2', strokes: [] }))).toBe(false);
  expect(model.add(penObject({ id: 'p3', thickness: 100 }))).toBe(false);
  expect(model.update('p1', { thickness: 5 })).toBe(true);
  expect(model.objects[0]).toMatchObject({ thickness: 5 });
  // A pen's strokes array is kept when a patch leaves it alone.
  const strokes = (model.objects[0] as { strokes: unknown }).strokes;
  expect(model.update('p1', { x: 70 })).toBe(true);
  expect((model.objects[0] as { strokes: unknown }).strokes).toBe(strokes);
  expect(model.update('p1', { width: 5 })).toBe(false);

  expect(model.add(markupObject({ id: 'm1', page: 1 }))).toBe(true);
  expect(model.objects[1]).toMatchObject({ type: 'markup', page: 1 });
  expect(model.add(markupObject({ id: 'm2', quads: [] }))).toBe(false);
  expect(model.update('m1', { color: '#A8E6A1' })).toBe(true);
  expect(model.objects[1]).toMatchObject({ color: '#A8E6A1' });
  expect(model.update('m1', { color: 'green' })).toBe(false);

  expect(model.add(commentObject({ id: 'c1', page: 3, text: 'e\u0301' }))).toBe(true);
  expect(model.objects[2]).toMatchObject({ type: 'comment', page: 3, text: '\u00e9' });
  expect(model.update('c1', { width: 10 })).toBe(false);
  expect(model.objects[2]).toMatchObject({ width: 160 });
  expect(model.update('c1', { tailX: 10, tailY: 20, fill: '#FFFFFF' })).toBe(true);
  expect(model.objects[2]).toMatchObject({ tailX: 10, tailY: 20, fill: '#FFFFFF' });
  model.undo();
  expect(model.objects[2]).toMatchObject({ tailX: 150, fill: '#FFF4C2' });
});

test('load drops annotations that break the rules', () => {
  const model = new EditModel();
  model.load([penObject(), penObject({ id: 'bad', strokes: [] }), markupObject(), markupObject({ id: 'badm', quads: [] }), commentObject(), commentObject({ id: 'badc', width: 5 })]);
  expect(model.objects.map((o) => o.id)).toEqual(['pen1', 'mk1', 'cm1']);
});

test('a box goes through the same rules as other objects', () => {
  const model = new EditModel();
  expect(model.add(redactObject({ width: 2 }))).toBe(false);
  expect(model.objects).toEqual([]);
  expect(model.add(redactObject({ id: 'ok', width: 4 }))).toBe(true);
  expect(model.objects).toHaveLength(1);
  // An update that breaks the rules is refused and changes nothing.
  expect(model.update('ok', { width: 3 })).toBe(false);
  expect(model.objects[0]).toMatchObject({ width: 4 });
  expect(model.update('ok', { x: 30, width: 50 })).toBe(true);
  expect(model.objects[0]).toMatchObject({ x: 30, width: 50 });
});

test('loading drops a stored box that breaks the rules and keeps its page', () => {
  const model = new EditModel();
  model.load([redactObject({ id: 'a', page: 2 }), redactObject({ id: 'b', height: 1 })]);
  expect(model.objects).toEqual([redactObject({ id: 'a', page: 2 })]);
});

describe('form values', () => {
  it('setField adds, then updates, with no step when unchanged', () => {
    const model = new EditModel();
    expect(model.fieldValue('name')).toBeUndefined();
    expect(model.setField('name', 'Ann')).toBe(true);
    expect(model.fields).toEqual([{ id: 'field:name', type: 'field', name: 'name', value: 'Ann' }]);
    expect(model.fieldValue('name')).toBe('Ann');
    const revision = model.revision;
    expect(model.setField('name', 'Ann')).toBe(true);
    expect(model.revision).toBe(revision);
    expect(model.setField('name', 'Anne')).toBe(true);
    expect(model.fields).toHaveLength(1);
    expect(model.fieldValue('name')).toBe('Anne');
    expect(model.revision).not.toBe(revision);
  });

  it('refuses an invalid value and changes nothing', () => {
    const model = new EditModel();
    expect(model.setField('', 'x')).toBe(false);
    expect(model.setField('n', 'x'.repeat(100_001))).toBe(false);
    expect(model.fields).toEqual([]);
    expect(model.canUndo).toBe(false);
  });

  it('a merge key makes typing one step, undone to the first entry', () => {
    const model = new EditModel();
    model.setField('name', 'A', 'type:name');
    model.setField('name', 'An', 'type:name');
    model.setField('name', 'Ann', 'type:name');
    model.undo();
    expect(model.fields).toEqual([]);
    expect(model.canUndo).toBe(false);
    expect(model.canRedo).toBe(true);
    model.redo();
    expect(model.fieldValue('name')).toBe('Ann');
  });

  it('undo goes back one value, not to nothing, once the entry existed', () => {
    const model = new EditModel();
    model.setField('name', 'Ann');
    model.setField('name', 'Bob');
    model.undo();
    expect(model.fieldValue('name')).toBe('Ann');
    model.undo();
    expect(model.fieldValue('name')).toBeUndefined();
  });

  it('keeps the objects array when a value changes, and the fields array when an object changes', () => {
    const model = new EditModel();
    model.add(newTextObject(0, 1, 2));
    const objects = model.objects;
    model.setField('name', 'Ann');
    expect(model.objects).toBe(objects);
    const fields = model.fields;
    model.add(newTextObject(0, 3, 4));
    expect(model.fields).toBe(fields);
    model.undo();
    expect(model.fields).toBe(fields);
    model.undo();
    model.undo();
    expect(model.fields).toEqual([]);
  });

  it('objects and values share one history', () => {
    const model = new EditModel();
    model.add(newTextObject(0, 1, 2));
    model.setField('name', 'Ann');
    model.undo();
    expect(model.objects).toHaveLength(1);
    expect(model.fields).toEqual([]);
    model.undo();
    expect(model.objects).toEqual([]);
    expect(model.canUndo).toBe(false);
  });

  it('calls onChange for a value change', () => {
    let changes = 0;
    const model = new EditModel(() => changes++);
    model.setField('name', 'Ann');
    model.undo();
    expect(changes).toBe(2);
  });

  it('load takes values through the rules, with no history', () => {
    const model = new EditModel();
    model.load([], [
      { id: 'x', type: 'field', name: 'a', value: 'one' },
      { id: 'field:b', type: 'field', name: '', value: 'bad' },
      { id: 'field:c', type: 'field', name: 'c', value: 'line\r\nbreak' },
    ]);
    expect(model.fields).toEqual([
      { id: 'field:a', type: 'field', name: 'a', value: 'one' },
      { id: 'field:c', type: 'field', name: 'c', value: 'line\nbreak' },
    ]);
    expect(model.canUndo).toBe(false);
    model.load([]);
    expect(model.fields).toEqual([]);
  });
});

describe('an edited line`s source', () => {
  const source = (): TextSource => ({
    key: '72.00:100.00:5',
    text: 'Hello',
    box: [72, 80, 120, 105],
    mask: '#FFFFFF',
    targets: [[75, 94]],
    ascent: 0.9,
    descent: 0.2,
    anchor: 'left',
    point: null,
    fonts: [{ id: 'a'.repeat(32), name: 'ABCDEF+Test', glyphs: { H: [1, 500] } }],
    space: 300,
    tracking: 0,
    standIn: false,
  });
  const edited = (): TextObject => ({ ...newTextObject(0, 72, 89), text: 'Hello', source: source() });

  it('is kept through add, update and load', () => {
    const model = new EditModel();
    const box = edited();
    model.add(box);
    expect(model.objects[0]).toEqual(box);
    model.update(box.id, { text: 'Hello!' });
    expect(model.objects[0]).toMatchObject({ text: 'Hello!', source: source() });
    model.update(box.id, { x: 80 }, 'move');
    expect((model.objects[0] as TextObject).source).toEqual(source());
    model.undo();
    model.undo();
    expect((model.objects[0] as TextObject).source).toEqual(source());
    const other = new EditModel();
    other.load([box]);
    expect(other.objects[0]).toEqual(box);
  });

  it('keeps the very same source object while the line only moves or is retyped', () => {
    const model = new EditModel();
    model.add(edited());
    const before = (model.objects[0] as TextObject).source;
    model.update(model.objects[0].id, { x: 90 });
    model.update(model.objects[0].id, { text: 'Hi' });
    expect((model.objects[0] as TextObject).source).toBe(before);
  });

  it('takes the whole line out when it breaks its rules: never a plain box over the original', () => {
    const broken = { ...edited(), source: { ...source(), key: '' } } as TextObject;
    const model = new EditModel();
    expect(model.add(broken)).toBe(false);
    expect(model.objects).toHaveLength(0);
    expect(model.canUndo).toBe(false);
    const loaded = new EditModel();
    loaded.load([{ ...edited(), source: 'nope' } as unknown as TextObject, { ...edited(), source: null } as unknown as TextObject, edited()]);
    expect(loaded.objects).toHaveLength(1);
    expect(loaded.objects[0]).toHaveProperty('source');
    // An update that would break it is refused, and the line stays as it was.
    const model2 = new EditModel();
    const box = edited();
    model2.add(box);
    expect(model2.update(box.id, { source: { ...source(), tracking: 9999 } })).toBe(false);
    expect(model2.objects[0]).toMatchObject({ text: 'Hello', source: source() });
    // A box that never had a source is an ordinary text box.
    const plain = new EditModel();
    expect(plain.add({ ...newTextObject(0, 10, 10), source: undefined })).toBe(true);
    expect(plain.objects[0]).not.toHaveProperty('source');
  });
});

describe('an edited line in the model (what editRun, typing and leaving do)', () => {
  const source: TextSource = {
    key: '72.00:100.00:5', text: 'Hello', box: [72, 80, 120, 105], mask: '#FFFFFF', targets: [[75, 94]], ascent: 0.9, descent: 0.2,
    anchor: 'left', point: null, fonts: [], space: 300, tracking: 0, standIn: false,
  };
  const line = (): TextObject => ({
    id: 'e1', type: 'text', page: 0, x: 72, y: 89, width: null, text: 'Hello',
    style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false }, color: '#000000', source,
  });
  const key = 'text:e1';

  it('adding it and typing in it are one step to undo', () => {
    const model = new EditModel(() => {});
    model.add(line(), key);
    model.update('e1', { text: 'Hello!' }, key);
    model.update('e1', { text: 'Hello!!' }, key);
    model.seal();
    expect(model.objects[0].type === 'text' && model.objects[0].source?.key).toBe(source.key);
    model.undo();
    expect(model.objects).toHaveLength(0);
    expect(model.canUndo).toBe(false);
  });

  it('removing an unchanged line with the typing key leaves no step', () => {
    const model = new EditModel(() => {});
    const start = model.revision;
    model.add(line(), key);
    model.remove('e1', key);
    model.seal();
    expect(model.objects).toHaveLength(0);
    expect(model.canUndo).toBe(false);
    expect(model.revision).not.toBeUndefined();
    expect(start).toBeDefined();
  });

  it('an emptied line stays (with its source) so the save can remove the original', () => {
    const model = new EditModel(() => {});
    model.add(line(), key);
    model.update('e1', { text: '' }, key);
    model.seal();
    expect(model.objects).toHaveLength(1);
    const o = model.objects[0];
    expect(o.type === 'text' && o.text === '' && o.source !== undefined).toBe(true);
  });
});

describe('load with objects this version does not know', () => {
  it('leaves out an unknown type, a non-object and a text box with no style, and keeps the rest', () => {
    const model = new EditModel();
    const box = newTextObject(0, 1, 2);
    const future = { id: 'f1', type: 'sticker', page: 0, x: 1, y: 1 };
    const noStyle = { id: 'f2', type: 'text', page: 0, x: 1, y: 1, width: null, text: 'x', color: '#000000' };
    const styled = { ...future, style: box.style, text: 'looks like text' };
    expect(() => model.load([future, null, 'x', 7, noStyle, styled, box, shapeObject()] as never)).not.toThrow();
    expect(model.objects.map((o) => o.type)).toEqual(['text', 'shape']);
    expect(model.objects[0].id).toBe(box.id);
  });

  it('refuses to add or update into an unknown type', () => {
    const model = new EditModel();
    expect(model.add({ id: 'f1', type: 'sticker', page: 0 } as never)).toBe(false);
    expect(model.objects).toEqual([]);
  });
});

describe('moving an ink or pen object', () => {
  it('is one step and keeps the same strokes array, whatever else it changes', () => {
    for (const make of [() => penObject(), () => ({ ...penObject(), type: 'ink' as const, color: '#2A1E17' })]) {
      const model = new EditModel();
      const o = make();
      model.add(o as never);
      const strokes = (model.objects[0] as InkObject).strokes;
      expect(model.update(o.id, { x: o.x + 5 })).toBe(true);
      expect((model.objects[0] as InkObject).strokes).toBe(strokes);
      expect(model.objects[0]).toMatchObject({ x: o.x + 5 });
      const revision = model.revision;
      expect(model.update(o.id, { x: o.x + 5 })).toBe(true);
      expect(model.revision).toBe(revision);
      model.undo();
      expect(model.objects[0]).toMatchObject({ x: o.x });
    }
  });
});

describe('replaceAll', () => {
  const textBox = (id: string, text = id) => ({ ...newTextObject(0, 10, 10), id, text });

  it('makes everything the given lists in one step, and undo and redo bring it all back in order', () => {
    const model = new EditModel();
    const [a, b] = [textBox('a'), textBox('b')];
    model.add(a);
    model.add(b);
    model.setField('name', 'Ada');
    model.setField('city', 'Rome');
    const [fieldName, fieldCity] = model.fields;
    expect(model.replaceAll([a], [])).toBe(true);
    expect(model.objects).toEqual([a]);
    expect(model.fields).toEqual([]);
    model.undo();
    expect(model.objects).toEqual([a, b]);
    expect(model.fields).toEqual([fieldName, fieldCity]);
    model.redo();
    expect(model.objects).toEqual([a]);
    expect(model.fields).toEqual([]);
  });

  it('can add what the model does not hold, in the target order, and undo takes it away again', () => {
    const model = new EditModel();
    const [a, b, c] = [textBox('a'), textBox('b'), textBox('c')];
    model.add(b);
    model.replaceAll([a, b, c], [{ id: 'field:x', type: 'field', name: 'x', value: '1' }]);
    expect(model.objects.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(model.fieldValue('x')).toBe('1');
    model.undo();
    expect(model.objects.map((o) => o.id)).toEqual(['b']);
    expect(model.fields).toEqual([]);
  });

  it('is a new revision that can be undone', () => {
    const model = new EditModel();
    model.add(textBox('a'));
    const before = model.revision;
    model.replaceAll([], []);
    expect(model.revision).not.toBe(before);
    expect(model.canUndo).toBe(true);
    model.undo();
    expect(model.revision).toBe(before);
  });

  it('is never merged with typing before or after it', () => {
    const model = new EditModel();
    model.setField('f', 'a', 'k');
    model.replaceAll([], []);
    model.setField('f', 'b', 'k');
    model.undo();
    expect(model.fieldValue('f')).toBeUndefined();
    model.undo();
    expect(model.fieldValue('f')).toBe('a');
    model.undo();
    expect(model.fieldValue('f')).toBeUndefined();
  });

  it('does nothing, and says so, when the model already holds the lists', () => {
    let changes = 0;
    const model = new EditModel(() => changes++);
    const a = textBox('a');
    model.add(a);
    model.setField('f', 'v');
    const revision = model.revision;
    changes = 0;
    expect(model.replaceAll([a], [{ id: 'field:f', type: 'field', name: 'f', value: 'v' }])).toBe(false);
    expect(model.revision).toBe(revision);
    expect(changes).toBe(0);
  });

  it('leaves the objects array itself alone when only the values differ, and the values when only the objects do', () => {
    const model = new EditModel();
    const a = textBox('a');
    model.add(a);
    model.setField('f', 'v');
    const objects = model.objects;
    expect(model.replaceAll([a], [])).toBe(true);
    expect(model.objects).toBe(objects);
    expect(model.fields).toEqual([]);
    model.setField('g', 'w');
    const fields = model.fields;
    expect(model.replaceAll([], fields)).toBe(true);
    expect(model.fields).toBe(fields);
    expect(model.objects).toEqual([]);
    model.undo();
    expect(model.objects).toEqual([a]);
  });

  it('keeps an object the model holds as it is the very same one when another changes', () => {
    const model = new EditModel();
    const [a, b] = [textBox('a'), textBox('b')];
    model.add(a);
    model.add(b);
    const [heldA] = model.objects;
    expect(model.replaceAll([{ ...a }, { ...b, text: 'changed' }], [])).toBe(true);
    expect(model.objects[0]).toBe(heldA);
    expect(model.objects[1].id).toBe('b');
    expect((model.objects[1] as { text: string }).text).toBe('changed');
    model.undo();
    expect(model.objects[0]).toBe(heldA);
    expect(model.objects.map((o) => (o as { text: string }).text)).toEqual(['a', 'b']);
  });

  it('leaves out an invalid target object', () => {
    const model = new EditModel();
    const a = textBox('a');
    const bad = { id: 'p', type: 'image', page: 0, x: 0, y: 0, width: 0, height: 20, rotation: 0, image: 'a'.repeat(64), signature: false } as PageObject;
    expect(model.replaceAll([a, bad], [])).toBe(true);
    expect(model.objects).toEqual([a]);
  });
});
