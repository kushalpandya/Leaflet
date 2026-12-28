// SPDX-License-Identifier: AGPL-3.0-only
// The size a zlib stream (RFC 1950 around RFC 1951 deflate) inflates to, found without keeping the
// output: only the 32 KB window the format needs is held, the Adler-32 is checked as bytes pass,
// and decoding stops the moment the output would pass a cap. It exists so a forged stream (a flate
// bomb) is measured, and refused, before MuPDF is asked to decode it. Pure; no dependency.

const WINDOW = 32768;
const MASK = WINDOW - 1;
const ADLER_MOD = 65521;

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * A canonical Huffman code as zlib's `puff` keeps it: how many codes there are of each length and
 * the symbols in code order. Building one costs the number of symbols (never a table of 2^15
 * entries), so a stream of many tiny blocks costs time in proportion to its own size.
 */
type Code = { count: Uint16Array; symbol: Uint16Array };

/** Thrown inside the decoder for malformed data or a passed cap; `inflatedSize` turns it into null. */
const FAIL = new Error('inflate');

/** The code for `lengths` (0: unused), or null for an over-subscribed or (but for a lone one-bit code) incomplete one. */
function buildCode(lengths: ArrayLike<number>, n: number): Code | null {
  const count = new Uint16Array(16);
  for (let s = 0; s < n; s++) count[lengths[s]]++;
  const used = n - count[0];
  count[0] = 0;
  let left = 1;
  for (let l = 1; l <= 15; l++) {
    left = left * 2 - count[l];
    if (left < 0) return null;
  }
  if (left > 0 && used > 0 && !(used === 1 && count[1] === 1)) return null;
  const offset = new Uint16Array(16);
  for (let l = 1; l < 15; l++) offset[l + 1] = offset[l] + count[l];
  const symbol = new Uint16Array(used);
  for (let s = 0; s < n; s++) if (lengths[s] !== 0) symbol[offset[lengths[s]]++] = s;
  return { count, symbol };
}

let fixed: { lit: Code; dist: Code } | null = null;
function fixedCodes(): { lit: Code; dist: Code } {
  if (!fixed) {
    const lit = new Uint8Array(288);
    lit.fill(8, 0, 144);
    lit.fill(9, 144, 256);
    lit.fill(7, 256, 280);
    lit.fill(8, 280, 288);
    fixed = { lit: buildCode(lit, 288)!, dist: buildCode(new Uint8Array(32).fill(5), 32)! };
  }
  return fixed;
}

/**
 * The number of bytes the zlib stream `data` inflates to, or null when it is malformed (a bad
 * header, a bad block, truncated data, a back reference before the start, a wrong Adler-32), uses a
 * preset dictionary, or would inflate to more than `max` bytes. Bytes after the checksum are ignored.
 * Never holds more than the 32 KB window of output.
 */
export function inflatedSize(data: Uint8Array, max: number): number | null {
  try {
    return inflate(data, max);
  } catch (e) {
    if (e === FAIL) return null;
    throw e;
  }
}

