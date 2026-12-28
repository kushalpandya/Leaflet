// SPDX-License-Identifier: AGPL-3.0-only
// Preparing a picked or photographed image for a page. Every image is decoded and drawn again
// (never embedded byte for byte): the EXIF orientation is applied, which PDF viewers ignore, and all
// metadata (location, device, time) is dropped, so none of it reaches a shared PDF. Pictures larger
// than 2400 px on the longer side are scaled down in the same step.
import { IMAGE_MAX_SIDE } from '../engine/geometry';
import { sha256Hex } from '../engine/sha256';
import { sha256 } from '../recents/hash';
import { removePaper } from './cleanup';
import { stripJpegMetadata } from './jpeg';
import { stripPngMetadata } from './png';

export type PreparedImage = {
  /** The re-encoded picture: JPEG (opaque) or PNG (any transparency). */
  bytes: Uint8Array;
  type: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  /** Lowercase hex SHA-256 of `bytes`. */
  hash: string;
};

/** JPEG quality for opaque pictures. */
const JPEG_QUALITY = 0.9;

/** The most pixels a picture is ever decoded at full size: beyond this only a decode at the final size is tried. */
const MAX_FULL_DECODE = 100_000_000;

type Canvas = OffscreenCanvas | HTMLCanvasElement;
type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

const unreadable = () => new Error('unreadable-image');

function canvasOf(width: number, height: number): { canvas: Canvas; ctx: Context } {
  const canvas: Canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as Context | null;
  if (!ctx) throw unreadable();
  return { canvas, ctx };
}

async function encode(canvas: Canvas, type: PreparedImage['type']): Promise<Blob> {
  const quality = type === 'image/jpeg' ? JPEG_QUALITY : undefined;
  const blob =
    'convertToBlob' in canvas
      ? await canvas.convertToBlob({ type, quality })
      : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // A browser that can't encode the type hands back a PNG: say what the bytes are.
  if (!blob || (blob.type !== 'image/jpeg' && blob.type !== 'image/png')) throw unreadable();
  return blob;
}

async function hashOf(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    try {
      return await sha256(bytes);
    } catch {
      // Fall through: an insecure origin can refuse at the call.
    }
  }
  return sha256Hex(bytes);
}

async function finish(canvas: Canvas, width: number, height: number, type: PreparedImage['type']): Promise<PreparedImage> {
  const blob = await encode(canvas, type);
  const encoded = new Uint8Array(await blob.arrayBuffer());
  const bytes = blob.type === 'image/jpeg' ? stripJpegMetadata(encoded) : stripPngMetadata(encoded);
  return { bytes, type: blob.type as PreparedImage['type'], width, height, hash: await hashOf(bytes) };
}

/**
 * The size `file` is shown at (EXIF orientation applied), read from its header by an image element,
 * which decodes nothing until it is drawn. Null when this browser can't say.
 */
async function shownSize(file: Blob): Promise<{ width: number; height: number } | null> {
  if (typeof Image !== 'function' || typeof URL.createObjectURL !== 'function') return null;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('load'));
      img.src = url;
    });
    const { naturalWidth: width, naturalHeight: height } = img;
    img.src = '';
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * `file` decoded upright. A picture longer than `maxSide` is decoded at its final size where the
 * browser can: a 48 MP phone photo is some 190 MB as a bitmap, enough to kill the tab on a phone.
 * The decode is checked against the size asked for (a browser that reads the size before applying
 * the orientation would hand back a different one) and the full decode is the fallback, refused past
 * `MAX_FULL_DECODE` pixels.
 */
async function decode(file: Blob, maxSide: number): Promise<ImageBitmap> {
  const size = await shownSize(file);
  if (size && Math.max(size.width, size.height) > maxSide) {
    const scale = maxSide / Math.max(size.width, size.height);
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    try {
      const small = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
      if (small.width === width && small.height === height) return small;
      small.close();
    } catch {
      // Not supported here, or too large to decode this way: the full decode below decides.
    }
    // A small file can declare a huge picture; decoding that at full size could kill the tab.
    if (size.width * size.height > MAX_FULL_DECODE) throw unreadable();
  }
  return createImageBitmap(file, { imageOrientation: 'from-image' });
}

/** `file` decoded upright and drawn, no longer than `maxSide` on its longer side. */
async function draw(file: Blob, maxSide: number): Promise<{ canvas: Canvas; ctx: Context; width: number; height: number }> {
  const bitmap = await decode(file, maxSide);
  try {
    if (bitmap.width < 1 || bitmap.height < 1) throw unreadable();
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const { canvas, ctx } = canvasOf(width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    return { canvas, ctx, width, height };
  } finally {
    bitmap.close();
  }
}

/** True when any pixel of the drawing is not fully opaque. */
function hasTransparency(ctx: Context, width: number, height: number): boolean {
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

/**
 * Decodes `file` upright (EXIF orientation applied), scales it to at most `maxSide` on its longer
 * side and encodes it again with no metadata: JPEG at quality 0.9 when opaque, PNG when any pixel
 * is transparent. Rejects with `Error('unreadable-image')` for anything the browser can't decode.
 */
export async function prepareImage(file: Blob, maxSide = IMAGE_MAX_SIDE): Promise<PreparedImage> {
  try {
    const { canvas, ctx, width, height } = await draw(file, maxSide);
    return await finish(canvas, width, height, hasTransparency(ctx, width, height) ? 'image/png' : 'image/jpeg');
  } catch {
    // Whatever failed (decoding, a canvas, reading pixels, encoding), the person sees one message.
    throw unreadable();
  }
}

/**
 * A photo of a signature turned into the signature alone: prepared as above, the paper removed
 * (`removePaper`), cropped to the ink, as a PNG. Null when no ink was found.
 */
export async function prepareSignaturePhoto(file: Blob): Promise<PreparedImage | null> {
  try {
    const { ctx, width, height } = await draw(file, IMAGE_MAX_SIDE);
    const pixels = ctx.getImageData(0, 0, width, height);
    const cleaned = removePaper(pixels.data, width, height);
    if (!cleaned) return null;
    const out = canvasOf(cleaned.width, cleaned.height);
    out.ctx.putImageData(new ImageData(cleaned.data as Uint8ClampedArray<ArrayBuffer>, cleaned.width, cleaned.height), 0, 0);
    return await finish(out.canvas, cleaned.width, cleaned.height, 'image/png');
  } catch {
    throw unreadable();
  }
}
