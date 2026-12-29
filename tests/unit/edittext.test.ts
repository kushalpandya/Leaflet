// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { anchoredX, caretIndex, isUnchanged, originFor, originOf, overlapsOthers, removeOnLeave, runAt, substituteReason } from '../../src/edit/edittext';
import { textLayout } from '../../src/engine/objects';
import type { EmbeddedFont, TextObject, TextRun, TextSource } from '../../src/engine/types';
import { layoutText } from '../../src/text/layout';
import copy from '../../src/app/copy';

const FONT = 'a'.repeat(32);

/** A font whose every character is `advance` thousandths of an em wide, glyph ids from 10. */
function embeddedFont(chars: string, advance = 500): EmbeddedFont {
  const glyphs: EmbeddedFont['glyphs'] = {};
  [...chars].forEach((ch, i) => (glyphs[ch] = [10 + i, advance]));
  return { id: FONT, name: 'ABCDEF+Test', glyphs };
}

const DIGITS = '0123456789.,- ';

function source(over: Partial<TextSource> = {}): TextSource {
  return {
    key: '100.00:200.00:6',
    text: '1250.0',
    box: [100, 190, 130, 205],
    mask: '#FFFFFF',
    targets: [[103, 197]],
    ascent: 0.8,
    descent: 0.2,
    anchor: 'left',
    point: null,
    fonts: [embeddedFont(DIGITS)],
    space: 300,
    tracking: 0,
    standIn: false,
    ...over,
  };
}

/** An edited line at x = 100 and a baseline of 200 (size 10: 0.5 em per character is 5 pt). */
function edited(text: string, src: Partial<TextSource> = {}, over: Partial<TextObject> = {}): TextObject {
  return {
    id: 'e1',
    type: 'text',
    page: 0,
    x: 100,
    y: 200 - 0.8 * 10,
    width: null,
    text,
    style: { font: 'arimo', bold: false, italic: false, size: 10, align: 'left', underline: false },
    color: '#000000',
    source: source({ text: '1250.0', ...src }),
    ...over,
  };
}

const widthOf = (o: TextObject) => textLayout(o).width;

function run(key: string, box: [number, number, number, number]): TextRun {
  return {
    key, text: 'x', x: box[0], baseline: box[3], width: box[2] - box[0], size: 10, color: '#000000', box, ascent: 0.8, descent: 0.2,
    targets: [[box[0] + 1, box[3]]], anchor: 'left', point: null, space: 250, tracking: 0, mask: '#FFFFFF', fonts: [],
    standIn: { font: 'arimo', bold: false, italic: false, embedded: true },
  };
}

describe('runAt', () => {
  const small = run('s', [100, 100, 120, 110]);
  const big = run('b', [90, 95, 200, 115]);

  it('finds the run whose box contains the point', () => {
    expect(runAt([small, big], 110, 105)).toBe(small);
    expect(runAt([small, big], 150, 105)).toBe(big);
  });

  it('pads the box by 1 pt and not more', () => {
    expect(runAt([small], 99, 99)).toBe(small);
    expect(runAt([small], 121, 111)).toBe(small);
    expect(runAt([small], 98.9, 105)).toBeNull();
    expect(runAt([small], 110, 111.1)).toBeNull();
  });

  it('takes the smallest box where several contain the point, whatever the order', () => {
    expect(runAt([big, small], 110, 105)).toBe(small);
  });

  it('is null with no run there, or no runs', () => {
    expect(runAt([small, big], 500, 500)).toBeNull();
    expect(runAt([], 1, 1)).toBeNull();
  });

  it('takes the first of two equal boxes', () => {
    const a = run('a', [0, 0, 10, 10]);
    const b = run('b', [0, 0, 10, 10]);
    expect(runAt([a, b], 5, 5)).toBe(a);
  });
});

