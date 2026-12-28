// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecentMetaV2, StoredEdits } from '../../src/recents/store';
import { fakeIndexedDB } from './fake-idb';

function fakeLocalStorage(initial: Record<string, string>) {
  const storage: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(initial)) storage[key] = value;
  const hidden = (name: string, fn: unknown) => Object.defineProperty(storage, name, { value: fn, enumerable: false });
  hidden('getItem', (key: string) => (typeof storage[key] === 'string' ? storage[key] : null));
  hidden('setItem', (key: string, value: string) => void (storage[key] = value));
  hidden('removeItem', (key: string) => void delete storage[key]);
  return storage;
}

const edits = (at: number, extra: Record<string, unknown> = {}): StoredEdits =>
  ({ v: 2, objects: [], dirty: true, at, restored: [], fields: [], ...extra }) as StoredEdits;

const meta = (id: string, openedAt: number): RecentMetaV2 => ({
  v: 2,
  id,
  name: `${id}.pdf`,
  size: 10,
  sha256: id,
  locked: false,
  pageCount: 1,
  openedAt,
  page: 1,
  zoom: null,
  hasThumbnail: false,
  savedSha256: null,
  savedSize: null,
});

describe('a failed read of stored edits', () => {
  let data: Record<string, Map<unknown, unknown>>;
  let failing: Set<string>;
  let log: string[];
  let local: Record<string, unknown>;

  const load = async (stash?: StoredEdits) => {
    local = fakeLocalStorage(stash ? { 'leaflet.edits.abc': JSON.stringify(stash) } : {});
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('indexedDB', fakeIndexedDB(data, failing, log));
    vi.resetModules();
    return import('../../src/recents/store');
  };

  beforeEach(() => {
    data = { edits: new Map(), recents: new Map(), files: new Map() };
    failing = new Set();
    log = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads fine when the database works: the stored row, null for none, a newer stash over an older row', async () => {
    data.edits.set('abc', edits(5));
    let store = await load();
    expect(await store.getEdits('abc')).toEqual(edits(5));
    expect(await store.getEdits('other')).toBeNull();
    store = await load(edits(9, { dirty: false }));
    expect(await store.getEdits('abc')).toEqual(edits(9, { dirty: false }));
  });

  it("is 'unreadable' with no stash, not null", async () => {
    data.edits.set('abc', edits(5));
    failing.add('edits');
    const store = await load();
    expect(await store.getEdits('abc')).toBe('unreadable');
  });

  it("is 'unreadable' with a stash too, and the stash is neither returned nor moved", async () => {
    data.edits.set('abc', edits(5));
    failing.add('edits');
    const stash = edits(9, { dirty: false });
    const store = await load(stash);
    expect(await store.getEdits('abc')).toBe('unreadable');
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Still there, untouched, and nothing was written into the database.
    expect(local['leaflet.edits.abc']).toBe(JSON.stringify(stash));
    expect(log).toEqual([]);
    expect(data.edits.get('abc')).toEqual(edits(5));
  });

  it("getRecent passes 'unreadable' through its edits", async () => {
    data.recents.set('abc', { ...meta('abc', 1), handle: null });
    data.files.set('abc', { at: 1, data: new Uint8Array([1, 2, 3]).buffer });
    failing.add('edits');
    const store = await load();
    const recent = await store.getRecent('abc');
    expect(recent).toMatchObject({ edits: 'unreadable' });
  });

  it("putRecent resolves 'failed' and evicts nothing when the edits can't be read", async () => {
    // Six documents (over MAX_RECENTS) so that adding one would evict the oldest.
    for (let i = 0; i < 6; i++) data.recents.set(`d${i}`, { ...meta(`d${i}`, i + 1), handle: null });
    failing.add('edits');
    const store = await load();
    const result = await store.putRecent(meta('new', 100), new Uint8Array([1]), null);
    expect(result).toBe('failed');
    expect(log).toEqual([]);
    expect(data.recents.size).toBe(6);
  });

  it('listRecents still lists entries when the edits cannot be read, as not unsaved', async () => {
    data.recents.set('d1', { ...meta('d1', 1), handle: null });
    failing.add('edits');
    const store = await load();
    const list = await store.listRecents();
    expect(list.map((r) => [r.id, r.unsaved])).toEqual([['d1', false]]);
  });
});
