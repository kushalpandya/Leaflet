// SPDX-License-Identifier: AGPL-3.0-only
// When to suggest adding Leaflet to the Home Screen on iPhone and iPad.

/** The `localStorage` key that remembers the user dismissed the hint. */
export const INSTALL_HINT_KEY = 'leaflet.installHintDismissed';

export type InstallEnv = {
  /** iPhone or iPad, including iPadOS reporting itself as a Mac. */
  isTouchApple: boolean;
  /** `navigator.standalone`: true when already running from the Home Screen. */
  standalone: boolean | undefined;
  userAgent: string;
  /** The user dismissed the hint before. */
  dismissed: boolean;
};

/**
 * True on iOS Safari outside the Home Screen app. Safari can evict a website's offline copy after
 * a few weeks without a visit, but keeps a Home Screen app's.
 */
export function shouldShowInstallHint(env: InstallEnv): boolean {
  if (!env.isTouchApple || env.standalone === true || env.dismissed) return false;
  // Other iOS browsers put Add to Home Screen elsewhere, so the Safari steps would mislead.
  return !/CriOS|FxiOS|EdgiOS|OPiOS/.test(env.userAgent);
}
