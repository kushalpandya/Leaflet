// SPDX-License-Identifier: AGPL-3.0-only
// The lines of a flat form: where a person would write. Worker side: everything MuPDF made lives only for the
// call, and the UI thread snaps text to what this returns (see `snapPlacement`).
import { Device, Matrix, type Matrix as MatrixType, type Path, type PDFDocument } from 'mupdf';
import type { Rule } from './types';

/** A rule is at least this long (pt) ... */
export const RULE_MIN_LENGTH = 36;
/** ... and at most this thick (pt). */
export const RULE_MAX_THICKNESS = 3;
/** A segment this far off level (pt) is still level. */
const LEVEL = 0.5;
/** Consecutive underscores that make a rule. */
const UNDERSCORES_MIN = 3;
/** Where text sits above the top edge of a drawn rule (pt). */
const ABOVE = 2;
/** The most rules a page gives. */
export const RULES_MAX = 2000;
/** The most candidates read from a page's drawing before merging, so a hostile page stays cheap. */
const CANDIDATES_MAX = 20000;

type Point = [number, number];

/** Destroys every object, even when one of the destroys throws. */
function release(...objects: { destroy(): void }[]): void {
  let failed: unknown = null;
  for (const o of objects) {
    try {
      o.destroy();
    } catch (e) {
      failed ??= e;
    }
  }
  if (failed !== null) throw failed;
}

function through(ctm: MatrixType, x: number, y: number): Point {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

/** A path's straight segments in view space, one per `lineTo` (and per `closePath` back to the start). */
function segments(path: Path, ctm: MatrixType): [Point, Point][] {
  const out: [Point, Point][] = [];
  let start: Point | null = null;
  let at: Point | null = null;
  path.walk({
    moveTo(x, y) {
      start = at = through(ctm, x, y);
    },
    lineTo(x, y) {
      const to = through(ctm, x, y);
      if (at) out.push([at, to]);
      at = to;
    },
    curveTo(_x1, _y1, _x2, _y2, x, y) {
      at = through(ctm, x, y);
    },
    closePath() {
      if (at && start) out.push([at, start]);
      at = start;
    },
  });
  return out;
}

/** The closed subpaths of a path that are axis-aligned rectangles, as view-space bounds `[x0, y0, x1, y1]`. */
function rectangles(path: Path, ctm: MatrixType): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  let points: Point[] = [];
  let open = false;
  const finish = (closed: boolean): void => {
    if (open && closed) {
      // A fifth point back on the first is the same rectangle.
      const pts = points.length === 5 && points[4][0] === points[0][0] && points[4][1] === points[0][1] ? points.slice(0, 4) : points;
      if (pts.length === 4) {
        const xs = [...new Set(pts.map((p) => Math.round(p[0] * 1000)))];
        const ys = [...new Set(pts.map((p) => Math.round(p[1] * 1000)))];
        if (xs.length === 2 && ys.length === 2) {
          out.push([Math.min(...xs) / 1000, Math.min(...ys) / 1000, Math.max(...xs) / 1000, Math.max(...ys) / 1000]);
        }
      }
    }
    points = [];
    open = false;
  };
  path.walk({
    moveTo(x, y) {
      finish(false);
      points = [through(ctm, x, y)];
      open = true;
    },
    lineTo(x, y) {
      if (open) points.push(through(ctm, x, y));
    },
    curveTo() {
      open = false;
    },
    closePath() {
      finish(true);
    },
  });
  return out;
}

/**
 * Joins rules whose baselines are within `LEVEL` and whose spans overlap, into their union span (at the
 * smallest baseline of the rules joined). Sorted once by baseline, the candidates fall into bands: a band
 * starts at a rule and holds every following rule within `LEVEL` of its baseline. Each band is swept once from
 * left to right, a rule joining the last one kept when it overlaps it, so the work is a sort and a pass, however
 * many rules there are. Gives the rules by baseline, then left edge.
 */
