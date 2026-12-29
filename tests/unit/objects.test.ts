// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { commentHeight, editedTextObject, fontsFor, layoutOf, parseFormValue, parseObject, parseSource, sourceFromRun, textLayout, textOrigin } from '../../src/engine/objects';
import { isComment, isItem, isLine, isMarkup, isRedact, isTextual, type EmbeddedFont, type TextObject, type TextRun, type TextSource } from '../../src/engine/types';
import { advance, chooseFont, layoutText, verticalMetrics } from '../../src/text/layout';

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

const FONT_A = 'a'.repeat(32);
const FONT_B = 'b'.repeat(32);

/** A font whose map has `chars`, each a glyph id (from 10) and `advance` in 1/1000 em. */
function embeddedFont(id: string, chars: string, advance = 500): EmbeddedFont {
  const glyphs: EmbeddedFont['glyphs'] = {};
  [...chars].forEach((ch, i) => (glyphs[ch] = [10 + i, advance]));
  return { id, name: 'ABCDEF+Test', glyphs };
}

function source(over: Partial<TextSource> = {}): TextSource {
  return {
    key: '72.00:100.00:5',
    text: 'Hello',
    box: [72, 80, 120, 105],
    mask: '#FFFFFF',
    targets: [[75, 94]],
    ascent: 0.9,
    descent: 0.2,
    anchor: 'left',
    point: null,
    fonts: [embeddedFont(FONT_A, 'Helo ')],
    space: 300,
    tracking: 0,
    standIn: false,
    ...over,
  };
}

function edited(text: string, src: Partial<TextSource> = {}, over: Partial<TextObject> = {}): TextObject {
  return {
    id: 'e1',
    type: 'text',
    page: 0,
    x: 72,
    y: 100 - 0.9 * 12,
    width: null,
    text,
    style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
    color: '#000000',
    source: source({ text, ...src }),
    ...over,
  };
}

describe('parseSource with Type 3 candidates', () => {
  const P1 = '1'.repeat(32);
  const P2 = '2'.repeat(32);
  const type3 = (over: Record<string, unknown> = {}) => ({
    id: FONT_B,
    name: 'ABCDEF+Chrome',
    kind: 'type3',
    parts: [P1, P2],
    glyphs: { a: [1, 500, 0], b: [1, 520, 1] },
    ...over,
  });
  const withFont = (font: unknown) => ({ ...source(), fonts: [font] });

  it('round-trips a Type 3 candidate unchanged, beside a program font', () => {
    const s = { ...source(), fonts: [embeddedFont(FONT_A, 'Helo '), type3()] } as unknown as TextSource;
    const parsed = parseSource(s);
    expect(parsed).toEqual(s);
    expect(parsed!.fonts[0]).not.toHaveProperty('kind');
    expect(parsed!.fonts[0]).not.toHaveProperty('parts');
  });

  it('accepts the limits: 16 parts, codes 0 and 255, the last part index', () => {
    const parts = Array.from({ length: 16 }, (_, i) => i.toString(16).repeat(32));
    const font = type3({ parts, glyphs: { a: [0, 0, 0], b: [255, 10_000, 15] } });
    expect(parseSource(withFont(font))).toEqual(withFont(font));
  });

  it('drops unknown keys inside a font', () => {
    const parsed = parseSource(withFont(type3({ extra: 1 })));
    expect(parsed!.fonts[0]).not.toHaveProperty('extra');
    const program = parseSource(withFont({ ...embeddedFont(FONT_A, 'a'), extra: 1 }));
    expect(program!.fonts[0]).not.toHaveProperty('extra');
  });

  it('rejects a font that breaks the shape', () => {
    const bad = (font: unknown, why: string) => expect(parseSource(withFont(font)), why).toBeNull();
    bad(type3({ kind: 'type1' }), 'unknown kind');
    bad(type3({ kind: 'program' }), 'program is no kind');
    bad(type3({ parts: undefined }), 'type3 without parts');
    bad(type3({ parts: [] }), 'no parts');
    bad(type3({ parts: Array.from({ length: 17 }, (_, i) => i.toString(16).repeat(32)) }), '17 parts');
    bad(type3({ parts: ['A'.repeat(32), P2] }), 'upper case part id');
    bad(type3({ parts: [P1.slice(1), P2] }), 'short part id');
    bad(type3({ parts: 'x' }), 'parts not a list');
    bad(type3({ glyphs: { a: [1, 500] } }), 'two element tuple');
    bad(type3({ glyphs: { a: [256, 500, 0] } }), 'code 256');
    bad(type3({ glyphs: { a: [-1, 500, 0] } }), 'negative code');
    bad(type3({ glyphs: { a: [1.5, 500, 0] } }), 'fractional code');
    bad(type3({ glyphs: { a: [1, 500, 2] } }), 'part index past the parts');
    bad(type3({ glyphs: { a: [1, 500, -1] } }), 'negative part index');
    bad(type3({ glyphs: { a: [1, 500, 0.5] } }), 'fractional part index');
    bad(type3({ glyphs: { a: [1, 10_001, 0] } }), 'advance out of range');
    bad(type3({ glyphs: { a: [1, 500, 0, 9] } }), 'four elements');
    bad({ ...embeddedFont(FONT_A, 'a'), glyphs: { a: [1, 500, 0] } }, 'program with a three element tuple');
    bad({ ...embeddedFont(FONT_A, 'a'), parts: [P1] }, 'program with parts');
  });
});

