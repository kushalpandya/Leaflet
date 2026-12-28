// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry and constants for text marks and drawings: the polygons a mark fills, shared by the
// overlay (an SVG path) and a save (path operators), and which objects blend with the page.
import { oriented, type Pt } from './ink';
import type { MarkupObject, PageObject } from './types';

/** The weights the pen and the highlighter offer, in points. A stored file may carry any weight from `THICKNESS_MIN` to `THICKNESS_MAX`. */
export const PEN_THICKNESSES = [1, 2, 3, 5, 8] as const;
export const HIGHLIGHTER_THICKNESSES = [6, 9, 12, 18, 24] as const;
/** The highlighter's and a highlight's colours: yellow (the default), green, pink, blue, orange. */
export const HIGHLIGHT_COLOURS = ['#FFE45C', '#A8E6A1', '#FFB3D9', '#9FD3FF', '#FFC27A'] as const;
/** The most quads (marked lines) one mark may have. */
export const MARKUP_QUADS_MAX = 1000;

/** An underline's centre, and a strike-out's, as a fraction of the quad's height up from its bottom edge. */
const UNDERLINE_AT = 0.15;
const STRIKEOUT_AT = 0.4;

/**
 * What a mark fills, in view space, every polygon wound the same way so nonzero fill unions them.
 * A highlight fills each quad (MuPDF's upper left, upper right, lower left, lower right). An
 * underline or strike-out fills a band along each quad: its centre line runs from the left edge to
 * the right edge at `UNDERLINE_AT` or `STRIKEOUT_AT` of the quad's height up from its bottom edge,
 * `max(0.5, 0.05 * height)` thick, so it follows a quad MuPDF turned a quarter or more.
 */
export function markupPolygons(o: Pick<MarkupObject, 'kind' | 'quads'>): Pt[][] {
  return o.quads.map(([ulx, uly, urx, ury, llx, lly, lrx, lry]) => {
    if (o.kind === 'highlight') {
      return oriented([[ulx, uly], [urx, ury], [lrx, lry], [llx, lly]]);
    }
    const f = o.kind === 'underline' ? UNDERLINE_AT : STRIKEOUT_AT;
    const up = [ulx - llx, uly - lly];
    const height = Math.hypot(up[0], up[1]);
    const [ux, uy] = height === 0 ? [0, -1] : [up[0] / height, up[1] / height];
    const t = Math.max(0.5, 0.05 * height);
    const [ax, ay] = [llx + up[0] * f, lly + up[1] * f];
    const [bx, by] = [lrx + (urx - lrx) * f, lry + (ury - lry) * f];
    const h = t / 2;
    return oriented([
      [ax + ux * h, ay + uy * h],
      [bx + ux * h, by + uy * h],
      [bx - ux * h, by - uy * h],
      [ax - ux * h, ay - uy * h],
    ]);
  });
}

/** True for what is drawn with the Multiply blend mode: a highlight and a highlighter's strokes. */
export function blends(o: PageObject): boolean {
  return (o.type === 'markup' && o.kind === 'highlight') || (o.type === 'pen' && o.highlighter);
}
