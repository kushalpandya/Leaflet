// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditsBody, RecentMetaV2, StoredEdits } from '../../src/recents/store';
import { newTextObject } from '../../src/edit/model.svelte';
import { imageObject } from './helpers';
import { fakeIndexedDB } from './fake-idb';

function fakeLocalStorage(initial: Record<string, string> = {}, full = (_value: string) => false) {
  const storage: Record<string, unknown> = { ...initial };
  const hidden = (name: string, fn: unknown) => Object.defineProperty(storage, name, { value: fn, enumerable: false });
  hidden('getItem', (key: string) => (typeof storage[key] === 'string' ? storage[key] : null));
  hidden('setItem', (key: string, value: string) => {
    if (full(value)) throw new DOMException('full', 'QuotaExceededError');
    storage[key] = value;
  });
  hidden('removeItem', (key: string) => void delete storage[key]);
  return storage;
}

const HASH = 'f'.repeat(64);
const row = (extra: Record<string, unknown> = {}): StoredEdits =>
  ({ v: 2, objects: [], dirty: true, at: 1, restored: [], fields: [], ...extra }) as StoredEdits;
const body = (extra: Partial<EditsBody> = {}): EditsBody => ({ objects: [], dirty: true, restored: [], fields: [], ...extra });
const target = { objects: [newTextObject(0, 1, 1)], fields: [{ id: 'field:a', type: 'field' as const, name: 'a', value: 'x' }] };

