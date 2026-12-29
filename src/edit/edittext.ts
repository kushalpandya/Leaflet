// SPDX-License-Identifier: AGPL-3.0-only
// What Edit text decides without the DOM or the engine: which run a point picks, where an edited line must sit so its
// anchor edge stays put as its width changes, whether it still says what the page did, whether it grew into other text,
// and where a click puts the caret. Pure, so each is tested on its own.
import { textLayout } from '../engine/objects';
import type { CommentObject, TextObject, TextRun } from '../engine/types';
import { inputText, layoutText, type Layout } from '../text/layout';

/** How far past a run's box a click still picks it, in points. */
const HIT_PAD = 1;
/** How far an edited line must reach into another run's box, in points, to count as overlapping it. */
const OVERLAP_MIN = 0.5;
/** Moves under this (the run's key keeps two decimals) are not moves. */
const SAME = 0.01;

/** The run whose box, padded by `HIT_PAD`, contains `x, y`; the smallest box where several do (the first of equals); else null. */
export function runAt(runs: readonly TextRun[], x: number, y: number): TextRun | null {
  let best: TextRun | null = null;
  let area = Infinity;
  for (const run of runs) {
    const [x0, y0, x1, y1] = run.box;
    if (x < x0 - HIT_PAD || x > x1 + HIT_PAD || y < y0 - HIT_PAD || y > y1 + HIT_PAD) continue;
    const size = (x1 - x0) * (y1 - y0);
    if (size < area) {
      best = run;
      area = size;
    }
  }
  return best;
}

/** The text a source line lays out: new lines read as spaces (one code unit each, so offsets still index into `text`). */
const flatText = (text: string): string => text.replace(/[\r\n]/g, ' ');

/**
 * The width of the first `n` UTF-16 units of `obj`'s text laid out as `layout` is (its font after fallback, size and
 * metrics), in points: what a caret or a decimal separator that far into the line is offset by. For a stand-in layout.
 */
export function prefixWidth(obj: TextObject, layout: Layout, n: number): number {
  return layoutText(flatText(obj.text).slice(0, n), { ...obj.style, font: layout.font, underline: false, align: 'left' }, null).width;
}

/** The offset of the last separator `obj`'s source names, from the line's start, or null (none named, or none in the text). */
function pointOffset(obj: TextObject, layout: Layout): number | null {
  const point = obj.source?.point;
  if (!point) return null;
  if (layout.embedded) {
    for (let i = layout.embedded.glyphs.length - 1; i >= 0; i--) if (layout.embedded.glyphs[i].ch === point) return layout.embedded.glyphs[i].x;
    return null;
  }
  const at = flatText(obj.text).lastIndexOf(point);
  return at < 0 ? null : prefixWidth(obj, layout, at);
}

/**
 * Where `after` (the same line with new text, size or style) must be so the edge its source anchors it by stays where
 * `before` had it: `left` keeps `x`, `right` the right edge, `center` the middle, `decimal` the last separator's origin.
 * A decimal line where either text has no separator keeps its right edge instead. Text boxes with no source keep `x`.
 */
export function anchoredX(before: TextObject, after: TextObject): number {
  const anchor = before.source?.anchor ?? 'left';
  if (anchor === 'left') return before.x;
  const a = textLayout(before);
  const b = textLayout(after);
  if (anchor === 'right') return before.x + a.width - b.width;
  if (anchor === 'center') return before.x + (a.width - b.width) / 2;
  const pa = pointOffset(before, a);
  const pb = pointOffset(after, b);
  if (pa === null || pb === null) return before.x + a.width - b.width;
  return before.x + pa - pb;
}

/** What an edit started from: where the line stood (`x`, the top `y`), its size and colour. Kept in memory while the document is open. */
export type Origin = { x: number; y: number; size: number; color: string };

/** The `Origin` of the edited line `editedTextObject` makes for `run`. */
export function originOf(run: TextRun): Origin {
  return { x: run.x, y: run.baseline - run.ascent * run.size, size: run.size, color: run.color };
}

/**
 * True when `obj` still says what the page did: the source's own text, and the origin's position, size and colour (within
 * a hundredth of a point). Such an edit changes nothing, so leaving it removes it. False for an empty line (it removes
 * the original on purpose), a box with no source, and when the origin isn't known (a line read back from storage): then
 * the edit stays, and Restore original removes it.
 */
export function isUnchanged(obj: TextObject, origin: Origin | null): boolean {
  const source = obj.source;
  // The model keeps text composed (NFC, tabs as spaces), so a source text that isn't is compared as stored.
  if (!source || !origin || obj.text === '' || obj.text !== inputText(source.text)) return false;
  return (
    obj.color === origin.color &&
    Math.abs(obj.style.size - origin.size) < SAME &&
    Math.abs(obj.x - origin.x) < SAME &&
    Math.abs(obj.y - origin.y) < SAME
  );
}

/** Where edited line `obj` started: `known` (made in this tab) or, for a line read back from storage, from its run in `runs` by key; else null. */
export function originFor(obj: TextObject, known: ReadonlyMap<string, Origin>, runs: readonly TextRun[] | null | undefined): Origin | null {
  const origin = known.get(obj.id);
  if (origin) return origin;
  const run = obj.source && runs?.find((r) => r.key === obj.source!.key);
  return run ? originOf(run) : null;
}