describe('parseSource', () => {
  it('accepts a full source and returns a clean copy', () => {
    const s = source();
    const parsed = parseSource({ ...s, extra: 1 });
    expect(parsed).toEqual(s);
    expect(parsed).not.toBe(s);
    expect(parsed).not.toHaveProperty('extra');
  });

  it('accepts the limits exactly', () => {
    const glyphs: EmbeddedFont['glyphs'] = {};
    for (let i = 0; i < 4096; i++) glyphs[String.fromCodePoint(0x4e00 + i)] = [65_535, 10_000];
    const fonts = Array.from({ length: 8 }, (_, i) => ({ id: String(i).repeat(32), name: 'n'.repeat(128), glyphs }));
    const ok = source({
      key: 'k'.repeat(64),
      text: 't'.repeat(10_000),
      box: [100_000, -100_000, 100_000, -100_000 + 200_000],
      targets: Array.from({ length: 2000 }, () => [100_000, -100_000] as [number, number]),
      ascent: 2,
      descent: 0,
      fonts,
      space: 2000,
      tracking: -500,
    });
    expect(parseSource(ok)).toEqual(ok);
    expect(parseSource(source({ ascent: 0, descent: 2, space: 0, tracking: 500, point: ',', anchor: 'decimal', standIn: true, fonts: [] }))).not.toBeNull();
  });

  it('rejects anything that is not an object, and each field out of range', () => {
    const bad = (over: Record<string, unknown>) => expect(parseSource({ ...source(), ...over }), JSON.stringify(over).slice(0, 80)).toBeNull();
    for (const v of [null, undefined, 3, 'x', [], [source()]]) expect(parseSource(v)).toBeNull();
    bad({ key: '' });
    bad({ key: 'k'.repeat(65) });
    bad({ key: 5 });
    bad({ text: 't'.repeat(10_001) });
    bad({ text: 5 });
    bad({ box: [0, 0, 1] });
    bad({ box: [0, 0, Number.NaN, 1] });
    bad({ box: [10, 0, 5, 1] });
    bad({ box: [0, 10, 1, 5] });
    bad({ box: [0, 0, 100_001, 1] });
    bad({ mask: 'white' });
    bad({ mask: '#FFF' });
    bad({ targets: [] });
    bad({ targets: Array.from({ length: 2001 }, () => [1, 1]) });
    bad({ targets: [[1]] });
    bad({ targets: [[1, Infinity]] });
    bad({ targets: [[1, 100_001]] });
    bad({ ascent: -0.1 });
    bad({ ascent: 2.1 });
    bad({ descent: 2.1 });
    bad({ descent: Number.NaN });
    bad({ ascent: 0, descent: 0 });
    bad({ anchor: 'middle' });
    bad({ point: ';' });
    bad({ point: undefined });
    bad({ fonts: 'none' });
    bad({ fonts: Array.from({ length: 9 }, (_, i) => embeddedFont(String(i).repeat(32), 'a')) });
    bad({ space: -1 });
    bad({ space: 2001 });
    bad({ tracking: 501 });
    bad({ tracking: -501 });
    bad({ tracking: Number.NaN });
    bad({ standIn: 'no' });
  });

  it('rejects a bad font', () => {
    const font = embeddedFont(FONT_A, 'ab');
    const bad = (f: unknown) => expect(parseSource({ ...source(), fonts: [f] })).toBeNull();
    bad({ ...font, id: 'A'.repeat(32) });
    bad({ ...font, id: 'a'.repeat(31) });
    bad({ ...font, name: 'n'.repeat(129) });
    bad({ ...font, name: 4 });
    bad({ ...font, glyphs: null });
    bad({ ...font, glyphs: { ab: [1, 500] } });
    bad({ ...font, glyphs: { '': [1, 500] } });
    bad({ ...font, glyphs: { a: [65_536, 500] } });
    bad({ ...font, glyphs: { a: [-1, 500] } });
    bad({ ...font, glyphs: { a: [1.5, 500] } });
    bad({ ...font, glyphs: { a: [1, 10_001] } });
    bad({ ...font, glyphs: { a: [1, -1] } });
    bad({ ...font, glyphs: { a: [1, Number.NaN] } });
    bad({ ...font, glyphs: { a: [1] } });
    bad({ ...font, glyphs: { a: 'x' } });
    const many: Record<string, [number, number]> = {};
    for (let i = 0; i < 4097; i++) many[String.fromCodePoint(0x4e00 + i)] = [1, 1];
    bad({ ...font, glyphs: many });
    bad(null);
  });

  it('is never read by parseObject: a record cannot make an edit', () => {
    const o = parseObject({ ...good(), source: source() });
    expect(o).not.toBeNull();
    expect(o).not.toHaveProperty('source');
  });
});

