// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { watchPixelRatio, type PixelRatioWindow } from '../../src/viewer/pixelratio';

/** A window whose ratio can change; each media query it hands out fires once when the ratio stops matching it. */
function fakeWindow(ratio: number) {
  const queries: { query: string; listeners: Set<() => void> }[] = [];
  const win: PixelRatioWindow & { move(to: number): void } = {
    devicePixelRatio: ratio,
    matchMedia(query) {
      const entry = { query, listeners: new Set<() => void>() };
      queries.push(entry);
      return {
        addEventListener: (_type, fn) => entry.listeners.add(fn),
        removeEventListener: (_type, fn) => entry.listeners.delete(fn),
      };
    },
    move(to) {
      const stale = queries.filter((q) => q.query === `(resolution: ${win.devicePixelRatio}dppx)`);
      win.devicePixelRatio = to;
      for (const q of stale) for (const fn of [...q.listeners]) fn();
    },
  };
  return { win, queries };
}

test('reports each change and re-arms the query for the new ratio', () => {
  const { win, queries } = fakeWindow(1);
  const seen: number[] = [];
  watchPixelRatio(win, (r) => seen.push(r));
  expect(queries.map((q) => q.query)).toEqual(['(resolution: 1dppx)']);
  win.move(2);
  expect(seen).toEqual([2]);
  expect(queries.at(-1)?.query).toBe('(resolution: 2dppx)');
  win.move(1.5);
  win.move(1);
  expect(seen).toEqual([2, 1.5, 1]);
  // Only the latest query is still listened to.
  expect(queries.filter((q) => q.listeners.size > 0)).toHaveLength(1);
});

test('stops listening once stopped', () => {
  const { win, queries } = fakeWindow(2);
  const seen: number[] = [];
  const stop = watchPixelRatio(win, (r) => seen.push(r));
  stop();
  win.move(1);
  expect(seen).toEqual([]);
  expect(queries.every((q) => q.listeners.size === 0)).toBe(true);
});
