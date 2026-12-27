// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/engine/sha256';

const reference = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ascii = (s: string) => new TextEncoder().encode(s);

describe('sha256Hex', () => {
  it('hashes the empty array', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(reference(new Uint8Array(0)));
  });

  it('hashes abc', () => {
    expect(sha256Hex(ascii('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it.each([55, 56, 64, 1_000_000])('matches node:crypto for %i bytes of a', (n) => {
    const bytes = new Uint8Array(n).fill(0x61);
    expect(sha256Hex(bytes)).toBe(reference(bytes));
  });

  it('matches node:crypto for every length around the padding boundaries', () => {
    for (let n = 0; n <= 130; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 255);
      expect(sha256Hex(bytes)).toBe(reference(bytes));
    }
  });

  it('hashes only the view, not the whole buffer behind it', () => {
    const buffer = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const view = buffer.subarray(2, 5);
    expect(sha256Hex(view)).toBe(reference(new Uint8Array([3, 4, 5])));
  });
});
