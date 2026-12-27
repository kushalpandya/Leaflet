// SPDX-License-Identifier: AGPL-3.0-only
// Which remembered documents make way for a new one.

export const MAX_RECENTS = 5;

/** Stored documents never take more than this share of the browser's quota for the site. */
const QUOTA_SHARE = 0.8;

/** `unsaved`: the entry has edits not yet saved to a file, so evicting it would lose them. */
type Entry = { id: string; openedAt: number; size: number; unsaved?: boolean };
type Estimate = { usage: number; quota: number };

/**
 * Ids to delete, oldest `openedAt` first, so that after adding a file of `incoming` bytes there are
 * at most MAX_RECENTS entries and, when the estimate is known, the new file fits within the quota
 * share. Writing a file can briefly take twice its size (browsers write to a temporary copy, then
 * swap it in), so the incoming file counts twice. Entries with unsaved edits are never evicted:
 * when only they are left, the count may go past MAX_RECENTS, and if the space still isn't there
 * fitsAfter says so (the new document is then not remembered).
 */
export function pickEvictions(entries: Entry[], incoming: number, estimate: Estimate | null): string[] {
  const oldestFirst = entries.filter((e) => !e.unsaved).sort((a, b) => a.openedAt - b.openedAt);
  const evicted: string[] = [];
  for (const entry of oldestFirst) {
    const tooMany = entries.length - evicted.length + 1 > MAX_RECENTS;
    if (!tooMany && fitsAfter(entries, evicted, incoming, estimate)) break;
    evicted.push(entry.id);
  }
  return evicted;
}

/** True when a file of `incoming` bytes fits once the `evicted` entries are gone (or the space is unknown). */
export function fitsAfter(entries: Entry[], evicted: string[], incoming: number, estimate: Estimate | null): boolean {
  if (!estimate) return true;
  const freed = entries.filter((e) => evicted.includes(e.id)).reduce((sum, e) => sum + e.size, 0);
  return estimate.usage - freed + 2 * incoming <= QUOTA_SHARE * estimate.quota;
}

/** Stored bytes and edits younger than this are never swept as orphans: another tab may be writing them. */
export const SWEEP_GRACE_MS = 60_000;

/** True when something written at `at` (ms since the epoch; null when unknown) is old enough to sweep. */
export function oldEnoughToSweep(at: number | null, now: number): boolean {
  return at === null || now - at > SWEEP_GRACE_MS;
}

/** How a new document is written and old ones removed, passed in so the order can be tested. */
export type StoreSteps = {
  /** Writes the new document's bytes and entry. */
  write(): Promise<void>;
  /** Removes whatever a failed write left of the new document. */
  discard(): Promise<void>;
  /** Removes an older document. */
  evict(id: string): Promise<void>;
  /** True when `err` means the browser ran out of space. */
  isQuota(err: unknown): boolean;
};

/**
 * Writes first and evicts after, so a failed write leaves the older documents in place. Running out
 * of space while the old ones still take room isn't final: with evictions to make, they go and the
 * write is tried once more. 'full' only when even that runs out of space.
 */
export async function writeThenEvict(evictions: string[], steps: StoreSteps): Promise<'stored' | 'full' | 'failed'> {
  const attempt = async (): Promise<unknown> => {
    try {
      await steps.write();
      return null;
    } catch (err) {
      await steps.discard();
      return err ?? new Error('write failed');
    }
  };
  let err = await attempt();
  if (err !== null && steps.isQuota(err) && evictions.length > 0) {
    for (const id of evictions) await steps.evict(id);
    evictions = [];
    err = await attempt();
  }
  if (err !== null) return steps.isQuota(err) ? 'full' : 'failed';
  for (const id of evictions) await steps.evict(id);
  return 'stored';
}