describe('anchoredX', () => {
  it('left keeps x', () => {
    const before = edited('1250.0', { anchor: 'left' });
    const after = { ...before, text: '12' };
    expect(anchoredX(before, after)).toBe(100);
  });

  it('right keeps the right edge', () => {
    const before = edited('1250.0', { anchor: 'right' });
    const after = { ...before, text: '12.00' };
    const right = before.x + widthOf(before);
    expect(anchoredX(before, after) + widthOf(after)).toBeCloseTo(right, 9);
    // Narrower text moves right, wider moves left.
    expect(anchoredX(before, { ...before, text: '1' })).toBeGreaterThan(before.x);
    expect(anchoredX(before, { ...before, text: '1250.000000' })).toBeLessThan(before.x);
  });

  it('centre keeps the middle', () => {
    const before = edited('1250.0', { anchor: 'center' });
    const after = { ...before, text: '12' };
    const middle = before.x + widthOf(before) / 2;
    expect(anchoredX(before, after) + widthOf(after) / 2).toBeCloseTo(middle, 9);
  });

  it('decimal keeps the separator where it was, in glyphs mode', () => {
    const before = edited('1250.0', { anchor: 'decimal', point: '.' });
    const after = { ...before, text: '12.75' };
    // The point sits 4 characters (20 pt) into `1250.0` and 2 characters (10 pt) into `12.75`.
    expect(anchoredX(before, after)).toBeCloseTo(100 + 20 - 10, 9);
    // A longer integer part moves the line left.
    expect(anchoredX(before, { ...before, text: '123456.0' })).toBeCloseTo(100 + 20 - 30, 9);
  });

  it('decimal keeps the separator where it was when a letter before it is borrowed', () => {
    const before = edited('1,2Z5.00', { anchor: 'decimal', point: '.' });
    const after = { ...before, text: '1,2Z55.00' };
    const a = textLayout(before).embedded!.glyphs.find((g) => g.ch === '.')!;
    const b = textLayout(after).embedded!.glyphs.find((g) => g.ch === '.')!;
    expect(anchoredX(before, after) + b.x).toBeCloseTo(before.x + a.x, 9);
  });

  it('decimal uses the last separator', () => {
    const before = edited('1.250.0', { anchor: 'decimal', point: '.' });
    const after = { ...before, text: '9.5' };
    expect(anchoredX(before, after)).toBeCloseTo(100 + 25 - 5, 9);
  });

  it('decimal measures the stand-in font when no candidate has any of the text', () => {
    // The file has no usable font: the whole line is drawn in the stand-in.
    const before = edited('Z1250.0', { anchor: 'decimal', point: '.', fonts: [] });
    const after = { ...before, text: 'Z12.5' };
    const style = { ...before.style, underline: false };
    const pointBefore = layoutText('Z1250', style, null).width;
    const pointAfter = layoutText('Z12', style, null).width;
    expect(textLayout(before).embedded).toBeUndefined();
    expect(anchoredX(before, after)).toBeCloseTo(100 + pointBefore - pointAfter, 9);
  });

  it('decimal keeps the right edge when the new text has no separator', () => {
    const before = edited('1250.0', { anchor: 'decimal', point: '.' });
    const after = { ...before, text: '125000' };
    expect(anchoredX(before, after) + widthOf(after)).toBeCloseTo(before.x + widthOf(before), 9);
  });

  it('decimal keeps the right edge when the old text had no separator and the new one has', () => {
    const before = edited('1250', { anchor: 'decimal', point: '.' });
    const after = { ...before, text: '12.5' };
    expect(anchoredX(before, after) + widthOf(after)).toBeCloseTo(before.x + widthOf(before), 9);
  });

  it('decimal with a comma separator', () => {
    const before = edited('1250,0', { anchor: 'decimal', point: ',' });
    const after = { ...before, text: '12,75' };
    expect(anchoredX(before, after)).toBeCloseTo(100 + 20 - 10, 9);
  });

  it('a decimal source with no point set behaves as right', () => {
    const before = edited('1250.0', { anchor: 'decimal', point: null });
    const after = { ...before, text: '1' };
    expect(anchoredX(before, after) + widthOf(after)).toBeCloseTo(before.x + widthOf(before), 9);
  });

  it('is x for a box with no source', () => {
    const plain: TextObject = { ...edited('abc'), source: undefined };
    expect(anchoredX(plain, { ...plain, text: 'abcdef' })).toBe(100);
  });

  it('follows a size change too (the width changes with it)', () => {
    const before = edited('1250.0', { anchor: 'right' });
    const after = { ...before, style: { ...before.style, size: 20 } };
    expect(anchoredX(before, after) + widthOf(after)).toBeCloseTo(before.x + widthOf(before), 9);
  });
});

