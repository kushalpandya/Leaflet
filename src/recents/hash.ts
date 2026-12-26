// SPDX-License-Identifier: AGPL-3.0-only
// Content hashes: telling identical files apart from changed ones, without keeping either around.

/** Hex SHA-256 of `bytes`. Rejects where `crypto.subtle` is missing (pages not served securely). */
export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * True when `file` (read back through a stored file handle) still holds exactly what the stored
 * entry holds. False when another app changed it, or there is no hash to compare against.
 */
export async function matchesStored(file: Blob, stored: { size: number; sha256: string }): Promise<boolean> {
  if (!stored.sha256 || file.size !== stored.size) return false;
  try {
    return (await sha256(new Uint8Array(await file.arrayBuffer()))) === stored.sha256;
  } catch {
    return false;
  }
}
