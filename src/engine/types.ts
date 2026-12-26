// SPDX-License-Identifier: AGPL-3.0-only
// Shared types between the engine worker and the UI.

/** Largest canvas iOS will draw (4096 x 4096). Bigger canvases render blank there. The engine never renders more. */
export const MAX_PIXELS = 16_777_216;

export type PageSize = { width: number; height: number }; // points, after /Rotate
export type XfaKind = 'none' | 'hybrid' | 'dynamic';
export type DocInfo = {
  pageCount: number;
  pages: PageSize[];
  wasEncrypted: boolean;   // needed a password to open
  restricted: boolean;     // opened without password but lacks edit permission
  signed: boolean;
  xfa: XfaKind;
  repaired: boolean;
};
/** One rendered page: RGBA samples, row by row, `width * height * 4` bytes. `scale` is the scale actually used. */
export type RenderedPage = { index: number; width: number; height: number; scale: number; data: Uint8ClampedArray };
export type OpenOutcome =
  | { status: 'ok'; info: DocInfo }
  | { status: 'needs-password' }
  | { status: 'unsupported'; reason: 'not-pdf' | 'xfa' };
