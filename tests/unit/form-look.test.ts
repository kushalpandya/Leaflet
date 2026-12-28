// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { combStyle, fieldFontSize, fontFamily, listRows } from '../../src/forms/look';

describe('fieldFontSize', () => {
  it("uses the field's own size when it has one", () => {
    expect(fieldFontSize({ size: 9, multiline: false }, 40)).toBe(9);
    expect(fieldFontSize({ size: 14, multiline: true }, 40)).toBe(14);
  });

  it('fits a single line to the box, between 4 and 12 points', () => {
    expect(fieldFontSize({ size: 0, multiline: false }, 14)).toBeCloseTo(10 / 1.15, 10);
    expect(fieldFontSize({ size: 0, multiline: false }, 100)).toBe(12);
    expect(fieldFontSize({ size: 0, multiline: false }, 6)).toBe(4);
    expect(fieldFontSize({ size: 0, multiline: false }, 0)).toBe(4);
  });

  it('uses 10 points for an auto multi-line field whatever its height', () => {
    expect(fieldFontSize({ size: 0, multiline: true }, 80)).toBe(10);
    expect(fieldFontSize({ size: 0, multiline: true }, 8)).toBe(10);
  });
});

describe('fontFamily', () => {
  it('gives local stacks only', () => {
    expect(fontFamily('sans')).toBe('Helvetica, Arial, sans-serif');
    expect(fontFamily('serif')).toBe("'Times New Roman', Times, serif");
    expect(fontFamily('mono')).toBe("'Courier New', Courier, monospace");
  });
});

describe('combStyle', () => {
  it('divides the width among the cells', () => {
    expect(combStyle(100, 5)).toBe(20);
    expect(combStyle(100, 0)).toBe(100);
  });
});

describe('listRows', () => {
  it('counts the rows that fit, at least two', () => {
    expect(listRows(70, 12)).toBe(4);
    expect(listRows(10, 12)).toBe(2);
    expect(listRows(36, 10)).toBe(3);
  });
});
