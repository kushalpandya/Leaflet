// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { commentHeight, fontsFor, layoutOf, parseFormValue, parseObject, textOrigin } from '../../src/engine/objects';
import { isComment, isItem, isLine, isMarkup, isRedact, isTextual } from '../../src/engine/types';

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

const shape = () => ({
  id: 'shp1',
  type: 'shape',
  page: 2,
  kind: 'ellipse',
  x: 10,
  y: 20,
  width: 96,
  height: 64,
  rotation: -30,
  stroke: '#B3261E',
  thickness: 2,
  fill: '#1F4E8C',
});
const line = () => ({
  id: 'ln1',
  type: 'line',
  page: 2,
  arrow: true,
  x1: 10,
  y1: 20,
  x2: 110,
  y2: 80,
  stroke: '#B3261E',
  thickness: 3,
});

describe('parseObject: shapes and lines', () => {
  const bad = (make: () => Record<string, unknown>, patch: Record<string, unknown>) => parseObject({ ...make(), ...patch });

  it('accepts a shape, sets page 0 and normalises rotation', () => {
    expect(parseObject(shape())).toEqual({ ...shape(), page: 0, rotation: 330 });
    expect(parseObject({ ...shape(), fill: null })).toMatchObject({ fill: null });
    for (const kind of ['rectangle', 'ellipse', 'triangle']) expect(bad(shape, { kind })).toMatchObject({ kind });
  });

  it('accepts a line and sets page 0', () => {
    expect(parseObject(line())).toEqual({ ...line(), page: 0 });
    expect(bad(line, { arrow: false })).toMatchObject({ arrow: false });
  });

  it('is an item for shapes, not for lines', () => {
    expect(isItem(parseObject(shape())!)).toBe(true);
    expect(isItem(parseObject(line())!)).toBe(false);
    expect(isLine(parseObject(line())!)).toBe(true);
    expect(isLine(parseObject(shape())!)).toBe(false);
  });

  it('drops unknown fields', () => {
    expect(parseObject({ ...shape(), extra: 1 })).not.toHaveProperty('extra');
    expect(parseObject({ ...line(), extra: 1, x: 5 })).not.toHaveProperty('extra');
    expect(parseObject({ ...line(), x: 5 })).not.toHaveProperty('x');
  });

  it('rejects a shape with a bad kind, size, rotation, colour, fill or thickness', () => {
    expect(bad(shape, { kind: 'star' })).toBeNull();
    expect(bad(shape, { kind: undefined })).toBeNull();
    expect(bad(shape, { width: 11.9 })).toBeNull();
    expect(bad(shape, { height: 11.9 })).toBeNull();
    expect(bad(shape, { rotation: NaN })).toBeNull();
    expect(bad(shape, { stroke: 'red' })).toBeNull();
    expect(bad(shape, { stroke: '#12345' })).toBeNull();
    expect(bad(shape, { stroke: undefined })).toBeNull();
    expect(bad(shape, { fill: 'red' })).toBeNull();
    expect(bad(shape, { fill: undefined })).toBeNull();
    expect(bad(shape, { fill: '#12345' })).toBeNull();
    expect(bad(shape, { thickness: undefined })).toBeNull();
  });

  it('accepts the shape minimum', () => {
    expect(bad(shape, { width: 12, height: 12 })).not.toBeNull();
  });

  it('rejects a line that is too short, or has a bad flag, colour or end', () => {
    expect(bad(line, { x2: 12, y2: 20 })).toBeNull();
    expect(bad(line, { x2: 16, y2: 20 })).not.toBeNull();
    expect(bad(line, { x1: 0, y1: 0, x2: 5.9, y2: 0 })).toBeNull();
    expect(bad(line, { x1: 0, y1: 0, x2: 6, y2: 0 })).not.toBeNull();
    expect(bad(line, { x1: 0, y1: 0, x2: 4, y2: 4 })).toBeNull();
    expect(bad(line, { arrow: 'yes' })).toBeNull();
    expect(bad(line, { arrow: undefined })).toBeNull();
    expect(bad(line, { stroke: 'red' })).toBeNull();
    for (const k of ['x1', 'y1', 'x2', 'y2']) {
      expect(bad(line, { [k]: NaN })).toBeNull();
      expect(bad(line, { [k]: undefined })).toBeNull();
    }
  });

  it('limits thickness to 0.25 through 72 points', () => {
    for (const make of [shape, line]) {
      expect(bad(make, { thickness: 0.25 })).not.toBeNull();
      expect(bad(make, { thickness: 72 })).not.toBeNull();
      expect(bad(make, { thickness: 4.5 })).not.toBeNull();
      expect(bad(make, { thickness: 0.24 })).toBeNull();
      expect(bad(make, { thickness: 72.01 })).toBeNull();
      expect(bad(make, { thickness: 0 })).toBeNull();
      expect(bad(make, { thickness: -1 })).toBeNull();
      expect(bad(make, { thickness: NaN })).toBeNull();
      expect(bad(make, { thickness: Infinity })).toBeNull();
      expect(bad(make, { thickness: '2' })).toBeNull();
    }
  });

  it('caps every coordinate at 100,000 points', () => {
    expect(bad(shape, { x: 100_001 })).toBeNull();
    expect(bad(shape, { height: 100_001 })).toBeNull();
    expect(bad(line, { x1: -100_000, y1: 100_000, x2: 100_000, y2: -100_000 })).not.toBeNull();
    for (const k of ['x1', 'y1', 'x2', 'y2']) {
      expect(bad(line, { [k]: 100_001 })).toBeNull();
      expect(bad(line, { [k]: -100_001 })).toBeNull();
      expect(bad(line, { [k]: 1e300 })).toBeNull();
    }
  });
});

