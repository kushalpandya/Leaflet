// SPDX-License-Identifier: AGPL-3.0-only
// Photo cleanup for signatures: takes the paper out of a photo of ink on paper, leaving the ink on a
// transparent background. Pure, on RGBA pixels, so it runs in Node tests as well as the browser.

/** Cells of the paper estimate's grid along the longer side. */
const GRID = 32;
/** The brightness percentile of a cell taken as its paper (ink and shadow are darker than paper). */
const PAPER_PERCENTILE = 0.9;
/** Darkness relative to the local paper below which a pixel is paper, and above which it is solid ink. */
const PAPER_BELOW = 0.08;
const INK_ABOVE = 0.25;
/** Alpha above which a pixel counts as ink when cropping. */
const CROP_ALPHA = 24;
/** The margin kept around the ink, as a fraction of the longer side. */
const MARGIN = 0.04;

export type Cleaned = { data: Uint8ClampedArray; width: number; height: number };

const smoothstep = (lo: number, hi: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

/**
 * The paper's colour on a coarse grid: for each cell and channel, the 90th percentile of that
 * channel. Returns `cols * rows * 3` values, in cell order.
 */
function estimatePaper(rgba: Uint8ClampedArray, width: number, height: number, cell: number, cols: number, rows: number): Float32Array {
  const paper = new Float32Array(cols * rows * 3);
  const histogram = new Uint32Array(256 * 3);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      histogram.fill(0);
      const x1 = Math.min(width, (col + 1) * cell);
      const y1 = Math.min(height, (row + 1) * cell);
      for (let y = row * cell; y < y1; y++) {
        for (let x = col * cell; x < x1; x++) {
          const i = (y * width + x) * 4;
          histogram[rgba[i]]++;
          histogram[256 + rgba[i + 1]]++;
          histogram[512 + rgba[i + 2]]++;
        }
      }
      const count = (x1 - col * cell) * (y1 - row * cell);
      const target = Math.ceil(count * PAPER_PERCENTILE);
      for (let c = 0; c < 3; c++) {
        let seen = 0;
        let value = 255;
        for (let v = 0; v < 256; v++) {
          seen += histogram[c * 256 + v];
          if (seen >= target) {
            value = v;
            break;
          }
        }
        paper[(row * cols + col) * 3 + c] = value;
      }
    }
  }
  return paper;
}

/** Where `pos` (a pixel coordinate) falls between cell centres: the lower cell and the weight of the upper one. */
function cellAt(pos: number, cell: number, cells: number): { lo: number; hi: number; t: number } {
  const g = Math.min(cells - 1, Math.max(0, (pos + 0.5) / cell - 0.5));
  const lo = Math.floor(g);
  return { lo, hi: Math.min(cells - 1, lo + 1), t: g - lo };
}

/**
 * Makes the paper of a photographed signature transparent. The paper's colour is estimated per cell
 * of a coarse grid (the 90th percentile of brightness) and interpolated bilinearly, so uneven
 * lighting is followed. A pixel's alpha is a smoothstep of how much darker it is than the paper
 * around it (nothing below 8%, solid above 25%), and its colour is the ink's own: what the camera saw
 * minus the paper showing through. The result is cropped to the pixels with alpha above 24, plus a
 * margin of 4% of the longer side, clamped to the image. Null when there is no ink.
 */
export function removePaper(rgba: Uint8ClampedArray, width: number, height: number): Cleaned | null {
  if (width < 1 || height < 1 || rgba.length < width * height * 4) return null;
  const cell = Math.max(1, Math.ceil(Math.max(width, height) / GRID));
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const paper = estimatePaper(rgba, width, height, cell, cols, rows);

  const out = new Uint8ClampedArray(width * height * 4);
  const xs = Array.from({ length: width }, (_, x) => cellAt(x, cell, cols));
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const p = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const v = cellAt(y, cell, rows);
    for (let x = 0; x < width; x++) {
      const h = xs[x];
      for (let c = 0; c < 3; c++) {
        const top = paper[(v.lo * cols + h.lo) * 3 + c] * (1 - h.t) + paper[(v.lo * cols + h.hi) * 3 + c] * h.t;
        const bottom = paper[(v.hi * cols + h.lo) * 3 + c] * (1 - h.t) + paper[(v.hi * cols + h.hi) * 3 + c] * h.t;
        p[c] = top * (1 - v.t) + bottom * v.t;
      }
      const i = (y * width + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const paperLuma = 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const darkness = paperLuma > 1 ? 1 - luma / paperLuma : 0;
      const alpha = smoothstep(PAPER_BELOW, INK_ABOVE, darkness);
      if (alpha <= 0) continue;
      // Un-premultiply: what was seen is paper * (1 - alpha) + ink * alpha.
      out[i] = (r - p[0] * (1 - alpha)) / alpha;
      out[i + 1] = (g - p[1] * (1 - alpha)) / alpha;
      out[i + 2] = (b - p[2] * (1 - alpha)) / alpha;
      out[i + 3] = Math.round(alpha * 255);
      if (out[i + 3] > CROP_ALPHA) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;

  const margin = Math.round(MARGIN * Math.max(width, height));
  const x0 = Math.max(0, minX - margin);
  const y0 = Math.max(0, minY - margin);
  const x1 = Math.min(width - 1, maxX + margin);
  const y1 = Math.min(height - 1, maxY + margin);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * width + x0) * 4;
    data.set(out.subarray(from, from + w * 4), y * w * 4);
  }
  return { data, width: w, height: h };
}
