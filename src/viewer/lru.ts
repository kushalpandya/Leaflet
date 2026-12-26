// SPDX-License-Identifier: AGPL-3.0-only
// A small least-recently-used cache. Evicted values go to `onEvict` so they can be released.

export class Lru<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(
    private readonly max: number,
    private readonly onEvict?: (v: V, k: K) => void,
  ) {}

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
      this.entries.delete(k);
      if (old !== v) this.onEvict?.(old, k);
    }
    this.entries.set(k, v);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as K;
      const evicted = this.entries.get(oldest) as V;
      this.entries.delete(oldest);
      this.onEvict?.(evicted, oldest);
    }
  }

  clear(): void {
    const all = [...this.entries];
    this.entries.clear();
    for (const [k, v] of all) this.onEvict?.(v, k);
  }
}
