// SPDX-License-Identifier: AGPL-3.0-only
// Pure geometry and constants for text marks and drawings: the polygons a mark fills, shared by the
// overlay (an SVG path) and a save (path operators), and which objects blend with the page.
import { oriented, type Pt } from './ink';
import type { MarkupObject, PageObject, PageText, Quad } from './types';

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

/** How far from a character's box a click still counts as on it, in points. */
const WORD_TOLERANCE = 2;

type Point = { x: number; y: number };
/** One character of a page's text: its line, its place in the line, its glyph and the bounds of its quad. */
type Glyph = { line: number; at: number; char: string; x0: number; y0: number; x1: number; y1: number };

/** A page's glyphs by its `PageText` (never changed once read), so a drag's preview doesn't rebuild them on every move. */
const glyphCache = new WeakMap<PageText, Glyph[]>();

/** Every character in reading order (lines in order, each left to right as MuPDF gave it). */
function glyphs(text: PageText): Glyph[] {
  const cached = glyphCache.get(text);
  if (cached) return cached;
  const all: Glyph[] = [];
  text.lines.forEach((line, l) => {
    line.chars.forEach((char, at) => {
      const q = line.quads.slice(at * 8, at * 8 + 8);
      const xs = [q[0], q[2], q[4], q[6]];
      const ys = [q[1], q[3], q[5], q[7]];
      all.push({ line: l, at, char, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    });
  });
  glyphCache.set(text, all);
  return all;
}

/** How far `p` is from the glyph's bounds: 0 inside them. */
const distanceTo = (g: Glyph, p: Point): number => Math.hypot(Math.max(g.x0 - p.x, 0, p.x - g.x1), Math.max(g.y0 - p.y, 0, p.y - g.y1));

const isSpace = (char: string): boolean => /^\s*$/.test(char);

/** The quad covering characters `a` to `b` (inclusive indexes into `line`'s characters): upper left of `a`, upper right of `b`, lower left of `a`, lower right of `b`. */
function spanQuad(line: PageText['lines'][number], a: number, b: number): Quad {
  const first = line.quads.slice(a * 8, a * 8 + 8);
  const last = line.quads.slice(b * 8, b * 8 + 8);
  return [first[0], first[1], last[2], last[3], first[4], first[5], last[6], last[7]];
}

/**
 * The quads a drag from `from` to `to` marks: characters are numbered in reading order, each end is
 * the character nearest its point (a point inside a character's box is at distance 0), and every
 * character from the lower number to the higher is selected. Per line, the selected characters with
 * white space trimmed off both ends give one quad (a line with nothing left gives none); at most
 * `MARKUP_QUADS_MAX`, the rest of the lines dropped. A page with no characters gives none.
 */
export function selectQuads(text: PageText, from: Point, to: Point): Quad[] {
  const all = glyphs(text);
  if (all.length === 0) return [];
  const nearest = (p: Point): number => {
    let best = 0;
    let bestDistance = Infinity;
    all.forEach((g, i) => {
      const d = distanceTo(g, p);
      if (d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    });
    return best;
  };
  const a = nearest(from);
  const b = nearest(to);
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const quads: Quad[] = [];
  for (let l = all[lo].line; l <= all[hi].line && quads.length < MARKUP_QUADS_MAX; l++) {
    const line = text.lines[l];
    let first = l === all[lo].line ? all[lo].at : 0;
    let last = l === all[hi].line ? all[hi].at : line.chars.length - 1;
    while (first <= last && isSpace(line.chars[first])) first++;
    while (last >= first && isSpace(line.chars[last])) last--;
    if (first <= last) quads.push(spanQuad(line, first, last));
  }
  return quads;
}

/**
 * The word at `at`, as one quad: the character whose box contains the point (within
 * `WORD_TOLERANCE` points; the closest when several do) widened to the run of non-white-space
 * characters around it on its line. None when the character hit is white space or nothing is hit.
 */
export function wordQuads(text: PageText, at: Point): Quad[] {
  let hit: Glyph | null = null;
  let hitDistance = Infinity;
  for (const g of glyphs(text)) {
    const d = distanceTo(g, at);
    if (d > WORD_TOLERANCE) continue;
    // The box's own distance first; between equals the nearer centre.
    const score = d * 1e6 + Math.hypot((g.x0 + g.x1) / 2 - at.x, (g.y0 + g.y1) / 2 - at.y);
    if (score < hitDistance) {
      hit = g;
      hitDistance = score;
    }
  }
  if (!hit || isSpace(hit.char)) return [];
  const line = text.lines[hit.line];
  let first = hit.at;
  let last = hit.at;
  while (first > 0 && !isSpace(line.chars[first - 1])) first--;
  while (last < line.chars.length - 1 && !isSpace(line.chars[last + 1])) last++;
  return [spanQuad(line, first, last)];
}