describe('fontsFor', () => {
  it('ignores images, ink, shapes and lines', () => {
    expect(fontsFor([parseObject(image())!, parseObject(ink())!, parseObject(shape())!, parseObject(line())!])).toEqual([]);
  });
});

const pen = () => ({
  id: 'pn1',
  type: 'pen',
  page: 4,
  x: 10,
  y: 20,
  width: 80,
  height: 30,
  rotation: -90,
  highlighter: false,
  color: '#2A1E17',
  thickness: 2,
  strokes: [{ points: [[0, 0, 0], [0.5, 0.5, 0.5], [1, 1, 1]] }],
});
const markup = () => ({
  id: 'mk1',
  type: 'markup',
  page: 3,
  kind: 'highlight',
  color: '#FFE45C',
  quads: [[10, 10, 110, 10, 10, 30, 110, 30], [10, 30, 60, 30, 10, 50, 60, 50]],
});
const comment = () => ({
  id: 'cm1',
  type: 'comment',
  page: 2,
  x: 20,
  y: 30,
  width: 160,
  text: 'Look here',
  style: { font: 'arimo', bold: false, italic: true, size: 12, align: 'left', underline: false },
  color: '#2A1E17',
  fill: '#FFF4C2',
  tailX: 100,
  tailY: 200,
});