describe('isUnchanged', () => {
  const base = edited('1250.0');
  const run0 = { x: base.x, y: base.y, size: 10, color: '#000000' };

  it('is true for the original text, size, colour and position', () => {
    expect(isUnchanged(base, run0)).toBe(true);
  });

  it('is false for changed text, size, colour or position', () => {
    expect(isUnchanged({ ...base, text: '1250.1' }, run0)).toBe(false);
    expect(isUnchanged({ ...base, style: { ...base.style, size: 11 } }, run0)).toBe(false);
    expect(isUnchanged({ ...base, color: '#FF0000' }, run0)).toBe(false);
    expect(isUnchanged({ ...base, x: base.x + 1 }, run0)).toBe(false);
    expect(isUnchanged({ ...base, y: base.y - 1 }, run0)).toBe(false);
  });

  it('ignores moves too small to see', () => {
    expect(isUnchanged({ ...base, x: base.x + 0.004, y: base.y - 0.004 }, run0)).toBe(true);
  });

  it('is false for an empty line (kept: it deletes the original)', () => {
    expect(isUnchanged({ ...base, text: '' }, run0)).toBe(false);
  });

  it('is false when the original isn\'t known (a line read back from storage), and for a box with no source', () => {
    expect(isUnchanged(base, null)).toBe(false);
    expect(isUnchanged({ ...base, source: undefined }, run0)).toBe(false);
  });

  it('originOf reads x, the top and size and colour from a run', () => {
    const r = { ...run('k', [100, 190, 130, 205]), x: 101, baseline: 200, size: 12, color: '#112233', ascent: 0.75 };
    expect(originOf(r)).toEqual({ x: 101, y: 200 - 0.75 * 12, size: 12, color: '#112233' });
  });
});

