// SPDX-License-Identifier: AGPL-3.0-only
// The pictures of the open document, in memory: a Blob and an object URL for each, so the overlay
// can show them and a save can hand their bytes to the engine. Filled when a picture is placed or
// restored from a saved file, and from storage when stored edits are shown again. One per tab;
// emptied whenever another document opens.
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { getImage } from '../recents/store';

/** What the cache needs of a picture: `PreparedImage` and `RestoredImage` both fit. */
type Picture = { hash: string; type: 'image/jpeg' | 'image/png'; bytes: Uint8Array };

class ImageCache {
  #blobs = new Map<string, Blob>();
  #urls = new SvelteMap<string, string>();
  /** Hashes storage had no picture for, so the overlay shows a placeholder for them. */
  #missing = new SvelteSet<string>();
  /** Reads in flight, so a hash is read once. */
  #loading = new Map<string, Promise<void>>();
  /** Bumped by reset: a read that was started before it is dropped. */
  #generation = 0;

  /** Keeps `p` in memory (its bytes are copied in, so the caller's array can be transferred or reused). */
  add(p: Picture): void {
    if (this.#blobs.has(p.hash)) return;
    this.#put(p.hash, new Blob([p.bytes.slice()], { type: p.type }));
  }

  /** Keeps a picture's Blob itself in memory (a picture carried over from the last open of the same document). */
  addBlob(hash: string, blob: Blob): void {
    if (!this.#blobs.has(hash)) this.#put(hash, blob);
  }

  #put(hash: string, blob: Blob): void {
    this.#blobs.set(hash, blob);
    this.#urls.set(hash, URL.createObjectURL(blob));
    this.#missing.delete(hash);
  }

  /** The picture in memory (not read from storage), or undefined. */
  blob(hash: string): Blob | undefined {
    return this.#blobs.get(hash);
  }

  /** The object URL of a picture in memory, or undefined (reactive: it appears once loaded). */
  url(hash: string): string | undefined {
    return this.#urls.get(hash);
  }

  /** True once storage was asked for `hash` and had nothing, and nothing has added it since (reactive). */
  missing(hash: string): boolean {
    return this.#missing.has(hash);
  }

  /** The encoded bytes of a picture: from memory, else from storage; null when it is nowhere. */
  async bytes(hash: string): Promise<Uint8Array | null> {
    const blob = this.#blobs.get(hash) ?? (await this.#read(hash));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }

  /** Reads `hashes` not in memory yet from storage. A picture storage lacks is marked missing. */
  async load(hashes: string[]): Promise<void> {
    await Promise.all(hashes.map((h) => (this.#blobs.has(h) ? undefined : this.#readOnce(h))));
  }

  #readOnce(hash: string): Promise<void> {
    let pending = this.#loading.get(hash);
    if (!pending) {
      pending = this.#read(hash).then(
        () => {},
        () => {},
      );
      this.#loading.set(hash, pending);
      void pending.then(() => this.#loading.delete(hash));
    }
    return pending;
  }

  async #read(hash: string): Promise<Blob | null> {
    const generation = this.#generation;
    const blob = await getImage(hash).catch(() => null);
    // Another document opened meanwhile: this one's pictures are not wanted any more.
    if (generation !== this.#generation) return null;
    if (blob) {
      if (!this.#blobs.has(hash)) this.#put(hash, blob);
      return this.#blobs.get(hash) ?? blob;
    }
    // The picture may have been added to memory while storage was asked: then it is not missing.
    const added = this.#blobs.get(hash);
    if (added) return added;
    this.#missing.add(hash);
    return null;
  }

  /** Forgets every picture and revokes their URLs (a document closed or another opened). */
  reset(): void {
    this.#generation++;
    for (const url of this.#urls.values()) URL.revokeObjectURL(url);
    this.#urls.clear();
    this.#blobs.clear();
    this.#missing.clear();
    this.#loading.clear();
  }
}

export const images = new ImageCache();
