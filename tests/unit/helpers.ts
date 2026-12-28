// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { ColorSpace, Image, PDFDocument, Pixmap } from 'mupdf';
import type { Dispatcher } from '../../src/engine/dispatch';
import { openPdf } from '../../src/engine/document';
import { sha256Hex } from '../../src/engine/sha256';
import type { CommentObject, DocInfo, ImageObject, InkObject, LineObject, MarkupObject, OpenOutcome, PenObject, RedactObject, RenderedPage, ShapeObject } from '../../src/engine/types';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

/** Bytes of a generated fixture from tests/fixtures/out. */
export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(OUT + name));
}

/** Asserts the open succeeded and returns its document info. */
export function ok(result: { outcome: OpenOutcome }): DocInfo {
  expect(result.outcome.status).toBe('ok');
  if (result.outcome.status !== 'ok') throw new Error('not ok');
  return result.outcome.info;
}

/** Opens a fixture that needs no password and returns its document. */
export function docOf(name: string): PDFDocument {
  const result = openPdf(fixture(name));
  ok(result);
  if (!result.doc) throw new Error('no document');
  return result.doc;
}

/** RGBA samples of one pixel of a rendered page. */
export function pixel(r: RenderedPage, x: number, y: number): number[] {
  const i = (y * r.width + x) * 4;
  return Array.from(r.data.subarray(i, i + 4));
}

/** True when any pixel inside the rectangle is dark (every channel below 128). */
export function hasDarkPixelIn(r: RenderedPage, rect: { x: number; y: number; w: number; h: number }): boolean {
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const [red, green, blue] = pixel(r, x, y);
      if (red < 128 && green < 128 && blue < 128) return true;
    }
  }
  return false;
}

/** Plain text of one page. */
export function pageText(doc: PDFDocument, index: number): string {
  const page = doc.loadPage(index);
  const stext = page.toStructuredText('preserve-whitespace');
  try {
    return stext.asText();
  } finally {
    stext.destroy();
    page.destroy();
  }
}

/** The file rewritten with every stream decompressed, as a latin1 string, so raw bytes can be searched. */
export function decompressed(bytes: Uint8Array): string {
  const doc = new PDFDocument(bytes);
  const buf = doc.saveToBuffer('decompress');
  try {
    return Buffer.from(buf.asUint8Array()).toString('latin1');
  } finally {
    buf.destroy();
    doc.destroy();
  }
}

/** True when `word` is in the file's bytes as Latin-1, as UTF-16BE, or as the body of a hex string (either case, either encoding). */
export function leaks(bytes: Uint8Array, word: string, content = decompressed(bytes)): boolean {
  const latin = word;
  const wide = [...word].map((c) => `\0${c}`).join('');
  const hex = Buffer.from(word, 'latin1').toString('hex');
  const wideHex = Buffer.from(wide, 'latin1').toString('hex');
  return [latin, wide, hex, hex.toUpperCase(), wideHex, wideHex.toUpperCase()].some((w) => content.includes(w));
}

/** A 40 by 20 PNG: the left half opaque blue, the right half fully transparent. */
export function pngFixture(): Uint8Array {
  const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, 40, 20], true);
  try {
    const px = pixmap.getPixels();
    // (clear() leaves the alpha opaque, so every sample is set here.)
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 40; x++) {
        const i = (y * 40 + x) * 4;
        px[i] = 0;
        px[i + 1] = 0;
        px[i + 2] = x < 20 ? 255 : 0;
        px[i + 3] = x < 20 ? 255 : 0;
      }
    }
    return pixmap.asPNG();
  } finally {
    pixmap.destroy();
  }
}

/** A 40 by 20 JPEG, opaque mid grey. */
export function jpegFixture(): Uint8Array {
  const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, 40, 20], false);
  try {
    pixmap.clear(100);
    return pixmap.asJPEG(90);
  } finally {
    pixmap.destroy();
  }
}

