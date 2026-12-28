// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { deflateRawSync, deflateSync, constants } from 'node:zlib';
import { expect, test } from 'vitest';
import { inflatedSize } from '../../src/engine/inflate';

const LEVELS = [0, 1, 6, 9];
const text = (n: number) => Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(Math.ceil(n / 45)).slice(0, n));

test('the size is the input\'s, at every level, for empty, repetitive, random and mixed data', () => {
  const inputs = [Buffer.alloc(0), Buffer.from('a'), text(5000), Buffer.alloc(100_000, 7), randomBytes(70_000), Buffer.concat([text(40_000), randomBytes(40_000), Buffer.alloc(40_000)])];
  for (const input of inputs) {
    for (const level of LEVELS) {
      const z = deflateSync(input, { level });
      expect(inflatedSize(new Uint8Array(z), input.length), `${input.length} at ${level}`).toBe(input.length);
    }
  }
});

test('fixed Huffman blocks and matches reaching 32,000 bytes back are read', () => {
  const input = randomBytes(32_000); // repeated, so the second copy is matches 32,000 back
  const doubled = Buffer.concat([input, input]);
  for (const strategy of [constants.Z_FIXED, constants.Z_DEFAULT_STRATEGY, constants.Z_HUFFMAN_ONLY, constants.Z_RLE]) {
    const z = deflateSync(doubled, { level: 9, strategy });
    expect(inflatedSize(new Uint8Array(z), doubled.length), `strategy ${strategy}`).toBe(doubled.length);
  }
});

test('output exactly at the cap is fine, one byte over is null', () => {
  const input = text(10_000);
  const z = new Uint8Array(deflateSync(input));
  expect(inflatedSize(z, 10_000)).toBe(10_000);
  expect(inflatedSize(z, 9_999)).toBeNull();
  expect(inflatedSize(z, 0)).toBeNull();
  const empty = new Uint8Array(deflateSync(Buffer.alloc(0)));
  expect(inflatedSize(empty, 0)).toBe(0);
  const stored = new Uint8Array(deflateSync(randomBytes(3000), { level: 0 }));
  expect(inflatedSize(stored, 3000)).toBe(3000);
  expect(inflatedSize(stored, 2999)).toBeNull();
});

test('a flate bomb of 100 MB of zeros is refused quickly under a small cap, and measured under a big one', () => {
  const z = new Uint8Array(deflateSync(Buffer.alloc(100_000_000), { level: 9 }));
  expect(z.length).toBeLessThan(200_000);
  let start = performance.now();
  expect(inflatedSize(z, 1_000_000)).toBeNull();
  expect(performance.now() - start).toBeLessThan(500);
  start = performance.now();
  expect(inflatedSize(z, 100_000_000)).toBe(100_000_000);
  expect(inflatedSize(z, 99_999_999)).toBeNull();
});

test('truncated data, a bad header, a bad checksum and a preset dictionary are null', () => {
  const input = text(20_000);
  const z = new Uint8Array(deflateSync(input));
  const max = 1_000_000;
  expect(inflatedSize(z, max)).toBe(20_000);
  for (const cut of [0, 1, 2, 5, z.length >> 1, z.length - 5, z.length - 4, z.length - 1]) {
    expect(inflatedSize(z.slice(0, cut), max), `cut at ${cut}`).toBeNull();
  }
  const badAdler = z.slice();
  badAdler[badAdler.length - 1] ^= 1;
  expect(inflatedSize(badAdler, max)).toBeNull();
  const badMethod = z.slice();
  badMethod[0] = 0x79; // method 9
  expect(inflatedSize(badMethod, max)).toBeNull();
  const badCheck = z.slice();
  badCheck[1] ^= 1; // the header's check bits no longer add up
  expect(inflatedSize(badCheck, max)).toBeNull();
  const dictionary = z.slice();
  dictionary[1] = (dictionary[1] & ~31) | 32;
  dictionary[1] += 31 - (((dictionary[0] << 8) | dictionary[1]) % 31);
  expect(inflatedSize(dictionary, max)).toBeNull();
  const reserved = z.slice();
  reserved[2] |= 7; // a final block of the reserved type 3
  expect(inflatedSize(reserved, max)).toBeNull();
  expect(inflatedSize(new Uint8Array(deflateRawSync(input)), max)).toBeNull();
});

test('corrupted data never throws and never reports a wrong size', () => {
  const input = Buffer.concat([text(6000), randomBytes(2000)]);
  const z = new Uint8Array(deflateSync(input));
  for (let i = 2; i < z.length; i += 7) {
    const bad = z.slice();
    bad[i] ^= 0x55;
    const size = inflatedSize(bad, 1_000_000);
    // The checksum catches nearly everything; a flip that decodes to the same bytes is the only way through.
    expect(size === null || size === input.length).toBe(true);
  }
});

test('bytes after the checksum are ignored', () => {
  const z = new Uint8Array(deflateSync(text(300)));
  const more = new Uint8Array(z.length + 3);
  more.set(z);
  more.set([10, 13, 10], z.length);
  expect(inflatedSize(more, 1000)).toBe(300);
});

// Hand-built streams: what a decoder must reject, which node:zlib never writes.

