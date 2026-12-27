// SPDX-License-Identifier: AGPL-3.0-only
import { Image } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { stripJpegMetadata } from '../../src/images/jpeg';
import { photoExif6, withSegment } from '../fixtures/make';

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
/** A segment: marker, length, then `payload`. */
const segment = (marker: number, payload: string) =>
  Uint8Array.from([0xff, marker, ...[(payload.length + 2) >> 8, (payload.length + 2) & 255], ...Buffer.from(payload, 'latin1')]);

function size(bytes: Uint8Array): [number, number] {
  const image = new Image(bytes);
  try {
    return [image.getWidth(), image.getHeight()];
  } finally {
    image.destroy();
  }
}

describe('stripJpegMetadata', () => {
  it('removes Exif, Photoshop and comment segments and keeps the picture', () => {
    const source = withSegment(withSegment(withSegment(photoExif6(), segment(0xed, 'Photoshop 3.0')), segment(0xfe, 'taken at home')), segment(0xe1, 'second'));
    expect(text(source)).toContain('Exif');
    const out = stripJpegMetadata(source);
    expect(text(out)).not.toContain('Exif');
    expect(text(out)).not.toContain('Photoshop');
    expect(text(out)).not.toContain('taken at home');
    expect(out.length).toBeLessThan(source.length - 100);
    expect(size(out)).toEqual([64, 32]);
    // The JFIF header stays, and the image data is untouched.
    expect(text(out.subarray(2, 12))).toContain('JFIF');
    const scan = (b: Uint8Array) => b.subarray(b.findIndex((v, i) => v === 0xff && b[i + 1] === 0xda));
    expect(scan(out)).toEqual(scan(source));
  });

  it('removes the colour profile, so the picture reads back as a plain device colour picture', () => {
    const source = withSegment(photoExif6(), segment(0xe2, 'ICC_PROFILE\0'));
    expect(text(source)).toContain('ICC_PROFILE');
    expect(text(stripJpegMetadata(source))).not.toContain('ICC_PROFILE');
  });

  it('keeps Adobe\'s colour transform', () => {
    const source = withSegment(photoExif6(), segment(0xee, 'Adobe'));
    expect(text(stripJpegMetadata(source))).toContain('Adobe');
  });

  it('returns anything that is not a JPEG as it is', () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
    expect(stripJpegMetadata(bytes)).toBe(bytes);
    const cut = photoExif6().subarray(0, 40);
    expect(stripJpegMetadata(cut)).toBe(cut);
  });
});
