// SPDX-License-Identifier: AGPL-3.0-only
// Snapping added text to the lines of a flat form. Pure: the rules come from the engine (`pageRules`).
import type { Rule } from '../engine/types';

/** How near, in points, a text box has to be to a line to snap to it. */
export const SNAP = 6;

/** The rules a box whose left edge is at `x` can sit on: the left edge starts on the rule, not within its last 6 pt. */
function reachable(rules: Rule[], x: number): Rule[] {
  return rules.filter((r) => x >= r.x0 - SNAP && x <= r.x1 - SNAP);
}

/**
 * The baseline a text box placed by a click at (`x`, `y`) should take, or null. Only lines at or just below the click
 * count, so a click never snaps up to a line above it: a rule is a candidate when the click is in the line of text
 * above it (from a line height above its baseline) or at most 4 pt below it. The first line at or below the click
 * wins (the smallest `baseline - y`); only when none is, the nearest one up to 4 pt above. The first on a tie.
 */
export function snapPlacement(rules: Rule[], x: number, y: number, lineHeight: number): number | null {
  let best: Rule | null = null;
  for (const r of reachable(rules, x)) {
    if (y < r.baseline - lineHeight || y > r.baseline + PLACE_BELOW) continue;
    if (!best || below(r, y) < below(best, y)) best = r;
  }
  return best ? best.baseline : null;
}

/** How far below a line a click still takes it, in points. */
const PLACE_BELOW = 4;

/** Ranks a rule for a click at `y`: its distance below the click, and any rule above the click after every rule below. */
function below(r: Rule, y: number): number {
  const d = r.baseline - y;
  return d >= 0 ? d : 1e6 - d;
}

/** The baseline a dropped box (left edge `x`, first baseline `baseline`) should take: the nearest rule within `SNAP`, or null. */
export function snapDrop(rules: Rule[], x: number, baseline: number): number | null {
  let best: Rule | null = null;
  for (const r of reachable(rules, x)) {
    if (Math.abs(baseline - r.baseline) > SNAP) continue;
    if (!best || Math.abs(baseline - r.baseline) < Math.abs(baseline - best.baseline)) best = r;
  }
  return best ? best.baseline : null;
}
