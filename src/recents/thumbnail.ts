// SPDX-License-Identifier: AGPL-3.0-only
// A small picture of a document's first page, for its entry in the recent documents list.
import type { EngineClient } from '../engine/client';
import type { PageSize, RenderedPage } from '../engine/types';

/** The thumbnail's longer side, in pixels. */
export const THUMBNAIL_SIZE = 160;

/**
 * Renders the open document's first page with its longer side THUMBNAIL_SIZE pixels and encodes
 * it as WebP, or PNG where the browser can't encode WebP. The render request is sent before this
 * returns its promise, so it is for the document open right now even if another opens meanwhile.
 * Form fields are drawn as the file draws them (`showFields`), with their original values.
 */
export async function makeThumbnail(engine: EngineClient, firstPage: PageSize): Promise<Blob> {
  const scale = THUMBNAIL_SIZE / Math.max(firstPage.width, firstPage.height, 1);
  const rendered = await engine.render(0, scale, undefined, true);
  return encodeThumbnail(rendered);
}

/** Encodes a rendered page (see `THUMBNAIL_SIZE`) as WebP, or PNG where the browser can't encode WebP. */
export async function encodeThumbnail({ width, height, data }: RenderedPage): Promise<Blob> {
  const image = new ImageData(new Uint8ClampedArray(data), width, height);
  // OffscreenCanvas.convertToBlob is missing on older Safari: a document canvas there.
  if (typeof OffscreenCanvas !== 'undefined' && 'convertToBlob' in OffscreenCanvas.prototype) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (context) {
      context.putImageData(image, 0, 0);
      try {
        // A browser that can't encode WebP gives PNG instead, as the canvas specification says.
        return await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas');
    context.putImageData(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Thumbnail encoding failed'))), 'image/webp', 0.8),
    );
  } finally {
    // Release the pixels now; iOS caps total canvas memory.
    canvas.width = 0;
    canvas.height = 0;
  }
}
