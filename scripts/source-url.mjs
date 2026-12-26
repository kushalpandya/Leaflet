// SPDX-License-Identifier: AGPL-3.0-only
// Where the app's Source code links point. The AGPL asks that people using a changed copy can get its code.

export const DEFAULT_SOURCE_URL = 'https://github.com/kushalpandya/Leaflet';

/**
 * The source code URL from `LEAFLET_SOURCE_URL`, or the upstream repository when it's unset or blank.
 * Throws when it's set to anything other than an http or https URL, so a bad value fails the build.
 * @param {string | undefined} value
 * @returns {string}
 */
export function sourceUrl(value) {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_SOURCE_URL;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`LEAFLET_SOURCE_URL must be an http or https URL, got "${trimmed}"`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    throw new Error(`LEAFLET_SOURCE_URL must be an http or https URL, got "${trimmed}"`);
  }
  return trimmed;
}
