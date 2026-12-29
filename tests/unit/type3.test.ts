// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { CHARPROC_MAX, fontMatrixOk, readCharProc, TYPE3_MAX } from '../../src/engine/type3';

const M = [0.001, 0, 0, 0.001, 0, 0];
const CHROME = [1 / 2048, 0, 0, -1 / 2048, 0, 0];
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const D1 = '0 0 0 0 0 0 d1';

describe('readCharProc', () => {
  it('exports the caps', () => {
    expect(CHARPROC_MAX).toBe(65_536);
    expect(TYPE3_MAX).toBe(4 * 1024 * 1024);
  });

  it('converts m l h f under the font matrix, 4 decimals', () => {
    expect(readCharProc(enc('500 0 0 0 500 700 d1 0 0 m 100 0 l 100 200 l h f'), M)).toEqual({
      path: 'M0 0L0.1 0L0.1 0.2Z',
      evenOdd: false,
    });
  });

  it('turns re into four lines and a close', () => {
    expect(readCharProc(enc(`${D1} 10 20 30 40 re f`), M)?.path).toBe('M0.01 0.02L0.04 0.02L0.04 0.06L0.01 0.06Z');
  });

  it('expands v and y to C', () => {
    expect(readCharProc(enc(`${D1} 0 0 m 10 10 20 20 v 30 30 40 40 y h f`), M)?.path).toBe(
      'M0 0C0 0 0.01 0.01 0.02 0.02C0.03 0.03 0.04 0.04 0.04 0.04Z',
    );
  });

  it('writes c as C', () => {
    expect(readCharProc(enc(`${D1} 0 0 m 10 20 30 40 50 60 c f`), M)?.path).toBe('M0 0C0.01 0.02 0.03 0.04 0.05 0.06');
  });

  it('applies a flipped Chrome matrix (glyph space y down becomes y up)', () => {
    expect(readCharProc(enc(`${D1} 0 0 m 2048 0 l 2048 2048 l h f`), CHROME)?.path).toBe('M0 0L1 0L1 -1Z');
  });

  it('applies the translation of the matrix', () => {
    expect(readCharProc(enc(`${D1} 0 0 m 10 0 l f`), [0.001, 0, 0, 0.001, 0.5, 0.25])?.path).toBe('M0.5 0.25L0.51 0.25');
  });

  it('marks f* even-odd, discards a path ended by n, ignores q and Q', () => {
    expect(readCharProc(enc(`${D1} 0 0 m 1 0 l h n q 0 0 10 10 re f* Q`), M)).toEqual({
      path: 'M0 0L0.01 0L0.01 0.01L0 0.01Z',
      evenOdd: true,
    });
  });

  it('accepts F and an empty glyph (a space)', () => {
    expect(readCharProc(enc('500 0 0 0 0 0 d1'), M)).toEqual({ path: '', evenOdd: false });
    expect(readCharProc(enc(`${D1} 0 0 5 5 re F`), M)?.evenOdd).toBe(false);
  });

  it('allows comments and any white space', () => {
    expect(readCharProc(enc(`% hi\r\n${D1}\n\t0 0 5 5 re % box\n f`), M)?.path).toBe('M0 0L0.005 0L0.005 0.005L0 0.005Z');
  });

  it('refuses anything else', () => {
    const bad = [
      '0 0 m h f',
      '500 0 d0 0 0 10 10 re f',
      '0 0 0 0 0 d1 0 0 10 10 re f',
      `${D1} ${D1}`,
      `${D1} 1 0 0 1 0 0 cm`,
      `${D1} 2 w`,
      `${D1} 1 0 0 rg`,
      `${D1} 0 g`,
      `${D1} /G gs`,
      `${D1} /X Do`,
      `${D1} BI /W 1 ID x EI`,
      `${D1} /S sh`,
      `${D1} BT`,
      `${D1} (a) Tj`,
      `${D1} 0 0 m 1 1 l S`,
      `${D1} 0 0 m 1 1 l s`,
      `${D1} 0 0 m 1 1 l B`,
      `${D1} 0 0 m 1 1 l b`,
      `${D1} 0 0 m 1 1 l W n`,
      `${D1} 1 m`,
      `${D1} 0 0 m 1 1 1 l`,
      `${D1} (a)`,
      `${D1} /X`,
      `${D1} [1] 0 d`,
      `${D1} <<>>`,
      `${D1} <00>`,
      `${D1} 1 0 0 0 0 0 0 0 0 re`,
      `${D1} 5`,
      `${D1} 1 1 l f`,
      `${D1} 0 0 m 1 1 l frob`,
      '',
    ];
    for (const s of bad) expect(readCharProc(enc(s), M), s).toBeNull();
  });

  it('refuses more than CHARPROC_MAX bytes', () => {
    const base = `${D1} 0 0 5 5 re f `;
    const big = base + ' '.repeat(CHARPROC_MAX - base.length);
    expect(big.length).toBe(CHARPROC_MAX);
    expect(readCharProc(enc(big), M)).not.toBeNull();
    expect(readCharProc(enc(big + ' '), M)).toBeNull();
  });
});

describe('fontMatrixOk', () => {
  it('wants six finite numbers, no skew, no zero scale', () => {
    expect(fontMatrixOk(M)).toBe(true);
    expect(fontMatrixOk(CHROME)).toBe(true);
    expect(fontMatrixOk([0.001, 0, 0, 0.001, 0])).toBe(false);
    expect(fontMatrixOk([0.001, 0.0001, 0, 0.001, 0, 0])).toBe(false);
    expect(fontMatrixOk([0.001, 0, 0.0001, 0.001, 0, 0])).toBe(false);
    expect(fontMatrixOk([0, 0, 0, 0.001, 0, 0])).toBe(false);
    expect(fontMatrixOk([0.001, 0, 0, 0, 0, 0])).toBe(false);
    expect(fontMatrixOk(['0.001', 0, 0, 0.001, 0, 0])).toBe(false);
    expect(fontMatrixOk([NaN, 0, 0, 0.001, 0, 0])).toBe(false);
    expect(fontMatrixOk([Infinity, 0, 0, 0.001, 0, 0])).toBe(false);
  });
});
