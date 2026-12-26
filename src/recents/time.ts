// SPDX-License-Identifier: AGPL-3.0-only
// When a recent document was last opened, in words: "5 minutes ago", "yesterday", then a date.
import copy from '../app/copy';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `then` relative to `now`, both in milliseconds since the epoch. */
export function relativeTime(then: number, now: number): string {
  // A clock moved back can put `then` in the future: that is still just now.
  const elapsed = Math.max(0, now - then);
  if (elapsed < MINUTE) return copy.timeJustNow;
  if (elapsed < HOUR) return copy.timeMinutes(Math.floor(elapsed / MINUTE));
  if (elapsed < DAY) return copy.timeHours(Math.floor(elapsed / HOUR));
  if (elapsed < 2 * DAY) return copy.timeYesterday;
  if (elapsed < 7 * DAY) return copy.timeDays(Math.floor(elapsed / DAY));
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const format: Intl.DateTimeFormatOptions = sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(undefined, format).format(date);
}
