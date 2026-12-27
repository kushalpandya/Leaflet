// SPDX-License-Identifier: AGPL-3.0-only
// JPEG housekeeping for pictures that go into a PDF. Pure.

/**
 * `jpeg` without its metadata segments. Browsers encode a canvas without location or device data,
 * but some (Safari) still add their own Exif and Photoshop segments, and nothing of the kind should
 * reach a shared PDF. Kept: the JFIF header (APP0) and Adobe's colour transform (APP14); every other
 * application segment and every comment goes, the ICC colour profile (APP2) too: a canvas is sRGB
 * and Chrome and Safari tag what they encode with a profile of their own, which MuPDF would embed
 * as the picture's colour space, and a saved file's pictures are only read back live (restore) when
 * that space is a plain device one. An untagged JPEG is read as sRGB, as the canvas drew it. The
 * image data is copied as it is. Bytes that aren't laid out as a JPEG are returned unchanged.
 */
export function stripJpegMetadata(jpeg: Uint8Array): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const parts: Uint8Array[] = [jpeg.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= jpeg.length) {
    if (jpeg[at] !== 0xff) return jpeg;
    const marker = jpeg[at + 1];
    // Fill bytes before a marker, and markers with no length.
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      parts.push(jpeg.subarray(at, at + 2));
      at += 2;
      continue;
    }
    // The scan: everything from here to the end is image data (and its closing marker).
    if (marker === 0xda) {
      parts.push(jpeg.subarray(at));
      let length = 0;
      for (const part of parts) length += part.length;
      const out = new Uint8Array(length);
      let offset = 0;
      for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
      }
      return out;
    }
    const size = (jpeg[at + 2] << 8) | jpeg[at + 3];
    if (size < 2 || at + 2 + size > jpeg.length) return jpeg;
    const metadata = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && marker !== 0xe0 && marker !== 0xee);
    if (!metadata) parts.push(jpeg.subarray(at, at + 2 + size));
    at += 2 + size;
  }
  return jpeg;
}
