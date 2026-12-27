// SPDX-License-Identifier: AGPL-3.0-only
// Shared types between the engine worker and the UI.
import type { TextStyle } from '../text/layout';

/** Largest canvas iOS will draw (4096 x 4096). Bigger canvases render blank there. The engine never renders more. */
export const MAX_PIXELS = 16_777_216;

/**
 * A page as shown: `width` and `height` in points after /Rotate. `rotate` is the page's rotation,
 * `box` the shown page box (the crop box) in PDF user space, `[x0, y0, x1, y1]`.
 */
export type PageSize = { width: number; height: number; rotate: 0 | 90 | 180 | 270; box: [number, number, number, number] };
/** A page Leaflet saved boxes into earlier and can take them back out of: its objects, `page` set. */
export type RestorablePage = { page: number; objects: PageObject[] };
export type XfaKind = 'none' | 'hybrid' | 'dynamic';
export type DocInfo = {
  pageCount: number;
  pages: PageSize[];
  wasEncrypted: boolean;   // needed a password to open
  restricted: boolean;     // opened without password but lacks edit permission
  signed: boolean;
  xfa: XfaKind;
  repaired: boolean;
  restorable: RestorablePage[]; // pages whose boxes Leaflet drew and saved earlier and can bring back; empty when none
};
/** One rendered page: RGBA samples, row by row, `width * height * 4` bytes. `scale` is the scale actually used. */
export type RenderedPage = { index: number; width: number; height: number; scale: number; data: Uint8ClampedArray };
export type OpenOutcome =
  | { status: 'ok'; info: DocInfo }
  | { status: 'needs-password' }
  | { status: 'unsupported'; reason: 'not-pdf' | 'xfa' };

/**
 * A text box added by the user. `x, y` is its top-left in page view space: points from the top-left
 * of the page as shown (after rotation), y down. `width` null means the box grows with its text.
 * `color` is `#RRGGBB`. `page` is 0-based.
 */
export type TextObject = {
  id: string;
  type: 'text';
  page: number;
  x: number;
  y: number;
  width: number | null;
  text: string;
  style: TextStyle;
  color: string;
};
/** Anything Leaflet draws into a page on save. Later tools extend the union. */
export type PageObject = TextObject;
