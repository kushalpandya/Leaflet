// SPDX-License-Identifier: AGPL-3.0-only
// Document addresses in the URL fragment: `#doc=<id>&page=<n>`. Ids are random, never taken from
// the file, so an address reveals nothing about the document.

/** A document address. `page` is 1-based, as people read it. */
export type Address = { id: string; page: number };

/** Lower case letters and digits minus the look-alikes l, o, 0 and 1. */
const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const ID_LENGTH = 10;
const ID_PATTERN = /^[a-km-np-z2-9]{10}$/;

/** The address in a URL fragment (with its `#`), or null when it isn't one. */
export function parseAddress(hash: string): Address | null {
  if (!hash.startsWith('#')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const id = params.get('doc');
  if (id === null || !ID_PATTERN.test(id)) return null;
  const page = Math.floor(Number(params.get('page') ?? 1));
  return { id, page: Number.isFinite(page) && page >= 1 ? page : 1 };
}

export function formatAddress(a: Address): string {
  return `#doc=${a.id}&page=${a.page}`;
}

/** A new random id. */
export function newDocId(): string {
  const random = crypto.getRandomValues(new Uint8Array(ID_LENGTH));
  // 256 is a multiple of the alphabet's 32 characters, so every character is equally likely.
  return Array.from(random, (n) => ID_ALPHABET[n % ID_ALPHABET.length]).join('');
}