/**
 * Whether ending typing in `obj` takes it away: a text box or comment left empty (white space only), and an edited line
 * that still says what the page did. An edited line left empty is kept (it deletes the original). Shared by Escape and
 * clicking away (`endEditing`) and by a two-tab handover (the session), so they never disagree.
 */
export function removeOnLeave(obj: TextObject | CommentObject, origin: Origin | null): boolean {
  if (obj.type === 'text' && obj.source) return isUnchanged(obj, origin);
  return obj.text.trim() === '';
}

type Rect = [number, number, number, number];

/** True when `a` and `b` overlap by more than `OVERLAP_MIN` in both directions. */
function reaches(a: Rect, b: Rect): boolean {
  return Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > OVERLAP_MIN && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > OVERLAP_MIN;
}

/**
 * Whether the edited line `obj` (laid out as `layout`) has grown into other text: its box (`x` to `x + width`, `y` to
 * `y + lineHeight`) reaches past its source's box and there overlaps, by more than 0.5 pt each way, the box of a run on
 * its page. Runs whose key is in `editedKeys` (the sources of the page's edited lines, this one included: their
 * original text is masked) don't count. Only what the line added beyond its original box is tested, so a neighbour
 * that was already touching the original box (tightly set lines) doesn't flag a line that grew the other way.
 */
export function overlapsOthers(obj: TextObject, layout: Layout, runs: readonly TextRun[], editedKeys: ReadonlySet<string>): boolean {
  const source = obj.source;
  if (!source || obj.text.trim() === '') return false;
  const own: Rect = source.box;
  const box: Rect = [obj.x, obj.y, obj.x + layout.width, obj.y + layout.lineHeight];
  // The line's box less its source's: up to four rectangles (above, below, and left and right of the source's rows).
  const parts: Rect[] = [];
  const top = Math.min(box[3], own[1]);
  if (box[1] < top) parts.push([box[0], box[1], box[2], top]);
  const bottom = Math.max(box[1], own[3]);
  if (bottom < box[3]) parts.push([box[0], bottom, box[2], box[3]]);
  const y0 = Math.max(box[1], own[1]);
  const y1 = Math.min(box[3], own[3]);
  if (y0 < y1) {
    const left = Math.min(box[2], own[0]);
    if (box[0] < left) parts.push([box[0], y0, left, y1]);
    const right = Math.max(box[0], own[2]);
    if (right < box[2]) parts.push([right, y0, box[2], y1]);
  }
  if (parts.length === 0) return false;
  return runs.some((run) => !editedKeys.has(run.key) && parts.some((part) => reaches(part, run.box)));
}

/**
 * The index (UTF-16, into the line's text) of the character boundary nearest `x` points from the line's start. A line drawn
 * in an embedded font knows its glyphs' positions; for a stand-in line `prefix(n)` must give the width of the first `n`
 * code units (see `prefixWidth`), and without it the caret goes to the end.
 */
export function caretIndex(layout: Layout, x: number, prefix?: (n: number) => number): number {
  const embedded = layout.embedded;
  const text = layout.lines[0]?.text ?? '';
  if (embedded) {
    const glyphs = embedded.glyphs;
    let best = 0;
    let bestDistance = Math.abs(x);
    let offset = 0;
    for (let i = 0; i < glyphs.length; i++) {
      offset += glyphs[i].ch.length;
      const edge = i + 1 < glyphs.length ? glyphs[i + 1].x : layout.width;
      const distance = Math.abs(x - edge);
      if (distance < bestDistance) {
        best = offset;
        bestDistance = distance;
      }
    }
    return best;
  }
  if (!prefix) return text.length;
  let best = 0;
  let bestDistance = Math.abs(x);
  for (let n = 1; n <= text.length; n++) {
    const distance = Math.abs(x - prefix(n));
    if (distance < bestDistance) {
      best = n;
      bestDistance = distance;
    }
  }
  return best;
}

export type SubstituteReason = { kind: 'some'; letters: string[] } | { kind: 'all' } | null;

/**
 * Why an edited line uses a bundled stand-in rather than only the page's own fonts, for the format bar's note:
 * `{ kind: 'some', letters }` when some characters are borrowed (the distinct letters, in order of first use),
 * `{ kind: 'all' }` when no character comes from the page's fonts though the file had one (none could be used, or none
 * has anything typed). Null while the page's fonts draw every letter, for a font the file never had (every viewer draws
 * a stand-in then, so it is no substitution) and for a blank line.
 */
export function substituteReason(obj: TextObject, layout: Layout): SubstituteReason {
  const source = obj.source;
  if (!source || obj.text.trim() === '') return null;
  if (layout.embedded) {
    const letters = [...new Set(layout.embedded.glyphs.filter((g) => g.font === -1).map((g) => g.ch))];
    return letters.length > 0 ? { kind: 'some', letters } : null;
  }
  return source.standIn ? null : { kind: 'all' };
}
