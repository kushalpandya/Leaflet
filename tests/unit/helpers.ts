// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { PDFDocument } from 'mupdf';
import { openPdf } from '../../src/engine/document';
import type { DocInfo, OpenOutcome, RenderedPage } from '../../src/engine/types';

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
