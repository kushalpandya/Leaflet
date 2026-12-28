// SPDX-License-Identifier: AGPL-3.0-only
// What a redaction or whiteout looks like on screen before it is saved: never opaque, so the page under it can
// still be read. Shared by the box and by the preview of a drag.
import type { RedactKind } from '../engine/types';

/** The inline style of a box of `kind` filled with `fill` (a Whiteout's fill is always white). */
export function redactLook(kind: RedactKind, fill: string): { background: string; border: string; 'box-shadow': string } {
  if (kind === 'whiteout') {
    return { background: 'rgb(255 255 255 / 0.85)', border: '1.5px dashed var(--on-page-muted)', 'box-shadow': 'none' };
  }
  return {
    background: `color-mix(in srgb, ${fill} 35%, transparent)`,
    border: `2px solid ${fill}`,
    'box-shadow': '0 0 0 1px rgb(255 255 255 / 0.9)',
  };
}
