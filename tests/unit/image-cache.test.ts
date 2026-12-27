// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => ({ read: (_hash: string): Promise<Blob | null> => Promise.resolve(null) }));
vi.mock('../../src/recents/store', () => ({ getImage: (hash: string) => stored.read(hash) }));

import { images } from '../../src/images/cache.svelte';

const picture = (hash: string) => ({ hash, type: 'image/png' as const, bytes: new Uint8Array([1, 2, 3]) });

describe('the image cache', () => {
  beforeEach(() => {
    images.reset();
    stored.read = () => Promise.resolve(null);
  });

  it('marks a picture storage lacks as missing', async () => {
    await images.load(['a']);
    expect(images.missing('a')).toBe(true);
    expect(images.url('a')).toBeUndefined();
  });

  it('does not mark a picture missing when it was added while storage was being asked', async () => {
    let answer!: (blob: Blob | null) => void;
    stored.read = () => new Promise((resolve) => (answer = resolve));
    const loading = images.load(['a']);
    images.add(picture('a'));
    answer(null);
    await loading;
    expect(images.missing('a')).toBe(false);
    expect(images.url('a')).toBeDefined();
    expect(images.blob('a')).toBeDefined();
    expect(await images.bytes('a')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('forgets everything on reset', () => {
    images.add(picture('a'));
    images.reset();
    expect(images.blob('a')).toBeUndefined();
    expect(images.url('a')).toBeUndefined();
  });
});