/** A 200 by 100 pt page filled red. */
export function redPage(): Uint8Array {
  const doc = new PDFDocument();
  try {
    doc.insertPage(-1, doc.addPage([0, 0, 200, 100], 0, {}, '1 0 0 rg 0 0 200 100 re f'));
    const buf = doc.saveToBuffer('compress');
    try {
      return buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
}

export const PNG = pngFixture();
export const JPEG = jpegFixture();
export const PNG_HASH = sha256Hex(PNG);
export const JPEG_HASH = sha256Hex(JPEG);
/** The two fixture images by hash, as the client hands them to the worker. */
export const IMAGE_FILES = (): Record<string, Uint8Array> => ({ [PNG_HASH]: PNG.slice(), [JPEG_HASH]: JPEG.slice() });

export function imageObject(o: Partial<ImageObject> = {}): ImageObject {
  return { id: 'img1', type: 'image', page: 0, x: 50, y: 60, width: 100, height: 50, rotation: 0, image: JPEG_HASH, signature: false, ...o };
}

export function inkObject(o: Partial<InkObject> = {}): InkObject {
  return {
    id: 'ink1',
    type: 'ink',
    page: 0,
    x: 50,
    y: 60,
    width: 100,
    height: 40,
    rotation: 0,
    color: '#2A1E17',
    strokes: [{ points: [[0.1, 0.5, 0.5], [0.5, 0.5, 0.5], [0.9, 0.5, 0.5]] }],
    ...o,
  };
}

export function shapeObject(o: Partial<ShapeObject> = {}): ShapeObject {
  return {
    id: 'shp1',
    type: 'shape',
    page: 0,
    kind: 'rectangle',
    x: 50,
    y: 60,
    width: 100,
    height: 50,
    rotation: 0,
    stroke: '#B3261E',
    thickness: 2,
    fill: null,
    ...o,
  };
}

export function lineObject(o: Partial<LineObject> = {}): LineObject {
  return { id: 'ln1', type: 'line', page: 0, arrow: false, x1: 40, y1: 200, x2: 160, y2: 200, stroke: '#1F4E8C', thickness: 2, ...o };
}

export function penObject(o: Partial<PenObject> = {}): PenObject {
  return {
    id: 'pen1',
    type: 'pen',
    page: 0,
    x: 50,
    y: 60,
    width: 100,
    height: 40,
    rotation: 0,
    highlighter: false,
    color: '#2A1E17',
    thickness: 2,
    strokes: [{ points: [[0.1, 0.5, 0.5], [0.5, 0.5, 0.5], [0.9, 0.5, 0.5]] }],
    ...o,
  };
}

export function markupObject(o: Partial<MarkupObject> = {}): MarkupObject {
  return { id: 'mk1', type: 'markup', page: 0, kind: 'highlight', color: '#FFE45C', quads: [[72, 96, 150, 96, 72, 111, 150, 111]], ...o };
}

export function commentObject(o: Partial<CommentObject> = {}): CommentObject {
  return {
    id: 'cm1',
    type: 'comment',
    page: 0,
    x: 200,
    y: 300,
    width: 160,
    text: 'Check this',
    style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
    color: '#2A1E17',
    fill: '#FFF4C2',
    tailX: 150,
    tailY: 380,
    ...o,
  };
}

/** Hands the dispatcher image bytes by hash, as the client would. */
export function sendImages(handle: Dispatcher, files: Record<string, Uint8Array> = IMAGE_FILES()): void {
  const r = handle({ id: 94, op: 'images', files });
  if (!r.response.ok) throw new Error(r.response.error);
}

/** A 16 by 8 PNG whose alpha rises across its width and whose colour varies, so partly transparent pixels are tested too. */
export function rampPngFixture(): Uint8Array {
  const pixmap = new Pixmap(ColorSpace.DeviceRGB, [0, 0, 16, 8], true);
  try {
    const px = pixmap.getPixels();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 4;
        const a = Math.round((x / 15) * 255);
        // Colour is stored premultiplied by alpha in a MuPDF pixmap.
        px[i] = Math.round((x * 16 * a) / 255);
        px[i + 1] = Math.round((y * 32 * a) / 255);
        px[i + 2] = Math.round((200 * a) / 255);
        px[i + 3] = a;
      }
    }
    return pixmap.asPNG();
  } finally {
    pixmap.destroy();
  }
}

/** The samples of a PNG or JPEG as MuPDF decodes it: size, samples per pixel and every sample. */
export function decodedPixels(bytes: Uint8Array): { width: number; height: number; n: number; samples: number[] } {
  const image = new Image(bytes);
  const pixmap = image.toPixmap();
  try {
    return { width: pixmap.getWidth(), height: pixmap.getHeight(), n: pixmap.getNumberOfComponents(), samples: Array.from(pixmap.getPixels()) };
  } finally {
    pixmap.destroy();
    image.destroy();
  }
}

export function redactObject(o: Partial<RedactObject> = {}): RedactObject {
  return { id: 'rd1', type: 'redact', page: 0, kind: 'redact', x: 100, y: 120, width: 96, height: 16, fill: '#000000', ...o };
}
