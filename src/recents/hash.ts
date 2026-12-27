// SPDX-License-Identifier: AGPL-3.0-only
// Content hashes: telling identical files apart from changed ones, without keeping either around.

/** Hex SHA-256 of `bytes`. Rejects where `crypto.subtle` is missing (pages not served securely). */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A file's size and hex SHA-256, as an entry records it. */
export type Fingerprint = { size: number; sha256: string };

/**
 * True when `file` (read back through a stored file handle) still holds exactly what the stored
 * entry holds: `stored`, or any one of a list (the original and the last saved file). False when
 * another app changed it, or there is no hash to compare against.
 */
export async function matchesStored(file: Blob, stored: Fingerprint | Fingerprint[]): Promise<boolean> {
  const candidates = (Array.isArray(stored) ? stored : [stored]).filter((s) => s.sha256 && s.size === file.size);
  if (candidates.length === 0) return false;
  try {
    const hash = await sha256(new Uint8Array(await file.arrayBuffer()));
    return candidates.some((s) => s.sha256 === hash);
  } catch {
    return false;
  }
}
