// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { Lru } from '../../src/viewer/lru';

test('Lru evicts least recently used and calls onEvict', () => {
  const evicted: string[] = [];
  const lru = new Lru<string, string>(2, (v) => evicted.push(v));
  lru.set('a', 'A');
  lru.set('b', 'B');
  expect(lru.get('a')).toBe('A');
  lru.set('c', 'C');
  expect(evicted).toEqual(['B']);
  expect(lru.get('b')).toBeUndefined();
  expect(lru.get('a')).toBe('A');
  expect(lru.get('c')).toBe('C');
});

test('Lru replacing a key evicts the old value', () => {
  const evicted: string[] = [];
  const lru = new Lru<string, string>(2, (v) => evicted.push(v));
  lru.set('a', 'A1');
  lru.set('a', 'A2');
  expect(evicted).toEqual(['A1']);
  expect(lru.get('a')).toBe('A2');
  lru.set('a', 'A2');
  expect(evicted).toEqual(['A1']);
});

test('Lru peek reads without refreshing, and onEvict receives the key', () => {
  const evicted: [string, string][] = [];
  const lru = new Lru<string, string>(2, (v, k) => evicted.push([k, v]));
  lru.set('a', 'A');
  lru.set('b', 'B');
  expect(lru.peek('a')).toBe('A');
  expect(lru.peek('z')).toBeUndefined();
  lru.set('c', 'C');
  expect(evicted).toEqual([['a', 'A']]);
});

test('Lru clear evicts everything', () => {
  const evicted: string[] = [];
  const lru = new Lru<string, string>(3, (v) => evicted.push(v));
  lru.set('a', 'A');
  lru.set('b', 'B');
  lru.clear();
  expect(evicted.sort()).toEqual(['A', 'B']);
  expect(lru.get('a')).toBeUndefined();
});

test('Lru with a size limit evicts oldest entries until the total fits', () => {
  const evicted: string[] = [];
  const lru = new Lru<string, number>(10, (_, k) => evicted.push(k), { measure: (v) => v, max: 100 });
  lru.set('a', 40);
  lru.set('b', 40);
  expect(lru.totalSize).toBe(80);
  lru.get('a');
  lru.set('c', 40);
  expect(evicted).toEqual(['b']);
  expect(lru.totalSize).toBe(80);
  lru.set('a', 10);
  expect(lru.totalSize).toBe(50);
  lru.clear();
  expect(lru.totalSize).toBe(0);
});

test('Lru with a size limit keeps a single entry that is larger than the limit', () => {
  const evicted: string[] = [];
  const lru = new Lru<string, number>(10, (_, k) => evicted.push(k), { measure: (v) => v, max: 100 });
  lru.set('a', 30);
  lru.set('big', 150);
  expect(evicted).toEqual(['a']);
  expect(lru.peek('big')).toBe(150);
});