describe('parseObject: pens, markup and comments', () => {
  const bad = (make: () => Record<string, unknown>, patch: Record<string, unknown>) => parseObject({ ...make(), ...patch });

  it('round trips a pen and a highlighter, normalising rotation and setting page 0', () => {
    expect(parseObject(pen())).toEqual({ ...pen(), page: 0, rotation: 270 });
    expect(bad(pen, { highlighter: true, thickness: 12, color: '#FFE45C' })).toMatchObject({ type: 'pen', highlighter: true, thickness: 12 });
    expect(isItem(parseObject(pen())!)).toBe(true);
  });

  it('round trips markup and a comment', () => {
    expect(parseObject(markup())).toEqual({ ...markup(), page: 0 });
    expect(parseObject(comment())).toEqual({ ...comment(), page: 0 });
    expect(isMarkup(parseObject(markup())!)).toBe(true);
    expect(isItem(parseObject(markup())!)).toBe(false);
    expect(isComment(parseObject(comment())!)).toBe(true);
    expect(isTextual(parseObject(comment())!)).toBe(true);
    expect(isTextual(parseObject(pen())!)).toBe(false);
  });

  it('drops unknown fields, and a markup has no x or y', () => {
    expect(parseObject({ ...pen(), extra: 1 })).not.toHaveProperty('extra');
    expect(parseObject({ ...markup(), extra: 1, x: 5 })).not.toHaveProperty('extra');
    expect(parseObject({ ...markup(), x: 5 })).not.toHaveProperty('x');
    expect(parseObject({ ...comment(), extra: 1 })).not.toHaveProperty('extra');
  });

  it('rejects a pen without strokes, a non boolean highlighter and a thickness out of range', () => {
    expect(bad(pen, { strokes: [] })).toBeNull();
    expect(bad(pen, { strokes: undefined })).toBeNull();
    expect(bad(pen, { highlighter: 'yes' })).toBeNull();
    expect(bad(pen, { highlighter: undefined })).toBeNull();
    expect(bad(pen, { thickness: 0.2 })).toBeNull();
    expect(bad(pen, { thickness: 73 })).toBeNull();
    expect(bad(pen, { thickness: 0.25 })).not.toBeNull();
    expect(bad(pen, { thickness: 72 })).not.toBeNull();
    expect(bad(pen, { color: 'red' })).toBeNull();
    expect(bad(pen, { width: 5 })).toBeNull();
  });

  it('rejects a markup with an unknown kind, no or too many quads, a bad quad or colour', () => {
    expect(bad(markup, { kind: 'squiggly' })).toBeNull();
    expect(bad(markup, { kind: undefined })).toBeNull();
    expect(bad(markup, { quads: [] })).toBeNull();
    expect(bad(markup, { quads: 'x' })).toBeNull();
    const quad = [10, 10, 110, 10, 10, 30, 110, 30];
    expect(bad(markup, { quads: Array.from({ length: 1000 }, () => quad) })).not.toBeNull();
    expect(bad(markup, { quads: Array.from({ length: 1001 }, () => quad) })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7]] })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7, 8, 9]] })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7, NaN]] })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7, '8']] })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7, 100_001]] })).toBeNull();
    expect(bad(markup, { quads: [[1, 2, 3, 4, 5, 6, 7, -100_000]] })).not.toBeNull();
    expect(bad(markup, { color: '#12345' })).toBeNull();
  });

  it('rejects a comment that is too narrow, has a bad tail or fill, or breaks a text rule', () => {
    expect(bad(comment, { width: 23.9 })).toBeNull();
    expect(bad(comment, { width: 24 })).not.toBeNull();
    expect(bad(comment, { width: null })).toBeNull();
    expect(bad(comment, { width: 100_001 })).toBeNull();
    expect(bad(comment, { tailX: NaN })).toBeNull();
    expect(bad(comment, { tailY: Infinity })).toBeNull();
    expect(bad(comment, { tailX: 100_001 })).toBeNull();
    expect(bad(comment, { tailY: undefined })).toBeNull();
    expect(bad(comment, { fill: 'yellow' })).toBeNull();
    expect(bad(comment, { fill: undefined })).toBeNull();
    expect(bad(comment, { x: NaN })).toBeNull();
    expect(bad(comment, { color: 'red' })).toBeNull();
    expect(bad(comment, { text: 5 })).toBeNull();
    expect(bad(comment, { style: { ...comment().style, font: 'comic' } })).toBeNull();
    expect(bad(comment, { style: { ...comment().style, size: 5 } })).toBeNull();
  });

  it('puts a comment\'s text through NFC and reads a missing underline as false', () => {
    const { underline: _u, ...style } = comment().style;
    const o = parseObject({ ...comment(), text: 'e\u0301', style });
    expect(o).toMatchObject({ text: '\u00e9', style: { underline: false } });
  });
});

describe('comments', () => {
  it('lay out at the width less the padding on both sides, and sit inset by it', () => {
    const o = parseObject(comment());
    if (o?.type !== 'comment') throw new Error('not a comment');
    const layout = layoutOf(o)!;
    expect(layout.lines.length).toBeGreaterThan(0);
    expect(textOrigin(o)).toEqual({ x: 26, y: 36 });
    expect(commentHeight(o, layout)).toBeCloseTo(12 + layout.lines.length * layout.lineHeight, 9);
  });

  it('wrap inside the bubble', () => {
    const o = parseObject({ ...comment(), text: 'word '.repeat(30) });
    if (o?.type !== 'comment') throw new Error('not a comment');
    const layout = layoutOf(o)!;
    expect(layout.lines.length).toBeGreaterThan(3);
    for (const line of layout.lines) expect(line.inkWidth).toBeLessThanOrEqual(148 + 1e-6);
    expect(commentHeight(o, layout)).toBeCloseTo(12 + layout.lines.length * layout.lineHeight, 9);
  });

  it('draw nothing when empty, but still have a one line height', () => {
    const o = parseObject({ ...comment(), text: '' });
    if (o?.type !== 'comment') throw new Error('not a comment');
    expect(layoutOf(o)).toBeNull();
    expect(commentHeight(o, null)).toBeCloseTo(12 + 12 * 1.2, 9);
  });

  it('a text box keeps its origin', () => {
    const o = parseObject(good());
    if (o?.type !== 'text') throw new Error('not text');
    expect(textOrigin(o)).toEqual({ x: 10, y: 20.5 });
  });

  it('are in fontsFor, after fallback, once per font', () => {
    const a = parseObject(comment())!;
    const b = parseObject({ ...comment(), id: 'cm2' })!;
    expect(fontsFor([a, b, parseObject(pen())!, parseObject(markup())!]).map((f) => f.key)).toEqual(['arimo-italic']);
  });
});

