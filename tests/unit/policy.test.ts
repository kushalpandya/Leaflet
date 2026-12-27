// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import {
  MAX_RECENTS,
  MAX_SIGNATURES,
  SWEEP_GRACE_MS,
  fitsAfter,
  imagesInUse,
  imagesToSweep,
  oldEnoughToSweep,
  pickEvictions,
  signaturesToDrop,
  writeThenEvict,
  type RememberedSignature,
} from '../../src/recents/policy';
import type { PageObject } from '../../src/engine/types';

const e = (id: string, openedAt: number, size = 1) => ({ id, openedAt, size });

test('keeps at most five, oldest out first', () => {
  expect(MAX_RECENTS).toBe(5);
  const five = [e('a', 5), e('b', 1), e('c', 4), e('d', 2), e('e', 3)];
  expect(pickEvictions(five, 1, null)).toEqual(['b']);
  expect(pickEvictions(five.slice(0, 4), 1, null)).toEqual([]);
});

test('frees space oldest first when the quota is tight', () => {
  const two = [e('a', 2, 40), e('b', 1, 40)];
  expect(pickEvictions(two, 30, { usage: 80, quota: 100 })).toEqual(['b', 'a']);
  expect(pickEvictions(two, 10, { usage: 80, quota: 100 })).toEqual(['b']);
});

test('never evicts more than every entry, and says when even that is not enough', () => {
  const two = [e('a', 2, 10), e('b', 1, 10)];
  const estimate = { usage: 20, quota: 100 };
  expect(pickEvictions(two, 500, estimate)).toEqual(['b', 'a']);
  expect(fitsAfter(two, ['b', 'a'], 500, estimate)).toBe(false);
  expect(fitsAfter(two, [], 10, estimate)).toBe(true);
  expect(fitsAfter(two, [], 10, null)).toBe(true);
});

test('entries with unsaved edits are never evicted, even past the cap', () => {
  const u = (id: string, openedAt: number, size = 1) => ({ id, openedAt, size, unsaved: true });
  // The oldest is unsaved, so the next oldest clean one goes instead.
  const five = [e('a', 5), u('b', 1), e('c', 4), e('d', 2), e('e', 3)];
  expect(pickEvictions(five, 1, null)).toEqual(['d']);
  // Only unsaved ones left to evict: the cap is exceeded instead.
  const dirty = [u('a', 1), u('b', 2), u('c', 3), u('d', 4), u('e', 5)];
  expect(pickEvictions(dirty, 1, null)).toEqual([]);
});

test('space that only evicting unsaved entries would free means the new document does not fit', () => {
  const two = [{ id: 'a', openedAt: 2, size: 40 }, { id: 'b', openedAt: 1, size: 40, unsaved: true }];
  const estimate = { usage: 80, quota: 100 };
  // Evicting the clean one is not enough; the unsaved one stays.
  expect(pickEvictions(two, 30, estimate)).toEqual(['a']);
  expect(fitsAfter(two, ['a'], 30, estimate)).toBe(false);
  expect(pickEvictions(two, 1, estimate)).toEqual(['a']);
  expect(fitsAfter(two, ['a'], 1, estimate)).toBe(true);
});

test('the sweep leaves anything written within the grace period', () => {
  const now = 1_000_000;
  expect(SWEEP_GRACE_MS).toBeGreaterThanOrEqual(60_000);
  expect(oldEnoughToSweep(now - SWEEP_GRACE_MS - 1, now)).toBe(true);
  expect(oldEnoughToSweep(now - 1000, now)).toBe(false);
  // No time known (stored before times were recorded): old.
  expect(oldEnoughToSweep(null, now)).toBe(true);
});

/** Fake storage steps: `writes` lists what each write attempt does, in order. */
function fakeSteps(writes: ('ok' | 'quota' | 'broken')[]) {
  const log: string[] = [];
  const quota = new Error('quota');
  const broken = new Error('broken');
  let attempt = 0;
  return {
    log,
    steps: {
      write: async () => {
        const outcome = writes[attempt++] ?? 'ok';
        log.push(`write:${outcome}`);
        if (outcome === 'quota') throw quota;
        if (outcome === 'broken') throw broken;
      },
      discard: async () => void log.push('discard'),
      evict: async (id: string) => void log.push(`evict:${id}`),
      isQuota: (err: unknown) => err === quota,
    },
  };
}

