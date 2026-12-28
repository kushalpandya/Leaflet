// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { choosePages, samePages } from '../../src/app/restore';
import type { PageObject, RestorablePage } from '../../src/engine/types';
import { asEdits } from '../../src/recents/store';
import type { StoredEdits } from '../../src/recents/store';
import { fakeIndexedDB } from './fake-idb';

function box(id: string, page: number): PageObject {
  return {
    id,
    type: 'text',
    page,
    x: 10,
    y: 20,
    width: null,
    text: id,
    style: { font: 'arimo', size: 12, bold: false, italic: false, underline: false, align: 'left' },
    color: '#2A1E17',
  };
}

const restorable: RestorablePage[] = [
  { page: 0, objects: [box('a', 0), box('b', 0)] },
  { page: 1, objects: [box('c', 1)] },
];

/** The edits of a database that reads fine and holds none, so only the stash has them. */
async function getEdits(id: string): Promise<StoredEdits | null> {
  vi.stubGlobal('indexedDB', fakeIndexedDB({}, new Set(), []));
  // A fresh store module each time: it keeps its connection (and so this fake's rows) between calls.
  vi.resetModules();
  const edits = await (await import('../../src/recents/store')).getEdits(id);
  if (edits === 'unreadable') throw new Error('the fake database failed');
  return edits;
}

const stored = (objects: PageObject[], restored?: number[]): StoredEdits => ({ v: 2, objects, dirty: false, at: 1, ...(restored ? { restored } : {}) });

describe('choosePages', () => {
  it('restores every restorable page without stored edits', () => {
    const chosen = choosePages(restorable, null);
    expect(chosen.pages).toEqual([0, 1]);
    expect(chosen.objects?.map((o) => o.id)).toEqual(['a', 'b', 'c']);
  });

  it('restores only the stored pages that are still restorable', () => {
    const chosen = choosePages(restorable, stored([box('x', 0)], [0, 2]));
    expect(chosen.pages).toEqual([0]);
    expect(chosen.objects).toBeNull();
  });

  it('restores nothing for edits without restored', () => {
    const chosen = choosePages(restorable, stored([box('x', 0)]));
    expect(chosen.pages).toEqual([]);
    expect(chosen.objects).toBeNull();
  });

  it('with an empty edits row restores its pages and loads no objects', () => {
    const chosen = choosePages(restorable, stored([], [0, 1]));
    expect(chosen.pages).toEqual([0, 1]);
    expect(chosen.objects).toBeNull();
  });
});

describe('samePages', () => {
  it('compares as sets', () => {
    expect(samePages([0, 1], [1, 0])).toBe(true);
    expect(samePages([0], [0, 1])).toBe(false);
    expect(samePages([], [])).toBe(true);
  });
});

describe('stashed edits', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stash(json: string) {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'leaflet.edits.abc' ? json : null),
      setItem: () => {},
      removeItem: () => {},
    });
  }

  it('reads a stash in the format 2a wrote, without restored', async () => {
    stash('{"v":2,"objects":[],"dirty":true,"at":1}');
    const edits = await getEdits('abc');
    expect(edits).toMatchObject({ v: 2, objects: [], dirty: true, at: 1 });
    expect(edits?.restored).toBeUndefined();
  });

  it('reads restored when it is a list of page numbers', async () => {
    stash('{"v":2,"objects":[],"dirty":false,"at":1,"restored":[0,2]}');
    expect((await getEdits('abc'))?.restored).toEqual([0, 2]);
  });

  it('treats a restored that is not a list of page numbers as absent', async () => {
    for (const bad of ['"x"', '[-1]', '[1.5]', '["0"]', '{}']) {
      stash(`{"v":2,"objects":[],"dirty":false,"at":1,"restored":${bad}}`);
      const edits = await getEdits('abc');
      expect(edits, bad).not.toBeNull();
      expect(edits?.restored, bad).toBeUndefined();
    }
  });
});

describe('asEdits fields', () => {
  const row = { v: 2, objects: [], dirty: false, at: 1 };
  const form = [{ id: 'field:a', type: 'field', name: 'a', value: 'x' }];

  it('keeps fields when it is an array', () => {
    expect(asEdits({ ...row, fields: form })?.fields).toEqual(form);
    expect(asEdits({ ...row, fields: [] })?.fields).toEqual([]);
  });

  it('reads a row without fields as none', () => {
    expect(asEdits(row)?.fields).toBeUndefined();
  });

  it('reads a fields that is not an array as absent', () => {
    for (const bad of ['x', 3, {}, null]) {
      const edits = asEdits({ ...row, fields: bad });
      expect(edits, String(bad)).not.toBeNull();
      expect(edits?.fields, String(bad)).toBeUndefined();
    }
  });

  it('keeps restored and fields independent', () => {
    const edits = asEdits({ ...row, restored: 'x', fields: form });
    expect(edits?.restored).toBeUndefined();
    expect(edits?.fields).toEqual(form);
  });
});

describe('fields in a stash', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the form values a stash holds', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'leaflet.edits.abc' ? '{"v":2,"objects":[],"dirty":true,"at":1,"fields":[{"id":"field:a","type":"field","name":"a","value":"x"}]}' : null,
      setItem: () => {},
      removeItem: () => {},
    });
    expect((await getEdits('abc'))?.fields).toEqual([{ id: 'field:a', type: 'field', name: 'a', value: 'x' }]);
  });
});