describe('textLayout', () => {
  it('lays a text box with no source out as layoutText does, and a comment inside its padding', () => {
    const box = { id: 't', type: 'text' as const, page: 0, x: 0, y: 0, width: 90, text: 'Hello there world', style: good().style as TextObject['style'], color: '#000000' };
    expect(textLayout(box)).toEqual(layoutText(box.text, box.style, 90));
    expect(layoutOf(box)).toEqual(textLayout(box));
  });

  it('draws an edited line in a font that has every character: one line, advances summed, glyph ids', () => {
    const layout = textLayout(edited('Hello'));
    expect(layout.embedded?.fonts).toEqual([{ id: FONT_A, kind: 'program' }]);
    expect(layout.embedded?.glyphs.map((g) => g.ch).join('')).toBe('Hello');
    // H e l l o: 500/1000 em each at 12 pt.
    expect(layout.width).toBeCloseTo(5 * 6, 9);
    expect(layout.embedded?.glyphs.map((g) => g.x)).toEqual([0, 6, 12, 18, 24]);
    expect(layout.embedded?.glyphs[0].gid).toBe(10);
    expect(layout.lines).toHaveLength(1);
    expect(layout.lines[0]).toMatchObject({ text: 'Hello', start: 0, x: 0 });
    expect(layout.ascent).toBeCloseTo(0.9 * 12, 9);
    expect(layout.lineHeight).toBeCloseTo(1.1 * 12, 9);
    expect(layout.height).toBeCloseTo(1.1 * 12, 9);
    expect(layout.font).toBe('arimo');
    expect(layout.missing).toEqual([]);
    expect(layout.underline).toBeNull();
  });

  it('adds tracking after every character that is not a space, and the space glyph`s own advance', () => {
    const font = embeddedFont(FONT_A, 'Helo', 500);
    font.glyphs[' '] = [99, 300];
    const layout = textLayout(edited('Hel lo', { fonts: [font], tracking: 20 }));
    // 5 characters at 520, one space at 300, 12 pt.
    expect(layout.width).toBeCloseTo(((5 * 520 + 300) * 12) / 1000, 9);
    expect(layout.embedded?.glyphs[3]).toMatchObject({ gid: 99, ch: ' ' });
    expect(layout.lines[0].inkWidth).toBeCloseTo(((5 * 520 + 300) * 12) / 1000, 9);
  });

  it('draws a space as a gap of the run`s space when the font has no space glyph, without tracking', () => {
    const layout = textLayout(edited('He lo', { fonts: [embeddedFont(FONT_A, 'Helo')], tracking: 20 }));
    const gap = layout.embedded!.glyphs[2];
    expect(gap).toMatchObject({ gid: -1, ch: ' ' });
    expect(layout.embedded!.glyphs[3].x - gap.x).toBeCloseTo((300 * 12) / 1000, 9);
    expect(layout.width).toBeCloseTo(((4 * 520 + 300) * 12) / 1000, 9);
  });

  it('keeps trailing spaces out of the ink width, and reads new lines and tabs as spaces', () => {
    const font = embeddedFont(FONT_A, 'Helo ');
    const layout = textLayout(edited('He\nlo ', { fonts: [font] }));
    expect(layout.embedded!.glyphs.map((g) => g.ch).join('')).toBe('He lo ');
    expect(layout.lines).toHaveLength(1);
    expect(layout.lines[0].inkWidth).toBeCloseTo(layout.width - 6, 9);
    expect(textLayout(edited('H\to', { fonts: [font] })).embedded!.glyphs.map((g) => g.ch).join('')).toBe('H    o');
  });

  it('draws nothing for an empty line, but keeps the line box', () => {
    expect(layoutOf(edited(''))).toBeNull();
    const layout = textLayout(edited(''));
    expect(layout.width).toBe(0);
    // A blank line is in stand-in mode (nothing comes from a candidate): its box keeps the original's baseline.
    expect(layout.embedded).toBeUndefined();
    expect(layout.ascent).toBeCloseTo(0.9 * 12, 9);
    expect(layout.lineHeight).toBeGreaterThan(0);
  });

  it('keeps the baseline of the original in both modes', () => {
    const glyphs = textLayout(edited('Hello'));
    const standIn = textLayout(edited('Hello', { fonts: [] }));
    expect(standIn.ascent).toBeCloseTo(glyphs.ascent, 9);
    // The stand-in's line box is as tall as keeps that baseline: twice the ascent less its ascender, plus its descender.
    const vm = verticalMetrics('arimo', edited('x').style);
    expect(standIn.lineHeight).toBeCloseTo(2 * glyphs.ascent - vm.ascent * 12 + vm.descent * 12, 9);
    expect(standIn.height).toBeCloseTo(standIn.lineHeight, 9);
    // Another original, with a tall box and a short one.
    for (const [ascent, descent] of [[1.1, 0.4], [0.7, 0.1], [0.5, 0.5]]) {
      const a = textLayout(edited('Hello', { ascent, descent }));
      const b = textLayout(edited('Hello', { ascent, descent, fonts: [] }));
      expect(b.ascent).toBeCloseTo(a.ascent, 9);
    }
  });

  it('puts a floor of 0.2 em under the stand-in line box', () => {
    const layout = textLayout(edited('Hello', { ascent: 0, descent: 0.05, fonts: [] }));
    expect(layout.lineHeight).toBeCloseTo(0.2 * 12, 9);
    const vm = verticalMetrics('arimo', edited('x').style);
    expect(layout.ascent).toBeCloseTo((0.2 * 12 - (vm.ascent + vm.descent) * 12) / 2 + vm.ascent * 12, 9);
  });

  it('turns new lines into spaces in stand-in mode too, one line', () => {
    const layout = textLayout(edited('a\nb', { fonts: [] }));
    expect(layout.lines).toHaveLength(1);
    expect(layout.width).toBeCloseTo(layoutText('a b', edited('x').style, null).width, 9);
  });
});

