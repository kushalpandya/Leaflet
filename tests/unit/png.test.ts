// SPDX-License-Identifier: AGPL-3.0-only
import { Image } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { stripPngMetadata } from '../../src/images/png';
import { PNG } from './helpers';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A chunk: length, type, data and the right CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = Uint8Array.from([...Buffer.from(type, 'latin1'), ...data]);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(body, 4);
  view.setUint32(8 + data.length, crc32(body));
  return out;
}

/** The chunks of a PNG as `[type, bytes]` (the bytes whole, length to CRC). */
function chunks(png: Uint8Array): [string, Uint8Array][] {
  const out: [string, Uint8Array][] = [];
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    out.push([Buffer.from(png.subarray(at + 4, at + 8)).toString('latin1'), png.subarray(at, at + 12 + length)]);
    at += 12 + length;
  }
  return out;
}

/** `png` with `extra` chunks put right after its header chunk. */
function withChunks(png: Uint8Array, extra: Uint8Array[]): Uint8Array {
  const [header, ...rest] = chunks(png);
  return Uint8Array.from([...png.subarray(0, 8), ...header[1], ...extra.flatMap((c) => [...c]), ...rest.flatMap(([, b]) => [...b])]);
}

const text = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'));

describe('stripPngMetadata', () => {
  const names = ['iCCP', 'sRGB', 'gAMA', 'cHRM', 'eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'];
  const noisy = withChunks(PNG, [
    chunk('iCCP', text('profile\0\0abc')),
    chunk('sRGB', Uint8Array.of(0)),
    chunk('gAMA', Uint8Array.of(0, 1, 0x8f, 0xc0)),
    chunk('cHRM', new Uint8Array(32)),
    chunk('eXIf', text('Exif\0\0taken at home')),
    chunk('tEXt', text('Comment\0taken at home')),
    chunk('zTXt', text('Comment\0\0xyz')),
    chunk('iTXt', text('Comment\0\0\0\0\0taken at home')),
    chunk('tIME', new Uint8Array(7)),
    chunk('pHYs', new Uint8Array(9)),
  ]);

  it('removes the colour and personal metadata chunks', () => {
    expect(chunks(noisy).map(([t]) => t)).toEqual(expect.arrayContaining(names));
    const out = stripPngMetadata(noisy);
    const left = chunks(out).map(([t]) => t);
    for (const name of names) expect(left).not.toContain(name);
    expect(Buffer.from(out).toString('latin1')).not.toContain('taken at home');
  });

  it('copies every other chunk byte for byte, checksums included', () => {
    const out = stripPngMetadata(noisy);
    const kept = chunks(noisy).filter(([t]) => !names.includes(t));
    expect(chunks(out).map(([t, b]) => [t, Buffer.from(b).toString('hex')])).toEqual(kept.map(([t, b]) => [t, Buffer.from(b).toString('hex')]));
    // Every chunk's CRC is still the right one.
    for (const [, bytes] of chunks(out)) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(view.getUint32(bytes.length - 4)).toBe(crc32(bytes.subarray(4, bytes.length - 4)));
    }
    expect(chunks(out).map(([t]) => t)).toContain('pHYs');
  });

  it('keeps the picture', () => {
    const image = (bytes: Uint8Array) => new Image(bytes);
    const a = image(PNG);
    const b = image(stripPngMetadata(noisy));
    try {
      expect([b.getWidth(), b.getHeight()]).toEqual([a.getWidth(), a.getHeight()]);
    } finally {
      a.destroy();
      b.destroy();
    }
  });

  it('returns a PNG with nothing to remove, and anything that is not laid out as a PNG, as it is', () => {
    expect(stripPngMetadata(PNG)).toBe(PNG);
    const junk = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);
    expect(stripPngMetadata(junk)).toBe(junk);
    const truncated = noisy.subarray(0, noisy.length - 5);
    expect(stripPngMetadata(truncated)).toBe(truncated);
    expect(stripPngMetadata(new Uint8Array())).toHaveLength(0);
  });
});