describe('overlapsOthers', () => {
  // The line's own box is 100..130 by 190..205 (width 30, height 15).
  const line = edited('1250.0', {}, { x: 100, y: 190 });
  const layout = (o: TextObject) => textLayout(o);
  const right = run('right', [140, 190, 170, 205]);

  it('is false while the line stays inside its own box', () => {
    expect(overlapsOthers(line, layout(line), [right], new Set())).toBe(false);
    const narrower = { ...line, text: '12' };
    expect(overlapsOthers(narrower, layout(narrower), [run('inside', [105, 190, 125, 205])], new Set())).toBe(false);
  });

  it('is false when it grows but stays clear of the others', () => {
    const wider = { ...line, text: '1250.00' }; // 35 pt: to 135
    expect(overlapsOthers(wider, layout(wider), [right], new Set())).toBe(false);
  });

  it('is true when it grows into another run by more than 0.5 pt each way', () => {
    const wider = { ...line, text: '1250.0000000' }; // 60 pt: to 160
    expect(overlapsOthers(wider, layout(wider), [right], new Set())).toBe(true);
  });

  it('needs more than 0.5 pt of overlap', () => {
    const grown = { ...line, text: '1250.00' }; // right edge 135
    expect(overlapsOthers(grown, layout(grown), [run('r', [134.6, 190, 170, 205])], new Set())).toBe(false);
    expect(overlapsOthers(grown, layout(grown), [run('r', [134.4, 190, 170, 205])], new Set())).toBe(true);
    // Vertically: a run above, touching the line's box by 0.4 pt.
    const wide = { ...line, text: '1250.0000000' };
    expect(overlapsOthers(wide, layout(wide), [run('above', [100, 170, 170, 190.4])], new Set())).toBe(false);
    expect(overlapsOthers(wide, layout(wide), [run('above', [100, 170, 170, 190.6])], new Set())).toBe(true);
  });

  it('ignores runs that are the source of an edited line (the original is masked)', () => {
    const wider = { ...line, text: '1250.0000000' };
    expect(overlapsOthers(wider, layout(wider), [right], new Set(['right']))).toBe(false);
  });

  it('ignores a neighbour the original box already overlapped, where the line did not grow into it', () => {
    // A tightly set line below: its box overlaps this line's own box from the start.
    const below = run('below', [100, 200, 130, 215]);
    expect(overlapsOthers(line, layout(line), [below], new Set())).toBe(false);
    const wider = { ...line, text: '1250.00' }; // grows right to 135, past where `below` ends (130)
    expect(overlapsOthers(wider, layout(wider), [below], new Set())).toBe(false);
  });

  it('is true when moved onto another run', () => {
    const moved = { ...line, x: 135 };
    expect(overlapsOthers(moved, layout(moved), [right], new Set())).toBe(true);
  });

  it('is false for an empty line and a box with no source', () => {
    const empty = { ...line, text: '' };
    expect(overlapsOthers(empty, layout(empty), [right], new Set())).toBe(false);
    const plain: TextObject = { ...line, source: undefined, x: 140 };
    expect(overlapsOthers(plain, layout(plain), [right], new Set())).toBe(false);
  });
});

describe('caretIndex', () => {
  const o = edited('1250.0'); // 6 characters, 5 pt each
  const layout = textLayout(o);

  it('picks the nearest boundary between characters', () => {
    expect(caretIndex(layout, 0)).toBe(0);
    expect(caretIndex(layout, 2.4)).toBe(0);
    expect(caretIndex(layout, 2.6)).toBe(1);
    expect(caretIndex(layout, 12)).toBe(2);
    expect(caretIndex(layout, 28)).toBe(6);
  });

  it('clamps to the ends', () => {
    expect(caretIndex(layout, -20)).toBe(0);
    expect(caretIndex(layout, 500)).toBe(6);
  });

  it('is 0 for an empty line', () => {
    const empty = textLayout({ ...o, text: '' });
    expect(caretIndex(empty, 10)).toBe(0);
  });

  it('measures a stand-in line through the given prefix width', () => {
    const z = { ...o, text: 'ZZZZZ' }; // no candidate has `Z`: a stand-in layout
    const standIn = textLayout(z);
    expect(standIn.embedded).toBeUndefined();
    const style = { ...z.style, underline: false };
    const prefix = (n: number) => layoutText(z.text.slice(0, n), style, null).width;
    expect(caretIndex(standIn, 0, prefix)).toBe(0);
    expect(caretIndex(standIn, standIn.width + 10, prefix)).toBe(5);
    const second = prefix(2);
    expect(caretIndex(standIn, second + 0.1, prefix)).toBe(2);
  });

  it('without a way to measure, a stand-in line puts the caret at the end', () => {
    const standIn = textLayout({ ...o, text: 'ZZZZZ' });
    expect(caretIndex(standIn, 3)).toBe(5);
  });

  it('works over mixed glyphs, a borrowed one included', () => {
    const mixed = textLayout({ ...o, text: '12Z50' }); // 5 pt each, Z a little wider
    expect(mixed.embedded).toBeDefined();
    const z = mixed.embedded!.glyphs[2];
    expect(caretIndex(mixed, 0)).toBe(0);
    expect(caretIndex(mixed, 5)).toBe(1);
    expect(caretIndex(mixed, z.x + 0.1)).toBe(2);
    expect(caretIndex(mixed, mixed.width + 10)).toBe(5);
  });
});