describe('the reset target in stored edits', () => {
  let data: Record<string, Map<unknown, unknown>>;
  let local: Record<string, unknown>;
  let full: (value: string) => boolean;

  const load = async () => {
    local = fakeLocalStorage({}, (value) => full(value));
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('indexedDB', fakeIndexedDB(data, new Set(), []));
    vi.resetModules();
    return import('../../src/recents/store');
  };

  beforeEach(() => {
    data = { edits: new Map(), recents: new Map(), files: new Map(), images: new Map(), signatures: new Map() };
    full = () => false;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is level 3 and no newer edits: saved is a key this version knows, needs 4 is not', async () => {
    const store = await load();
    expect(store.EDITS_LEVEL).toBe(3);
    expect(store.fromNewer(row({ saved: target, needs: 2 }))).toBe(false);
    expect(store.fromNewer(row({ saved: target }))).toBe(false);
    expect(store.fromNewer(row({ saved: target, needs: 3 }))).toBe(false);
    expect(store.fromNewer(row({ saved: target, needs: 4 }))).toBe(true);
    expect(store.fromNewer(row({ saved: { objects: [{ id: 'a', type: 'sticker' }], fields: [] }, needs: 2 }))).toBe(true);
  });

  it('a saved target with a key other than objects and fields is from a newer version', async () => {
    const store = await load();
    expect(store.fromNewer(row({ saved: { ...target, restored: [0] }, needs: 2 }))).toBe(true);
    expect(store.fromNewer(row({ saved: { objects: [], extra: 1 }, needs: 2 }))).toBe(true);
    // Reading keeps the unknown key even when fields is missing, so it is still seen.
    const read = store.asEdits(row({ saved: { objects: [], extra: 1 }, needs: 2 }));
    expect(read && store.fromNewer(read)).toBe(true);
    expect(store.fromNewer(row({ saved: { objects: [] }, needs: 2 }))).toBe(false);
  });

  it('putEdits writes needs 2 with saved, and no needs without it', async () => {
    const store = await load();
    expect(await store.putEdits('a', body({ saved: target }), 5)).toBe(true);
    expect(data.edits.get('a')).toMatchObject({ saved: target, needs: 2, at: 5 });
    expect(await store.putEdits('b', body(), 5)).toBe(true);
    expect(data.edits.get('b')).not.toHaveProperty('needs');
    expect(data.edits.get('b')).not.toHaveProperty('saved');
    expect(await store.getEdits('a')).toMatchObject({ saved: target });
  });

  it('stashEdits writes the same, and once more without saved when the first write is refused', async () => {
    let store = await load();
    expect(store.stashEdits('a', body({ saved: target }), 5)).toBe(true);
    expect(JSON.parse(local['leaflet.edits.a'] as string)).toMatchObject({ saved: target, needs: 2 });
    expect(store.stashEdits('b', body(), 5)).toBe(true);
    expect(JSON.parse(local['leaflet.edits.b'] as string)).not.toHaveProperty('needs');

    store = await load();
    full = (value) => value.includes('"saved"');
    expect(store.stashEdits('c', body({ saved: target }), 5)).toBe(true);
    const stashed = JSON.parse(local['leaflet.edits.c'] as string);
    expect(stashed).not.toHaveProperty('saved');
    expect(stashed).not.toHaveProperty('needs');
    full = () => true;
    expect(store.stashEdits('d', body({ saved: target }), 5)).toBe(false);
  });

  it('a Type 3 source writes needs 3 in IndexedDB and in the stash, with and without saved, even on the stash retry', async () => {
    const type3 = {
      ...newTextObject(0, 1, 1),
      source: { key: 'k', fonts: [{ id: 'c'.repeat(32), name: 'T', kind: 'type3', parts: [], glyphs: {} }] },
    } as unknown as EditsBody['objects'][number];
    let store = await load();
    expect(await store.putEdits('a', body({ objects: [type3] }), 5)).toBe(true);
    expect(data.edits.get('a')).toMatchObject({ needs: 3 });
    expect(await store.putEdits('b', body({ objects: [type3], saved: target }), 5)).toBe(true);
    expect(data.edits.get('b')).toMatchObject({ needs: 3, saved: target });
    expect(await store.putEdits('c', body({ saved: { objects: [type3], fields: [] } }), 5)).toBe(true);
    expect(data.edits.get('c')).toMatchObject({ needs: 3 });
    expect(store.stashEdits('d', body({ objects: [type3], saved: target }), 5)).toBe(true);
    expect(JSON.parse(local['leaflet.edits.d'] as string)).toMatchObject({ needs: 3, saved: target });

    store = await load();
    full = (value) => value.includes('"saved"');
    expect(store.stashEdits('e', body({ objects: [type3], saved: target }), 5)).toBe(true);
    const stashed = JSON.parse(local['leaflet.edits.e'] as string);
    expect(stashed).not.toHaveProperty('saved');
    expect(stashed).toMatchObject({ needs: 3 });
  });

  it('asEdits keeps a well formed saved (fields default to none) and reads any other as absent', async () => {
    const store = await load();
    expect(store.asEdits(row({ saved: 'x' }))).not.toHaveProperty('saved');
    expect(store.asEdits(row({ saved: { fields: [] } }))).not.toHaveProperty('saved');
    expect(store.asEdits(row({ saved: { objects: [], fields: 'x' } }))).not.toHaveProperty('saved');
    expect(store.asEdits(row({ saved: { objects: [] } }))?.saved).toEqual({ objects: [], fields: [] });
    expect(store.asEdits(row({ saved: target }))?.saved).toEqual(target);
  });

  it('the sweep keeps a picture only the saved target names, and deletes one nothing names', async () => {
    const meta: RecentMetaV2 = {
      v: 2, id: 'doc', name: 'a.pdf', size: 1, sha256: 'x', locked: false, pageCount: 1, openedAt: 1, page: 1,
      zoom: null, hasThumbnail: false, savedSha256: null, savedSize: null,
    };
    data.recents.set('doc', meta);
    const old = Date.now() - 10 * 60_000;
    data.images.set(HASH, { type: 'image/png', data: new Blob(['x']), at: old });
    data.images.set('e'.repeat(64), { type: 'image/png', data: new Blob(['y']), at: old });
    data.edits.set('doc', row({ at: Date.now(), saved: { objects: [imageObject({ image: HASH })], fields: [] }, needs: 2 }));
    const store = await load();
    await store.sweepOrphans();
    expect(await store.getImage(HASH)).not.toBeNull();
    expect(await store.getImage('e'.repeat(64))).toBeNull();
  });
});