describe('parseObject: redact and whiteout', () => {
  const redact = (patch: Record<string, unknown> = {}) => ({ id: 'rd1', type: 'redact', page: 3, kind: 'redact', x: 10, y: 20, width: 96, height: 16, fill: '#112233', ...patch });

  it('round-trips a redact, dropping unknown fields and keeping its own colour', () => {
    expect(parseObject({ ...redact(), extra: 1, rotation: 90 })).toEqual({ id: 'rd1', type: 'redact', page: 0, kind: 'redact', x: 10, y: 20, width: 96, height: 16, fill: '#112233' });
  });

  it('round-trips a whiteout and normalises its fill to upper case', () => {
    expect(parseObject(redact({ kind: 'whiteout', fill: '#ffffff' }))).toEqual({ id: 'rd1', type: 'redact', page: 0, kind: 'whiteout', x: 10, y: 20, width: 96, height: 16, fill: '#FFFFFF' });
  });

  it('is a box, not an item, line, mark or text', () => {
    const o = parseObject(redact())!;
    expect(isRedact(o)).toBe(true);
    expect(isItem(o) || isLine(o) || isMarkup(o) || isTextual(o) || isComment(o)).toBe(false);
  });

  it('accepts the smallest side and the limit', () => {
    expect(parseObject(redact({ width: 4, height: 4 }))).not.toBeNull();
    expect(parseObject(redact({ width: 100_000, height: 100_000, x: -100_000, y: 100_000 }))).not.toBeNull();
  });

  it('rejects a side under 4 pt, or past the limit', () => {
    expect(parseObject(redact({ width: 3.9 }))).toBeNull();
    expect(parseObject(redact({ height: 2 }))).toBeNull();
    expect(parseObject(redact({ width: 100_001 }))).toBeNull();
    expect(parseObject(redact({ x: 100_001 }))).toBeNull();
    expect(parseObject(redact({ y: -100_001 }))).toBeNull();
  });

  it('rejects non-finite numbers and missing ones', () => {
    for (const k of ['x', 'y', 'width', 'height']) {
      expect(parseObject(redact({ [k]: Number.NaN })), k).toBeNull();
      expect(parseObject(redact({ [k]: Infinity })), k).toBeNull();
      expect(parseObject(redact({ [k]: undefined })), k).toBeNull();
      expect(parseObject(redact({ [k]: '5' })), k).toBeNull();
    }
  });

  it('rejects an unknown kind and a bad colour', () => {
    expect(parseObject(redact({ kind: 'blur' }))).toBeNull();
    expect(parseObject(redact({ kind: undefined }))).toBeNull();
    expect(parseObject(redact({ fill: 'red' }))).toBeNull();
    expect(parseObject(redact({ fill: '#12345' }))).toBeNull();
    expect(parseObject(redact({ fill: undefined }))).toBeNull();
  });

  it('rejects a whiteout that is not white', () => {
    expect(parseObject(redact({ kind: 'whiteout', fill: '#000000' }))).toBeNull();
    expect(parseObject(redact({ kind: 'whiteout', fill: '#FFFFFE' }))).toBeNull();
  });
});

describe('parseFormValue', () => {
  it('derives the id and keeps name and value', () => {
    expect(parseFormValue({ name: 'a.b', value: 'x', extra: 1, id: 'other', type: 'text' })).toEqual({ id: 'field:a.b', type: 'field', name: 'a.b', value: 'x' });
    expect(parseFormValue({ name: 'a', value: '' })).toEqual({ id: 'field:a', type: 'field', name: 'a', value: '' });
  });

  it('turns CR LF and CR into LF', () => {
    expect(parseFormValue({ name: 'a', value: 'one\r\ntwo\rthree\nfour' })?.value).toBe('one\ntwo\nthree\nfour');
  });

  it('rejects what is not a name with a value', () => {
    for (const bad of [null, 'x', 3, [], {}, { name: 'a' }, { value: 'x' }, { name: '', value: 'x' }, { name: 3, value: 'x' }, { name: 'a', value: 3 }]) {
      expect(parseFormValue(bad)).toBeNull();
    }
  });

  it('limits the name to 1,000 characters and the value to 100,000', () => {
    expect(parseFormValue({ name: 'n'.repeat(1000), value: '' })).not.toBeNull();
    expect(parseFormValue({ name: 'n'.repeat(1001), value: '' })).toBeNull();
    expect(parseFormValue({ name: 'a', value: 'v'.repeat(100_000) })).not.toBeNull();
    expect(parseFormValue({ name: 'a', value: 'v'.repeat(100_001) })).toBeNull();
  });
});
