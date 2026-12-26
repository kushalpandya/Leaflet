// SPDX-License-Identifier: AGPL-3.0-only
// Page rendering to RGBA pixels. Pure functions over MuPDF objects, tested in Node.
import { ColorSpace, Matrix, type PDFDocument } from 'mupdf';
import type { PageSize, RenderedPage } from './types';

/** Largest canvas iOS will draw (4096 x 4096). Bigger canvases render blank there. */
export const MAX_PIXELS = 16_777_216;

/** Page box in points. `x` and `y` are the top-left of the page bounds, 0 when omitted. */
export type PageBox = PageSize & { x?: number; y?: number };

/** Pixels MuPDF allocates at `scale`: it rounds the scaled bounds outward to whole pixels. */
function pixelCount(page: PageBox, scale: number): number {
  const x0 = page.x ?? 0;
  const y0 = page.y ?? 0;
  const w = Math.ceil((x0 + page.width) * scale) - Math.floor(x0 * scale);
  const h = Math.ceil((y0 + page.height) * scale) - Math.floor(y0 * scale);
  return w * h;
}

/** The requested scale, reduced if needed so the rendered page never exceeds `maxPixels`. */
export function clampScale(page: PageBox, scale: number, maxPixels = MAX_PIXELS): number {
  if (pixelCount(page, scale) <= maxPixels) return scale;
  // Start from the exact limit floored to 4 decimals, then step down until the rounded-out size fits.
  const limit = Math.sqrt(maxPixels / (page.width * page.height));
  let s = Math.floor(Math.min(scale, limit) * 10_000) / 10_000;
  while (s > 0.0001 && pixelCount(page, s) > maxPixels) {
    s = Math.round((s - 0.0001) * 10_000) / 10_000;
  }
  return s;
}

export function renderPage(doc: PDFDocument, index: number, scale: number): RenderedPage {
  const page = doc.loadPage(index);
  try {
    // Bounds already account for /Rotate.
    const [x0, y0, x1, y1] = page.getBounds();
    const used = clampScale({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, scale);
    // No alpha, so the page background is opaque white.
    const pixmap = page.toPixmap(Matrix.scale(used, used), ColorSpace.DeviceRGB, false, true);
    try {
      const width = pixmap.getWidth();
      const height = pixmap.getHeight();
      const n = pixmap.getNumberOfComponents();
      const stride = pixmap.getStride();
      const src = pixmap.getPixels();
      const data = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        let s = y * stride;
        let d = y * width * 4;
        for (let x = 0; x < width; x++, s += n, d += 4) {
          data[d] = src[s];
          data[d + 1] = src[s + 1];
          data[d + 2] = src[s + 2];
          data[d + 3] = 255;
        }
      }
      return { index, width, height, scale: used, data };
    } finally {
      pixmap.destroy();
    }
  } finally {
    page.destroy();
  }
}
