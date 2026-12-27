// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseObject } from '../../src/engine/objects';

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

describe('parseObject', () => {
  it('accepts a full text object and sets its page to 0', () => {
    expect(parseObject(good())).toEqual({ ...good(), page: 0 });
  });

  it('accepts a growing box (width null) and the size limits', () => {
    expect(parseObject(variant({ width: null }))?.width).toBeNull();
    expect(parseObject(variant({}, { size: 6 }))?.style.size).toBe(6);
    expect(parseObject(variant({ width: 144 }, { size: 144 }))?.style.size).toBe(144);
  });

  it('accepts a fixed width exactly as wide as the size', () => {
    expect(parseObject(variant({ width: 14 }))?.width).toBe(14);
  });

  it('accepts every alignment', () => {
    for (const align of ['left', 'center', 'right']) expect(parseObject(variant({}, { align }))).not.toBeNull();
  });

  it('puts text through NFC and tabs as four spaces', () => {
    const o = parseObject(variant({ text: 'e\u0301\tx' }));
    expect(o?.text).toBe('\u00e9    x');
  });

  it('reads a missing underline as false', () => {
    expect(parseObject(variant({}, { underline: undefined }))?.style.underline).toBe(false);
  });

  it('keeps only known fields', () => {
    const o = parseObject({ ...good(), extra: 1, style: { ...good().style, other: 2 } });
    expect(o).toEqual({ ...good(), page: 0 });
  });

  it('accepts a 64 character id and a 100,000 character text', () => {
    expect(parseObject(variant({ id: 'a'.repeat(64) }))).not.toBeNull();
    expect(parseObject(variant({ text: 'a'.repeat(100_000) }))).not.toBeNull();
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
    expect(parseObject(variant(patch))).toBeNull();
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
    expect(parseObject(variant({}, stylePatch))).toBeNull();
  });

  it('rejects a missing or non-object style', () => {
    expect(parseObject({ ...good(), style: undefined })).toBeNull();
    expect(parseObject({ ...good(), style: null })).toBeNull();
    expect(parseObject({ ...good(), style: 'x' })).toBeNull();
  });
});
