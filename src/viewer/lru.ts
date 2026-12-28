// SPDX-License-Identifier: AGPL-3.0-only
// A small least-recently-used cache. Evicted values go to `onEvict` so they can be released.

/** An optional second limit: the summed `measure` of all entries (for example their bytes). */
export type SizeLimit<V> = { measure: (v: V) => number; max: number };

export class Lru<K, V> {
  private readonly entries = new Map<K, V>();
  private total = 0;

  /**
   * Holds at most `max` entries and, with `size`, at most `size.max` in total. The newest entry is
   * always kept, even if it alone is over the size limit.
   */
  constructor(
    private readonly max: number,
    private readonly onEvict?: (v: V, k: K) => void,
    private readonly size?: SizeLimit<V>,
  ) {}

  /** The summed size of all entries; 0 without a size limit. */
  get totalSize(): number {
    return this.total;
  }

  /** Reads a value and marks it as most recently used. */
  get(k: K): V | undefined {
    if (!this.entries.has(k)) return undefined;
    const v = this.entries.get(k) as V;
    // Map keeps insertion order: re-inserting marks the entry as most recently used.
    this.entries.delete(k);
    this.entries.set(k, v);
    return v;
  }

  /** Reads a value without changing its place in the eviction order. */
  peek(k: K): V | undefined {
    return this.entries.get(k);
  }

  has(k: K): boolean {
    return this.entries.has(k);
  }

  set(k: K, v: V): void {
    if (this.entries.has(k)) {
      const old = this.entries.get(k) as V;
      this.remove(k, old);
      if (old !== v) this.onEvict?.(old, k);
    }
    this.entries.set(k, v);
    this.total += this.measure(v);
    while (this.entries.size > 1 && (this.entries.size > this.max || (this.size && this.total > this.size.max))) {
      const oldest = this.entries.keys().next().value as K;
      const evicted = this.entries.get(oldest) as V;
      this.remove(oldest, evicted);
      this.onEvict?.(evicted, oldest);
    }
  }

  /** Forgets `k` without calling `onEvict`: the caller dropped it on purpose. */
  delete(k: K): void {
    if (this.entries.has(k)) this.remove(k, this.entries.get(k) as V);
  }

  clear(): void {
    const all = [...this.entries];
    this.entries.clear();
    this.total = 0;
    for (const [k, v] of all) this.onEvict?.(v, k);
  }

  private measure(v: V): number {
    return this.size ? this.size.measure(v) : 0;
  }

  private remove(k: K, v: V): void {
    this.entries.delete(k);
    this.total -= this.measure(v);
  }
}
