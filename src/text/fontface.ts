// SPDX-License-Identifier: AGPL-3.0-only
// Loads bundled font files into the page with FontFace, so the overlay draws with the same files
// the engine embeds. Each style is its own family, so the browser never synthesises bold or italic.
import { fontFileUrl, fontKey, type FontFamilyId, type FontStyle } from './fonts';
import { verticalMetrics } from './layout';

const loading = new Map<string, Promise<string>>();

/** Loads the font file once and resolves the CSS family name to draw it with. A failed load is retried next call. */
export function ensureFont(id: FontFamilyId, style: FontStyle): Promise<string> {
  const family = `leaflet-${fontKey(id, style)}`;
  let pending = loading.get(family);
  if (!pending) {
    const url = new URL(fontFileUrl(id, style), document.baseURI).href;
    // The layout's vertical metrics, so every platform puts the baseline where Layout.ascent says
    // (Windows would otherwise read OS/2 win metrics, which differ from hhea in Roboto).
    const { ascent, descent } = verticalMetrics(id, style);
    const face = new FontFace(family, `url(${JSON.stringify(url)})`, {
      ascentOverride: `${ascent * 100}%`,
      descentOverride: `${descent * 100}%`,
      lineGapOverride: '0%',
    });
    pending = face.load().then(
      (loaded) => {
        document.fonts.add(loaded);
        return family;
      },
      (error: unknown) => {
        loading.delete(family);
        throw error;
      },
    );
    loading.set(family, pending);
  }
  return pending;
}