describe('textLayout letter by letter', () => {
  const P1 = '1'.repeat(32);
  const P2 = '2'.repeat(32);
  const A = embeddedFont(FONT_A, 'ab ', 500);
  const B = embeddedFont(FONT_B, 'ac', 400);
  const line = (text: string, over: Partial<TextSource> = {}) =>
    edited(text, { fonts: [A, B], tracking: 0, ...over }, { style: { font: 'arimo', bold: false, italic: false, size: 10, align: 'left', underline: false } });

  it('takes each character from the first candidate that has it', () => {
    const layout = textLayout(line('abc'));
    expect(layout.embedded?.fonts).toEqual([
      { id: FONT_A, kind: 'program' },
      { id: FONT_B, kind: 'program' },
    ]);
    expect(layout.embedded?.glyphs.map((g) => [g.ch, g.font, g.gid])).toEqual([
      ['a', 0, A.glyphs['a'][0]],
      ['b', 0, A.glyphs['b'][0]],
      ['c', 1, B.glyphs['c'][0]],
    ]);
    // 500, 500 and 400 thousandths of a 10 pt em.
    expect(layout.embedded?.glyphs.map((g) => g.x)).toEqual([0, 5, 10]);
    expect(layout.width).toBeCloseTo(14, 9);
  });

  it('borrows a character no candidate has from the stand-in, at its metrics width plus tracking', () => {
    const o = line('aZ', { tracking: 20 });
    const layout = textLayout(o);
    const z = layout.embedded!.glyphs[1];
    expect(z).toMatchObject({ ch: 'Z', font: -1 });
    expect(layout.font).toBe(chooseFont('Z', o.style).font);
    const style = { ...o.style, underline: false };
    expect(layout.width - z.x).toBeCloseTo(((advance(layout.font, style, 'Z') + 20) * 10) / 1000, 9);
    expect(layout.lines[0].inkWidth).toBeCloseTo(layout.width, 9);
    expect(fontsFor([o]).map((f) => f.key)).toEqual(['arimo-regular']);
    expect(fontsFor([line('ab')])).toEqual([]);
  });

  it('draws the borrowed characters in one bundled font and reports ones no bundled font has', () => {
    const o = line('a\u4e2dZ');
    const layout = textLayout(o);
    expect(layout.missing).toEqual(['\u4e2d']);
    expect(layout.embedded!.glyphs.map((g) => g.font)).toEqual([0, -1, -1]);
  });

  it('takes a space from the first candidate that has one, else a gap of source.space', () => {
    const withSpace = textLayout(line('a c'));
    expect(withSpace.embedded?.glyphs[1]).toMatchObject({ ch: ' ', font: 0, gid: A.glyphs[' '][0] });
    const none = textLayout(line('a c', { fonts: [embeddedFont(FONT_A, 'ab'), B] }));
    expect(none.embedded?.glyphs[1]).toMatchObject({ ch: ' ', font: -2, gid: -1 });
    // The gap is source.space (300) wide, with no tracking.
    expect(none.embedded!.glyphs[2].x - none.embedded!.glyphs[1].x).toBeCloseTo(3, 9);
  });

  it('keeps the original ascent and line height when mixing', () => {
    const layout = textLayout(line('abZ'));
    expect(layout.ascent).toBeCloseTo(0.9 * 10, 9);
    expect(layout.lineHeight).toBeCloseTo((0.9 + 0.2) * 10, 9);
    expect(layout.height).toBeCloseTo(layout.lineHeight, 9);
  });

  it('is the stand-in layout exactly when no character comes from a candidate, or there are none', () => {
    // A space that a candidate has does not make a glyphs line on its own.
    for (const o of [line('ZZ'), line('ZZ', { fonts: [] }), line('  '), line(''), line('Z Z')]) {
      expect(textLayout(o).embedded).toBeUndefined();
    }
    for (const o of [line('ZZ'), line('ZZ', { fonts: [] })]) {
      const stand = textLayout(o);
      const base = layoutText('ZZ', { ...o.style, underline: false }, null);
      expect(stand.lines).toHaveLength(1);
      expect(stand.width).toBeCloseTo(base.width, 9);
      expect(stand.font).toBe(base.font);
    }
  });

  it('a Type 3 candidate draws from its parts', () => {
    const face: EmbeddedFont = { id: 'f'.repeat(32), name: 'Face', kind: 'type3', parts: [P1, P2], glyphs: { H: [1, 537.11, 0], e: [1, 537.11, 1] } };
    const layout = textLayout(line('He', { fonts: [face] }));
    expect(layout.embedded?.fonts).toEqual([
      { id: P1, kind: 'type3' },
      { id: P2, kind: 'type3' },
    ]);
    expect(layout.embedded?.glyphs.map((g) => [g.font, g.gid])).toEqual([[0, 1], [1, 1]]);
    expect(layout.width).toBeCloseTo((2 * 537.11 * 10) / 1000, 9);
  });

  it('mixes all three kinds on one line with advances summed in order', () => {
    const face: EmbeddedFont = { id: 'f'.repeat(32), name: 'Face', kind: 'type3', parts: [P1], glyphs: { H: [7, 600, 0] } };
    const o = line('HaZ', { fonts: [A, face], tracking: 10 });
    const layout = textLayout(o);
    expect(layout.embedded?.glyphs.map((g) => g.font)).toEqual([0, 1, -1]);
    expect(layout.embedded?.fonts).toEqual([{ id: P1, kind: 'type3' }, { id: FONT_A, kind: 'program' }]);
    expect(layout.embedded?.glyphs.map((g) => g.x)).toEqual([0, (610 * 10) / 1000, (610 * 10) / 1000 + (510 * 10) / 1000]);
  });
});

