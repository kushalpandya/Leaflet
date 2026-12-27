// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { fontsFor, parseObject } from '../../src/engine/objects';

const good = () => ({
  id: 'abc123',
  type: 'text',
  page: 7,
  x: 10,
  y: 20.5,
  width: 120,
  text: 'Hello',
  style: { font: 'arimo', bold: true, italic: false, size: 14, align: 'center', underline: true },
  color: '#2A1E17',
});

/** `good()` with `patch` applied; a key set to undefined is removed. */
function variant(patch: Record<string, unknown>, stylePatch: Record<string, unknown> = {}) {
  const o: Record<string, unknown> = { ...good(), ...patch };
  const style: Record<string, unknown> = { ...good().style, ...stylePatch };
  for (const k of Object.keys(style)) if (style[k] === undefined) delete style[k];
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return { ...o, style };
}

/** `parseObject`, narrowed to a text box. */
function parseText(value: unknown) {
  const o = parseObject(value);
  return o?.type === 'text' ? o : null;
}

describe('parseObject', () => {
  it('accepts a full text object and sets its page to 0', () => {
    expect(parseObject(good())).toEqual({ ...good(), page: 0 });
  });

  it('accepts a growing box (width null) and the size limits', () => {
    expect(parseText(variant({ width: null }))?.width).toBeNull();
    expect(parseText(variant({}, { size: 6 }))?.style.size).toBe(6);
    expect(parseText(variant({ width: 144 }, { size: 144 }))?.style.size).toBe(144);
  });

  it('accepts a fixed width exactly as wide as the size', () => {
    expect(parseText(variant({ width: 14 }))?.width).toBe(14);
  });

  it('accepts every alignment', () => {
    for (const align of ['left', 'center', 'right']) expect(parseText(variant({}, { align }))).not.toBeNull();
  });

  it('puts text through NFC and tabs as four spaces', () => {
    const o = parseText(variant({ text: 'e\u0301\tx' }));
    expect(o?.text).toBe('\u00e9    x');
  });

  it('reads a missing underline as false', () => {
    expect(parseText(variant({}, { underline: undefined }))?.style.underline).toBe(false);
  });

  it('keeps only known fields', () => {
    const o = parseObject({ ...good(), extra: 1, style: { ...good().style, other: 2 } });
    expect(o).toEqual({ ...good(), page: 0 });
  });

  it('accepts a 64 character id and a 100,000 character text', () => {
    expect(parseText(variant({ id: 'a'.repeat(64) }))).not.toBeNull();
    expect(parseText(variant({ text: 'a'.repeat(100_000) }))).not.toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'text'],
    ['a number', 3],
    ['an array', [good()]],
    ['undefined', undefined],
  ])('rejects %s', (_, value) => {
    expect(parseObject(value)).toBeNull();
  });

  it.each([
    ['another type', { type: 'image' }],
    ['no type', { type: undefined }],
    ['a number id', { id: 5 }],
    ['an empty id', { id: '' }],
    ['a 65 character id', { id: 'a'.repeat(65) }],
    ['no id', { id: undefined }],
    ['x NaN', { x: NaN }],
    ['x Infinity', { x: Infinity }],
    ['x a string', { x: '1' }],
    ['no y', { y: undefined }],
    ['y NaN', { y: NaN }],
    ['width 0', { width: 0 }],
    ['width narrower than the size', { width: 13.9 }],
    ['width negative', { width: -5 }],
    ['width NaN', { width: NaN }],
    ['width Infinity', { width: Infinity }],
    ['width a string', { width: '10' }],
    ['no width', { width: undefined }],
    ['text a number', { text: 1 }],
    ['no text', { text: undefined }],
    ['text over 100,000 characters', { text: 'a'.repeat(100_001) }],
    ['color without a hash', { color: '2A1E17' }],
    ['color short', { color: '#fff' }],
    ['color not hex', { color: '#GGGGGG' }],
    ['color a number', { color: 0 }],
    ['no color', { color: undefined }],
  ])('rejects %s', (_, patch) => {
    expect(parseText(variant(patch))).toBeNull();
  });

  it.each([
    ['an unknown font', { font: 'comic-sans' }],
    ['no font', { font: undefined }],
    ['bold a string', { bold: 'true' }],
    ['no bold', { bold: undefined }],
    ['italic a number', { italic: 1 }],
    ['no italic', { italic: undefined }],
    ['size 5', { size: 5 }],
    ['size 145', { size: 145 }],
    ['size 1000', { size: 1000 }],
    ['size NaN', { size: NaN }],
    ['size Infinity', { size: Infinity }],
    ['size a string', { size: '12' }],
    ['align justify', { align: 'justify' }],
    ['no align', { align: undefined }],
  ])('rejects %s', (_, stylePatch) => {
    expect(parseText(variant({}, stylePatch))).toBeNull();
  });

  it('rejects a missing or non-object style', () => {
    expect(parseObject({ ...good(), style: undefined })).toBeNull();
    expect(parseObject({ ...good(), style: null })).toBeNull();
    expect(parseObject({ ...good(), style: 'x' })).toBeNull();
  });
});