test('writes the new document before evicting the old ones', async () => {
  const { log, steps } = fakeSteps(['ok']);
  expect(await writeThenEvict(['b', 'a'], steps)).toBe('stored');
  expect(log).toEqual(['write:ok', 'evict:b', 'evict:a']);
});

test('out of space while writing, evicts and tries once more', async () => {
  const { log, steps } = fakeSteps(['quota', 'ok']);
  expect(await writeThenEvict(['b'], steps)).toBe('stored');
  expect(log).toEqual(['write:quota', 'discard', 'evict:b', 'write:ok']);
});

test('still out of space after evicting is full', async () => {
  const { log, steps } = fakeSteps(['quota', 'quota']);
  expect(await writeThenEvict(['b'], steps)).toBe('full');
  expect(log).toEqual(['write:quota', 'discard', 'evict:b', 'write:quota', 'discard']);
});

test('out of space with nothing to evict is full without a retry', async () => {
  const { log, steps } = fakeSteps(['quota']);
  expect(await writeThenEvict([], steps)).toBe('full');
  expect(log).toEqual(['write:quota', 'discard']);
});

test('a write failing for another reason evicts nothing', async () => {
  const { log, steps } = fakeSteps(['broken']);
  expect(await writeThenEvict(['b', 'a'], steps)).toBe('failed');
  expect(log).toEqual(['write:broken', 'discard']);
});

test('a retry failing for another reason is failed', async () => {
  const { log, steps } = fakeSteps(['quota', 'broken']);
  expect(await writeThenEvict(['b'], steps)).toBe('failed');
  expect(log).toEqual(['write:quota', 'discard', 'evict:b', 'write:broken', 'discard']);
});

test('four remembered signatures drop the oldest, three drop none', () => {
  expect(MAX_SIGNATURES).toBe(3);
  const rows = [
    { id: 'c', at: 30 },
    { id: 'a', at: 10 },
    { id: 'd', at: 40 },
    { id: 'b', at: 20 },
  ];
  expect(signaturesToDrop(rows)).toEqual(['a']);
  expect(signaturesToDrop(rows.slice(0, 3))).toEqual([]);
  expect(signaturesToDrop([])).toEqual([]);
});

const hashOf = (c: string) => c.repeat(64);
const item = { page: 0, x: 0, y: 0, width: 50, height: 50, rotation: 0 };

test('images in use come from image objects and image signatures only', () => {
  const objects: PageObject[][] = [
    [
      { id: 'i1', type: 'image', ...item, image: hashOf('a'), signature: false },
      { id: 'k1', type: 'ink', ...item, color: '#2A1E17', strokes: [{ points: [[0.5, 0.5, 0.5]] }] },
    ],
    [
      { id: 'i2', type: 'image', ...item, image: hashOf('b'), signature: true },
      { id: 'i3', type: 'image', ...item, image: hashOf('a'), signature: false },
    ],
  ];
  const signatures: RememberedSignature[] = [
    { id: 's1', kind: 'image', image: hashOf('c'), aspect: 2, at: 1 },
    { id: 's2', kind: 'ink', strokes: [{ points: [[0.1, 0.1, 0.5]] }], aspect: 3, at: 2 },
  ];
  expect([...imagesInUse(objects, signatures)].sort()).toEqual([hashOf('a'), hashOf('b'), hashOf('c')]);
  expect(imagesInUse([], []).size).toBe(0);
});

test('only old images that nothing uses are swept', () => {
  const now = 10 * SWEEP_GRACE_MS;
  const rows = [
    { hash: 'used', at: 0 },
    { hash: 'old', at: 0 },
    { hash: 'fresh', at: now - 1000 },
    { hash: 'unknown', at: null },
  ];
  expect(imagesToSweep(rows, new Set(['used']), now)).toEqual(['old', 'unknown']);
});
