// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { formatAddress, newDocId, parseAddress } from '../../src/recents/address';

test('parses and formats addresses', () => {
  expect(parseAddress('#doc=abcdefghjk&page=4')).toEqual({ id: 'abcdefghjk', page: 4 });
  expect(parseAddress('#doc=abcdefghjk')).toEqual({ id: 'abcdefghjk', page: 1 });
  expect(parseAddress('#doc=abcdefghjk&page=0')).toEqual({ id: 'abcdefghjk', page: 1 });
  for (const bad of ['', '#', '#how', '#doc=short', '#doc=ABCDEFGHJK', '#doc=abcdefghjl0']) expect(parseAddress(bad)).toBeNull();
  expect(formatAddress({ id: 'abcdefghjk', page: 2 })).toBe('#doc=abcdefghjk&page=2');
});

test('page numbers that are not whole numbers fall back or round down', () => {
  expect(parseAddress('#doc=abcdefghjk&page=abc')).toEqual({ id: 'abcdefghjk', page: 1 });
  expect(parseAddress('#doc=abcdefghjk&page=-3')).toEqual({ id: 'abcdefghjk', page: 1 });
  expect(parseAddress('#doc=abcdefghjk&page=2.7')).toEqual({ id: 'abcdefghjk', page: 2 });
  // Ids never contain look-alike characters (l, o, 0, 1).
  expect(parseAddress('#doc=abcdefghlk')).toBeNull();
});

test('newDocId makes valid, different ids', () => {
  const a = newDocId(),
    b = newDocId();
  expect(parseAddress(formatAddress({ id: a, page: 1 }))?.id).toBe(a);
  expect(a).not.toBe(b);
});
