// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { relativeTime } from '../../src/recents/time';

const now = Date.UTC(2026, 11, 26, 12, 0, 0);

test('relative times', () => {
  expect(relativeTime(now - 10_000, now)).toBe('just now');
  expect(relativeTime(now - 60_000, now)).toBe('1 minute ago');
  expect(relativeTime(now - 5 * 60_000, now)).toBe('5 minutes ago');
  expect(relativeTime(now - 3_600_000, now)).toBe('1 hour ago');
  expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 hours ago');
  expect(relativeTime(now - 30 * 3_600_000, now)).toBe('yesterday');
  expect(relativeTime(now - 3 * 86_400_000, now)).toBe('3 days ago');
  expect(relativeTime(now - 30 * 86_400_000, now)).toMatch(/26|Nov/);
});

test('a time in the future, from a clock that moved back, reads as just now', () => {
  expect(relativeTime(now + 5 * 60_000, now)).toBe('just now');
});

test('a date from another year includes the year', () => {
  expect(relativeTime(Date.UTC(2025, 5, 15, 12), now)).toMatch(/2025/);
  expect(relativeTime(now - 30 * 86_400_000, now)).not.toMatch(/2026/);
});