function inflate(data: Uint8Array, max: number): number {
  if (data.length < 2) throw FAIL;
  const cmf = data[0];
  const flg = data[1];
  if ((cmf & 15) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0 || flg & 32) throw FAIL;

  let pos = 2;
  let buf = 0; // pending input bits, first bit lowest
  let cnt = 0;
  const window = new Uint8Array(WINDOW);
  let wpos = 0;
  let out = 0;
  let a = 1;
  let b = 0;
  let sinceMod = 0;

  const take = (n: number): number => {
    while (cnt < n) {
      if (pos >= data.length) throw FAIL;
      buf |= data[pos++] << cnt;
      cnt += 8;
    }
    const v = buf & ((1 << n) - 1);
    buf >>>= n;
    cnt -= n;
    return v;
  };

  const bit = (): number => {
    if (cnt === 0) {
      if (pos >= data.length) throw FAIL;
      buf = data[pos++];
      cnt = 8;
    }
    const v = buf & 1;
    buf >>>= 1;
    cnt--;
    return v;
  };

  // Canonical decoding, one bit at a time: `first` is the first code of the current length.
  const symbol = (c: Code): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l <= 15; l++) {
      code |= bit();
      const n = c.count[l];
      if (code - n < first) return c.symbol[index + (code - first)];
      index += n;
      first += n;
      first <<= 1;
      code <<= 1;
    }
    throw FAIL;
  };

  const emit = (byte: number): void => {
    if (++out > max) throw FAIL;
    window[wpos] = byte;
    wpos = (wpos + 1) & MASK;
    a += byte;
    b += a;
    if (++sinceMod === 4096) {
      a %= ADLER_MOD;
      b %= ADLER_MOD;
      sinceMod = 0;
    }
  };

  let last = false;
  while (!last) {
    last = take(1) === 1;
    const type = take(2);
    if (type === 0) {
      // Stored: drop the rest of the byte (and hand back whole bytes read ahead), then LEN and its complement.
      pos -= cnt >> 3;
      buf = 0;
      cnt = 0;
      if (pos + 4 > data.length) throw FAIL;
      const len = data[pos] | (data[pos + 1] << 8);
      const nlen = data[pos + 2] | (data[pos + 3] << 8);
      pos += 4;
      if ((len ^ nlen) !== 0xffff || pos + len > data.length) throw FAIL;
      for (let i = 0; i < len; i++) emit(data[pos++]);
      continue;
    }
    if (type === 3) throw FAIL;
    let lit: Code;
    let dist: Code;
    if (type === 1) {
      ({ lit, dist } = fixedCodes());
    } else {
      const nlen = take(5) + 257;
      const ndist = take(5) + 1;
      const ncode = take(4) + 4;
      if (nlen > 286 || ndist > 30) throw FAIL;
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < ncode; i++) codeLengths[CODE_LENGTH_ORDER[i]] = take(3);
      const codeCode = buildCode(codeLengths, 19);
      if (!codeCode) throw FAIL;
      const lengths = new Uint8Array(nlen + ndist);
      for (let i = 0; i < lengths.length; ) {
        const s = symbol(codeCode);
        if (s < 16) {
          lengths[i++] = s;
          continue;
        }
        let repeat: number;
        let value = 0;
        if (s === 16) {
          if (i === 0) throw FAIL;
          value = lengths[i - 1];
          repeat = 3 + take(2);
        } else if (s === 17) {
          repeat = 3 + take(3);
        } else {
          repeat = 11 + take(7);
        }
        if (i + repeat > lengths.length) throw FAIL;
        while (repeat--) lengths[i++] = value;
      }
      if (lengths[256] === 0) throw FAIL; // no end-of-block code
      const litCode = buildCode(lengths.subarray(0, nlen), nlen);
      const distCode = buildCode(lengths.subarray(nlen), ndist);
      if (!litCode || !distCode) throw FAIL;
      lit = litCode;
      dist = distCode;
    }

    for (;;) {
      const s = symbol(lit);
      if (s < 256) {
        emit(s);
      } else if (s === 256) {
        break;
      } else {
        const li = s - 257;
        if (li >= 29) throw FAIL;
        const length = LENGTH_BASE[li] + take(LENGTH_EXTRA[li]);
        const di = symbol(dist);
        if (di >= 30) throw FAIL;
        const distance = DIST_BASE[di] + take(DIST_EXTRA[di]);
        if (distance > out) throw FAIL;
        for (let i = 0; i < length; i++) emit(window[(wpos - distance) & MASK]);
      }
    }
  }

  // The checksum follows at the next byte; whole bytes still in the bit buffer belong to it.
  pos -= cnt >> 3;
  if (pos + 4 > data.length) throw FAIL;
  a %= ADLER_MOD;
  b %= ADLER_MOD;
  const adler = ((data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3]) >>> 0;
  if (adler !== ((b << 16) | a) >>> 0) throw FAIL;
  return out;
}