const image = () => ({
  id: 'img1',
  type: 'image',
  page: 3,
  x: 10,
  y: 20,
  width: 144,
  height: 60,
  rotation: 725,
  image: 'a'.repeat(64),
  signature: true,
});
const ink = () => ({
  id: 'ink1',
  type: 'ink',
  page: 3,
  x: 10,
  y: 20,
  width: 144,
  height: 48,
  rotation: -90,
  color: '#1F4E8C',
  strokes: [{ points: [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]] }],
});

describe('parseObject: images and ink', () => {
  it('accepts an image object, sets page 0 and normalises rotation', () => {
    expect(parseObject(image())).toEqual({ ...image(), page: 0, rotation: 5 });
  });

  it('accepts an ink object, sets page 0 and normalises rotation', () => {
    expect(parseObject(ink())).toEqual({ ...ink(), page: 0, rotation: 270 });
  });

  it('keeps only known fields', () => {
    expect(parseObject({ ...image(), extra: 1 })).not.toHaveProperty('extra');
  });

  const bad = (make: () => Record<string, unknown>, patch: Record<string, unknown>) => parseObject({ ...make(), ...patch });

  it('rejects an image with a bad size, rotation, hash or flag', () => {
    expect(bad(image, { width: 11.9 })).toBeNull();
    expect(bad(image, { height: 11.9 })).toBeNull();
    expect(bad(image, { width: Infinity })).toBeNull();
    expect(bad(image, { height: NaN })).toBeNull();
    expect(bad(image, { width: '144' })).toBeNull();
    expect(bad(image, { rotation: NaN })).toBeNull();
    expect(bad(image, { rotation: Infinity })).toBeNull();
    expect(bad(image, { x: NaN })).toBeNull();
    expect(bad(image, { image: 'a'.repeat(63) })).toBeNull();
    expect(bad(image, { image: 'A'.repeat(64) })).toBeNull();
    expect(bad(image, { image: 'g'.repeat(64) })).toBeNull();
    expect(bad(image, { signature: 'yes' })).toBeNull();
    expect(bad(image, { signature: undefined })).toBeNull();
    expect(bad(image, { id: '' })).toBeNull();
  });

  it('accepts the minimum size', () => {
    expect(bad(image, { width: 12, height: 12 })).not.toBeNull();
  });

  it('rejects ink with a bad colour or size', () => {
    expect(bad(ink, { color: 'red' })).toBeNull();
    expect(bad(ink, { color: '#12345' })).toBeNull();
    expect(bad(ink, { width: 5 })).toBeNull();
    expect(bad(ink, { rotation: NaN })).toBeNull();
  });

  it('rejects ink with no strokes', () => {
    expect(bad(ink, { strokes: [] })).toBeNull();
  });

  it('caps position and size at 100,000 points', () => {
    expect(bad(image, { x: 100_000, y: -100_000, width: 100_000, height: 100_000 })).not.toBeNull();
    expect(bad(image, { x: 100_001 })).toBeNull();
    expect(bad(image, { y: -100_001 })).toBeNull();
    expect(bad(image, { width: 100_001 })).toBeNull();
    expect(bad(ink, { height: 100_001 })).toBeNull();
    expect(bad(ink, { x: 1e300 })).toBeNull();
  });

  it('limits strokes and points', () => {
    const stroke = { points: [[0.5, 0.5, 0.5]] };
    expect(bad(ink, { strokes: Array.from({ length: 200 }, () => stroke) })).not.toBeNull();
    expect(bad(ink, { strokes: Array.from({ length: 201 }, () => stroke) })).toBeNull();
    const pts = (n: number) => ({ points: Array.from({ length: n }, () => [0.5, 0.5, 0.5]) });
    expect(bad(ink, { strokes: [pts(10_000), pts(10_000)] })).not.toBeNull();
    expect(bad(ink, { strokes: [pts(10_000), pts(10_001)] })).toBeNull();
  });

  it('rejects malformed strokes and points', () => {
    expect(bad(ink, { strokes: 'x' })).toBeNull();
    expect(bad(ink, { strokes: [{}] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[0.5, 0.5]] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[1.01, 0.5, 0.5]] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[0.5, -0.01, 0.5]] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[0.5, 0.5, 1.01]] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[0.5, 0.5, -0.01]] }] })).toBeNull();
    expect(bad(ink, { strokes: [{ points: [[NaN, 0.5, 0.5]] }] })).toBeNull();
  });
});

describe('fontsFor', () => {
  it('ignores images and ink', () => {
    expect(fontsFor([parseObject(image())!, parseObject(ink())!])).toEqual([]);
  });
});
