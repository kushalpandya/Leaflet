// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { matchesStored, sha256 } from '../../src/recents/hash';

const bytes = (text: string) => new TextEncoder().encode(text);

test('sha256 is hex', async () => {
  expect(await sha256(bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a file on disk matches its stored entry only with the same size and hash', async () => {
  const stored = { size: 3, sha256: await sha256(bytes('abc')) };
  expect(await matchesStored(new Blob([bytes('abc')]), stored)).toBe(true);
  // Changed by another app: same size, different bytes.
  expect(await matchesStored(new Blob([bytes('abd')]), stored)).toBe(false);
  expect(await matchesStored(new Blob([bytes('abcd')]), { size: 3, sha256: stored.sha256 })).toBe(false);
  // No hash to compare against (an insecure context when it was stored): never assume a match.
  expect(await matchesStored(new Blob([bytes('abc')]), { size: 3, sha256: '' })).toBe(false);
});