export function merge(rules: Rule[]): Rule[] {
  const sorted = [...rules].sort((a, b) => a.baseline - b.baseline);
  const kept: Rule[] = [];
  for (let start = 0; start < sorted.length; ) {
    let end = start + 1;
    while (end < sorted.length && sorted[end].baseline - sorted[start].baseline <= LEVEL) end++;
    const band = sorted.slice(start, end).sort((a, b) => a.x0 - b.x0);
    let last: Rule | null = null;
    for (const rule of band) {
      if (last && rule.x0 <= last.x1) {
        last.x1 = Math.max(last.x1, rule.x1);
        last.baseline = Math.min(last.baseline, rule.baseline);
      } else {
        last = { ...rule };
        kept.push(last);
      }
    }
    start = end;
  }
  return kept.sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
}

/**
 * The lines on page `index` (0-based) a person would write on, in view space: straight level strokes and
 * thin level filled rectangles from the page's own drawing (no annotations or widgets), and runs of three or
 * more underscores in its text. `baseline` is where a line of text goes to sit on the rule. At most `RULES_MAX`.
 * The device, the structured text and the page are destroyed before returning.
 */
export function pageRules(doc: PDFDocument, index: number): Rule[] {
  const page = doc.loadPage(index);
  let device: Device | null = null;
  let stext: ReturnType<typeof page.toStructuredText> | null = null;
  try {
    const found: Rule[] = [];
    const add = (rule: Rule): void => {
      if (found.length < CANDIDATES_MAX && Number.isFinite(rule.x0 + rule.x1 + rule.baseline)) found.push(rule);
    };
    device = new Device({
      // MuPDF's binding hands each callback owned copies of its path, stroke state and colour space: they are
      // destroyed here, however the callback returns.
      strokePath(path, stroke, ctm, colorspace) {
        try {
          if (found.length >= CANDIDATES_MAX) return;
          const width = stroke.getLineWidth() * Math.hypot(ctm[2], ctm[3]);
          if (!(width <= RULE_MAX_THICKNESS)) return;
          for (const [[x0, y0], [x1, y1]] of segments(path, ctm)) {
            if (Math.abs(y1 - y0) > LEVEL || Math.abs(x1 - x0) < RULE_MIN_LENGTH) continue;
            add({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), baseline: (y0 + y1) / 2 - width / 2 - ABOVE });
          }
        } finally {
          release(path, stroke, colorspace);
        }
      },
      fillPath(path, _evenOdd, ctm, colorspace) {
        try {
          if (found.length >= CANDIDATES_MAX) return;
          for (const [x0, y0, x1, y1] of rectangles(path, ctm)) {
            if (y1 - y0 > RULE_MAX_THICKNESS || x1 - x0 < RULE_MIN_LENGTH) continue;
            add({ x0, x1, baseline: y0 - ABOVE });
          }
        } finally {
          release(path, colorspace);
        }
      },
    });
    page.runPageContents(device, Matrix.identity);

    stext = page.toStructuredText('preserve-whitespace');
    let run: { x0: number; x1: number; baseline: number; count: number } | null = null;
    const end = (): void => {
      if (run && run.count >= UNDERSCORES_MIN) add({ x0: run.x0, x1: run.x1, baseline: run.baseline });
      run = null;
    };
    stext.walk({
      beginLine: end,
      endLine: end,
      onChar(c, origin, _font, _size, quad) {
        if (c !== '_') return end();
        if (run) {
          run.x1 = quad[6];
          run.count++;
        } else {
          run = { x0: quad[0], x1: quad[6], baseline: origin[1], count: 1 };
        }
      },
    });
    return merge(found).slice(0, RULES_MAX);
  } finally {
    // Each step runs even when an earlier one throws.
    try {
      device?.close();
    } finally {
      try {
        device?.destroy();
      } finally {
        try {
          stext?.destroy();
        } finally {
          page.destroy();
        }
      }
    }
  }
}
