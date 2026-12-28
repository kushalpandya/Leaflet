// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EDITS_LEVEL, fromNewer, getEdits, type StoredEdits } from '../../src/recents/store';
import { newTextObject } from '../../src/edit/model.svelte';
import { shapeObject } from './helpers';
import { fakeIndexedDB } from './fake-idb';

const row = (extra: Record<string, unknown> = {}): StoredEdits =>
  ({ v: 2, objects: [], dirty: true, at: 1, restored: [0], fields: [], ...extra }) as StoredEdits;

describe('fromNewer', () => {
  it('is false for everything this version writes', () => {
    expect(fromNewer(row())).toBe(false);
    expect(fromNewer({ v: 2, objects: [], dirty: false, at: 1 })).toBe(false);
    const objects = [newTextObject(0, 1, 1), shapeObject()];
    expect(fromNewer(row({ objects }))).toBe(false);
    expect(fromNewer(row({ needs: EDITS_LEVEL }))).toBe(false);
  });

  it('is true for a higher needs, however it is spelled', () => {
    expect(fromNewer(row({ needs: EDITS_LEVEL + 1 }))).toBe(true);
    expect(fromNewer(row({ needs: 99 }))).toBe(true);
    expect(fromNewer(row({ needs: '2' }))).toBe(true);
    expect(fromNewer(row({ needs: null }))).toBe(true);
  });

  it('is true for a top-level key this version does not write', () => {
    expect(fromNewer(row({ layers: [] }))).toBe(true);
  });

  it('is true for an object type this version does not know, or an entry that is not an object', () => {
    expect(fromNewer(row({ objects: [{ id: 'a', type: 'sticker' }] }))).toBe(true);
    expect(fromNewer(row({ objects: [newTextObject(0, 1, 1), { id: 'a' }] }))).toBe(true);
    expect(fromNewer(row({ objects: [null] }))).toBe(true);
    expect(fromNewer(row({ objects: ['x'] }))).toBe(true);
  });
});

describe('a stash from a newer Leaflet', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is read as it is, with every key it holds (it is moved into storage verbatim)', async () => {
    // The database reads fine and holds nothing: only the stash has edits.
    vi.stubGlobal('indexedDB', fakeIndexedDB({}, new Set(), []));
    const stash = { v: 3, objects: [{ id: 'a', type: 'sticker' }], dirty: true, at: 5, needs: 99, layers: [1] };
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'leaflet.edits.abc' ? JSON.stringify(stash) : null),
      setItem: () => {},
      removeItem: () => {},
    });
    const edits = await getEdits('abc');
    expect(edits).toEqual(stash);
    expect(fromNewer(edits as StoredEdits)).toBe(true);
  });
});
