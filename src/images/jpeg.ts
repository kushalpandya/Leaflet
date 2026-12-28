// SPDX-License-Identifier: AGPL-3.0-only
// JPEG housekeeping for pictures that go into a PDF. Pure.

/** `jpeg` without its metadata segments. Kept: JFIF (APP0) and Adobe (APP14). Everything else goes, the ICC profile (APP2) included: a foreign profile would stop restore reading the picture back. Image data is copied untouched; bytes that are not a JPEG come back unchanged. */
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