/** Writes bits the way deflate packs them: fields least significant bit first, Huffman codes most significant bit first. */
class Bits {
  bytes: number[] = [];
  private n = 0;
  bits(value: number, count: number): this {
    for (let i = 0; i < count; i++) this.bit((value >> i) & 1);
    return this;
  }
  code(value: number, length: number): this {
    for (let i = length - 1; i >= 0; i--) this.bit((value >> i) & 1);
    return this;
  }
  private bit(b: number): void {
    if (this.n % 8 === 0) this.bytes.push(0);
    this.bytes[this.bytes.length - 1] |= b << (this.n % 8);
    this.n++;
  }
}

const ZLIB_HEADER = [0x78, 0x9c];
const adler = (b: Uint8Array): number[] => {
  let a = 1;
  let s = 0;
  for (const x of b) {
    a = (a + x) % 65521;
    s = (s + a) % 65521;
  }
  return [s >> 8, s & 255, a >> 8, a & 255];
};
const zlib = (w: Bits, output: Uint8Array = new Uint8Array(0)) => new Uint8Array([...ZLIB_HEADER, ...w.bytes, ...adler(output)]);

/** A fixed Huffman block holding literal `a` then a match of length 3 at the distance symbol `distSymbol`, then the end. */
function fixedMatch(distSymbol: number): Bits {
  return new Bits()
    .bits(1, 1)
    .bits(1, 2)
    .code(0x30 + 97, 8) // literal "a"
    .code(1, 7) // length symbol 257: 3
    .code(distSymbol, 5)
    .code(0, 7); // end of block
}

test('hand-built streams: a fixed block with a match reads, and the same with a bad distance does not', () => {
  const aaaa = new TextEncoder().encode('aaaa');
  expect(inflatedSize(zlib(fixedMatch(0), aaaa), 100)).toBe(4);
  // Distance symbol 1 is 2 back, but only one byte has been written.
  expect(inflatedSize(zlib(fixedMatch(1), aaaa), 100)).toBeNull();
  // Distance symbols 30 and 31 do not exist.
  expect(inflatedSize(zlib(fixedMatch(30), aaaa), 100)).toBeNull();
});

test('hand-built streams: bad block types, stored lengths and length symbols are null', () => {
  expect(inflatedSize(zlib(new Bits().bits(1, 1).bits(3, 2)), 100)).toBeNull();
  const stored = (len: number, nlen: number) => zlib(new Bits().bits(1, 1).bits(0, 2).bits(0, 5).bits(len, 16).bits(nlen, 16));
  expect(inflatedSize(stored(0, 0xffff), 100)).toBe(0);
  expect(inflatedSize(stored(0, 0xfffe), 100)).toBeNull();
  expect(inflatedSize(stored(5, 0xffff), 100)).toBeNull(); // five bytes promised, none there
  // Length symbol 286 (fixed code 11000110) is not one.
  const bad = new Bits().bits(1, 1).bits(1, 2).code(0x30 + 97, 8).code(0xc6, 8);
  expect(inflatedSize(zlib(bad, new Uint8Array([97])), 100)).toBeNull();
});

test('hand-built streams: an over-subscribed code is null', () => {
  // A dynamic block whose code-length code gives three symbols one bit each.
  const w = new Bits().bits(1, 1).bits(2, 2).bits(0, 5).bits(0, 5).bits(0, 4).bits(1, 3).bits(1, 3).bits(1, 3).bits(0, 3);
  expect(inflatedSize(zlib(w), 100)).toBeNull();
});

/**
 * An empty dynamic block (it emits nothing, so no output cap can stop a stream of them) whose
 * literal code reaches the longest length, 15 bits: lengths 2 to 15 for symbols 0 to 13, 15 for
 * symbol 14, 1 for the end of block; one distance code. About 55 bytes each.
 */
function emptyDynamicBlock(w: Bits, last: boolean): void {
  w.bits(last ? 1 : 0, 1).bits(2, 2).bits(0, 5).bits(0, 5).bits(15, 4);
  // Code-length code: symbols 1 to 15 and 18, all four bits (complete); lengths go in the header's order.
  for (const s of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]) w.bits([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18].includes(s) ? 4 : 0, 3);
  const symbolCode = (s: number) => (s === 18 ? 15 : s - 1);
  for (let l = 2; l <= 15; l++) w.code(symbolCode(l), 4); // symbols 0 to 13
  w.code(symbolCode(15), 4); // symbol 14
  w.code(symbolCode(18), 4).bits(127, 7); // 138 zeros
  w.code(symbolCode(18), 4).bits(92, 7); // 103 zeros: symbols 15 to 255
  w.code(symbolCode(1), 4); // symbol 256, the end of block
  w.code(symbolCode(1), 4); // the one distance code
  w.code(0, 1); // end of block
}

test('a stream of a megabyte of empty dynamic blocks costs time in proportion to its size', () => {
  const w = new Bits();
  while (w.bytes.length < 1_000_000) emptyDynamicBlock(w, false);
  // The final block is the same shape, then the Adler-32 of nothing.
  emptyDynamicBlock(w, true);
  const stream = zlib(w);
  expect(inflatedSize(stream.subarray(0, 60), 100)).toBeNull(); // sanity: one block alone is cut short
  const start = performance.now();
  expect(inflatedSize(stream, 1000)).toBe(0);
  expect(performance.now() - start).toBeLessThan(1000);
  const broken = stream.slice();
  broken[broken.length - 1] ^= 1;
  expect(inflatedSize(broken, 1000)).toBeNull();
});
