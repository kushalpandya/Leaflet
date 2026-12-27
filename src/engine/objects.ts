// SPDX-License-Identifier: AGPL-3.0-only
// What drawing page objects needs, without MuPDF: the UI thread uses this to fetch font files
// before a save, and draw.ts to lay the objects out.
import { fontFileUrl, fontKey } from '../text/fonts';
import { drawableText, layoutText, type Layout } from '../text/layout';
import type { PageObject, TextObject } from './types';

/** A font file a save needs: `key` names it (`fontKey`), `url` is relative to the page. */
export type FontFile = { key: string; url: string };

/** The layout an object is drawn with, or null when it draws nothing. Stored objects may predate underline. */
export function layoutOf(obj: TextObject): Layout | null {
  if (drawableText(obj.text).replace(/[\r\n]/g, '') === '') return null;
  return layoutText(obj.text, { ...obj.style, underline: obj.style.underline === true }, obj.width);
}

/** Every font file drawing `objects` needs (after fallback for missing characters), each once. */
export function fontsFor(objects: PageObject[]): FontFile[] {
  const files = new Map<string, FontFile>();
  for (const obj of objects) {
    const layout = layoutOf(obj);
    if (!layout) continue;
    const key = fontKey(layout.font, obj.style);
    if (!files.has(key)) files.set(key, { key, url: fontFileUrl(layout.font, obj.style) });
  }
  return [...files.values()];
}