describe('removeOnLeave and originFor', () => {
  const base = edited('1250.0');
  const origin = { x: base.x, y: base.y, size: 10, color: '#000000' };

  it('drops an emptied plain box or comment, keeps a typed one', () => {
    const plain: TextObject = { ...base, source: undefined };
    expect(removeOnLeave({ ...plain, text: '  ' }, null)).toBe(true);
    expect(removeOnLeave({ ...plain, text: 'a' }, null)).toBe(false);
  });

  it('keeps an emptied edited line (it deletes the original) and drops an unchanged one', () => {
    expect(removeOnLeave({ ...base, text: '' }, origin)).toBe(false);
    expect(removeOnLeave({ ...base, text: '   ' }, origin)).toBe(false);
    expect(removeOnLeave(base, origin)).toBe(true);
    expect(removeOnLeave({ ...base, text: '1250.1' }, origin)).toBe(false);
    expect(removeOnLeave(base, null)).toBe(false);
  });

  it('compares with the source text as the model stores it (NFC)', () => {
    const decomposed = edited('x', { text: 'caf\u0065\u0301' }, { text: 'caf\u00e9' });
    expect(isUnchanged(decomposed, origin)).toBe(true);
  });

  it('finds the origin from what this tab remembers, else from the run with the source key', () => {
    const r = { ...run(base.source!.key, [100, 190, 130, 205]), x: 100, baseline: 200, size: 10, ascent: 0.8, color: '#000000' };
    expect(originFor(base, new Map([[base.id, origin]]), null)).toBe(origin);
    expect(originFor(base, new Map(), [r])).toEqual(originOf(r));
    expect(originFor(base, new Map(), [run('other', [0, 0, 1, 1])])).toBeNull();
    expect(originFor(base, new Map(), null)).toBeNull();
  });
});

describe('substituteReason', () => {
  const reason = (o: TextObject) => substituteReason(o, textLayout(o));

  it("is 'some' with the distinct borrowed letters in order of first use", () => {
    expect(reason(edited('1275.0Q'))).toEqual({ kind: 'some', letters: ['Q'] });
    expect(reason(edited('1ZQ2Z'))).toEqual({ kind: 'some', letters: ['Z', 'Q'] });
  });

  it("is 'all' when no letter comes from the page fonts though the file had one", () => {
    expect(reason(edited('1275.0', { fonts: [] }))).toEqual({ kind: 'all' });
    expect(reason(edited('ZZ'))).toEqual({ kind: 'all' });
  });

  it('is null when the page fonts draw every letter, for a font the file never had, and for a blank line', () => {
    expect(reason(edited('1275.0'))).toBeNull();
    expect(reason(edited('1275.0', { fonts: [], standIn: true }))).toBeNull();
    expect(reason(edited('ZZ', { standIn: true }))).toBeNull();
    expect(reason(edited('  ', { fonts: [] }))).toBeNull();
    expect(reason(edited('', { fonts: [] }))).toBeNull();
  });
});

describe('copy.substituteSome', () => {
  it('names up to five letters, quoted, and counts the rest', () => {
    const q = (l: string) => `\u201c${l}\u201d`;
    expect(copy.substituteSome('Inter', ['Z'])).toBe(`This PDF doesn't have ${q('Z')}, so that letter uses Inter.`);
    expect(copy.substituteSome('Inter', ['Y', 'Z'])).toBe(`This PDF doesn't have ${q('Y')} and ${q('Z')}, so those letters use Inter.`);
    expect(copy.substituteSome('Inter', ['A', 'B', 'C', 'D', 'E'])).toBe(
      `This PDF doesn't have ${q('A')}, ${q('B')}, ${q('C')}, ${q('D')} and ${q('E')}, so those letters use Inter.`,
    );
    expect(copy.substituteSome('Inter', ['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe(
      `This PDF doesn't have ${q('A')}, ${q('B')}, ${q('C')}, ${q('D')}, ${q('E')} and 2 more, so those letters use Inter.`,
    );
  });
});
