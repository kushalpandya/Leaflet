// SPDX-License-Identifier: AGPL-3.0-only
// PNG housekeeping for pictures that go into a PDF. Pure.

/** Ancillary chunks that carry a colour profile or personal data (and, for the colour ones, make a PDF reader treat the picture differently from the canvas that drew it). */
const METADATA = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM', 'eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * `png` without its metadata chunks: the colour profile and colour hints (iCCP, sRGB, gAMA, cHRM,
 * which a canvas is not tagged with by every browser: Chrome and Safari add some), Exif, text and
 * the modification time. A canvas is sRGB and an untagged picture is read as sRGB, as drawn; and
 * a saved file's pictures are only read back live (restore) when their colour space is a plain
 * device one, which a foreign profile would not be. Every other chunk is copied as it is, so
 * checksums stay valid and the picture's data is untouched. Bytes that aren't laid out as a PNG
 * (a bad signature, a chunk running past the end) are returned unchanged.
 */
export function stripPngMetadata(png: Uint8Array): Uint8Array {
  if (png.length < SIGNATURE.length || SIGNATURE.some((b, i) => png[i] !== b)) return png;
  const parts: Uint8Array[] = [png.subarray(0, SIGNATURE.length)];
  let removed = false;
  let at = SIGNATURE.length;
  while (at < png.length) {
    if (at + 12 > png.length) return png;
    const length = ((png[at] << 24) | (png[at + 1] << 16) | (png[at + 2] << 8) | png[at + 3]) >>> 0;
    const end = at + 12 + length;
    if (end > png.length) return png;
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (METADATA.has(type)) removed = true;
    else parts.push(png.subarray(at, end));
    at = end;
  }
  if (!removed) return png;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
