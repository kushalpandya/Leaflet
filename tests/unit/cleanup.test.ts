// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { removePaper } from '../../src/images/cleanup';
import { SIGNATURE_PHOTO, isScribble, scribbleCentre, signaturePixels } from '../fixtures/make';

const { width, height } = SIGNATURE_PHOTO;

/** The scribble's bounds in the photo, from the recipe. */
function inkBounds() {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!isScribble(x, y)) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return { x0, y0, x1, y1 };
}

describe('removePaper', () => {
  const result = removePaper(signaturePixels(), width, height);
  const bounds = inkBounds();
  const margin = 24; // 4% of the longer side (600)
  const originX = Math.max(0, bounds.x0 - margin);
  const originY = Math.max(0, bounds.y0 - margin);

  it('crops to the scribble plus a margin of 4% of the longer side', () => {
    expect(result).not.toBeNull();
    expect(Math.abs(result!.width - (bounds.x1 - bounds.x0 + 1 + 2 * margin))).toBeLessThanOrEqual(2);
    expect(Math.abs(result!.height - (bounds.y1 - bounds.y0 + 1 + 2 * margin))).toBeLessThanOrEqual(2);
    expect(result!.data.length).toBe(result!.width * result!.height * 4);
  });

  it('makes the paper transparent, at the light and the dark end of its shading', () => {
    const { data, width: w, height: h } = result!;
    const nearInk = (x: number, y: number) => {
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (isScribble(x + dx, y + dy)) return true;
      return false;
    };
    let checked = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (nearInk(x + originX, y + originY)) continue;
        expect(data[(y * w + x) * 4 + 3]).toBeLessThan(10);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan((w * h) / 2);
  });

  it('finds no ink once the scribble is painted out', () => {
    const blank = signaturePixels();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!isScribble(x, y)) continue;
        const t = x / (width - 1);
        blank.set([Math.round(0xe8 + 23 * t), Math.round(0xe4 + 27 * t), Math.round(0xdc + 35 * t), 255], (y * width + x) * 4);
      }
    }
    expect(removePaper(blank, width, height)).toBeNull();
  });

  it('keeps the ink opaque and in its own colour', () => {
    const { data, width: w } = result!;
    for (let x = 220; x <= 380; x += 10) {
      const y = Math.round(scribbleCentre(x));
      const i = ((y - originY) * w + (x - originX)) * 4;
      expect(data[i + 3]).toBeGreaterThan(240);
      expect(Math.abs(data[i] - 0x1f)).toBeLessThanOrEqual(24);
      expect(Math.abs(data[i + 1] - 0x2a)).toBeLessThanOrEqual(24);
      expect(Math.abs(data[i + 2] - 0x5c)).toBeLessThanOrEqual(24);
    }
  });

  it('returns null for an image that is all paper', () => {
    const blank = new Uint8ClampedArray(width * height * 4).fill(250);
    expect(removePaper(blank, width, height)).toBeNull();
  });
});