describe('fontsFor with edited lines', () => {
  it('asks for the stand-in font only when a glyph is borrowed or the line is in stand-in mode', () => {
    expect(fontsFor([edited('Hello')])).toEqual([]);
    expect(fontsFor([edited('Hello Q')]).map((f) => f.key)).toEqual(['arimo-regular']);
    expect(fontsFor([edited('QQ')]).map((f) => f.key)).toEqual(['arimo-regular']);
    expect(fontsFor([edited('Hello', { fonts: [] })]).map((f) => f.key)).toEqual(['arimo-regular']);
  });
});

describe('editedTextObject', () => {
  const run: TextRun = {
    key: '72.00:100.00:5',
    text: 'Hello',
    x: 72,
    baseline: 100,
    width: 30,
    size: 12,
    color: '#102030',
    box: [72, 90, 102, 103],
    ascent: 0.9,
    descent: 0.2,
    targets: [[75, 97], [81, 97]],
    anchor: 'right',
    point: null,
    space: 280,
    tracking: 3,
    mask: '#D8D8D8',
    fonts: [FONT_A, FONT_B, 'c'.repeat(32)],
    standIn: { font: 'tinos', bold: true, italic: false, embedded: false },
  };
  const fonts = { [FONT_A]: embeddedFont(FONT_A, 'Helo'), [FONT_B]: embeddedFont(FONT_B, 'Z') };

  it('keeps the run in the source, with the candidate fonts the page named', () => {
    const src = sourceFromRun(run, fonts);
    expect(src).toEqual({
      key: run.key, text: 'Hello', box: [72, 90, 102, 103], mask: '#D8D8D8', targets: [[75, 97], [81, 97]], ascent: 0.9, descent: 0.2,
      anchor: 'right', point: null, fonts: [fonts[FONT_A], fonts[FONT_B]], space: 280, tracking: 3, standIn: true,
    });
    expect(parseSource(src)).toEqual(src);
  });

  it('is a text box at the run`s place, in its size, colour and stand-in style, left aligned', () => {
    const o = editedTextObject(3, run, fonts);
    expect(o).toMatchObject({
      type: 'text',
      page: 3,
      x: 72,
      width: null,
      text: 'Hello',
      color: '#102030',
      style: { font: 'tinos', bold: true, italic: false, size: 12, align: 'left', underline: false },
    });
    expect(o.y).toBeCloseTo(100 - 0.9 * 12, 9);
    expect(o.id).toMatch(/^[a-km-np-z2-9]{10}$/);
    expect(o.source).toEqual(sourceFromRun(run, fonts));
    // The layout puts the baseline back where the run's was.
    expect(o.y + textLayout(o).ascent).toBeCloseTo(100, 9);
  });
});
