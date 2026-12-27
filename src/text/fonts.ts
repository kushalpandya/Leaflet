// SPDX-License-Identifier: AGPL-3.0-only
// The bundled fonts: the menu, and where each style's file lives under public/fonts.

export type FontFamilyId =
  | 'arimo'
  | 'tinos'
  | 'cousine'
  | 'inter'
  | 'roboto'
  | 'open-sans'
  | 'lora'
  | 'merriweather'
  | 'playfair-display'
  | 'roboto-mono'
  | 'caveat';

export type FontStyle = { bold: boolean; italic: boolean };

export type FontKind = 'sans' | 'serif' | 'mono' | 'display' | 'hand';

/** The font menu, in order. Fallback for missing characters also follows this order. */
export const FONT_MENU: readonly { id: FontFamilyId; name: string; kind: FontKind; hasItalic: boolean }[] = [
  { id: 'arimo', name: 'Arimo', kind: 'sans', hasItalic: true },
  { id: 'tinos', name: 'Tinos', kind: 'serif', hasItalic: true },
  { id: 'cousine', name: 'Cousine', kind: 'mono', hasItalic: true },
  { id: 'inter', name: 'Inter', kind: 'sans', hasItalic: true },
  { id: 'roboto', name: 'Roboto', kind: 'sans', hasItalic: true },
  { id: 'open-sans', name: 'Open Sans', kind: 'sans', hasItalic: true },
  { id: 'lora', name: 'Lora', kind: 'serif', hasItalic: true },
  { id: 'merriweather', name: 'Merriweather', kind: 'serif', hasItalic: true },
  { id: 'playfair-display', name: 'Playfair Display', kind: 'display', hasItalic: true },
  { id: 'roboto-mono', name: 'Roboto Mono', kind: 'mono', hasItalic: true },
  { id: 'caveat', name: 'Caveat', kind: 'hand', hasItalic: false },
];

/** The menu entry for a family. */
export function fontInfo(id: FontFamilyId) {
  const info = FONT_MENU.find((f) => f.id === id);
  if (!info) throw new Error(`unknown font ${id}`);
  return info;
}

/** The style's file name: regular, bold, italic or bold-italic. Italic is dropped where the family has none. */
function styleName(id: FontFamilyId, style: FontStyle): string {
  const italic = style.italic && fontInfo(id).hasItalic;
  if (style.bold && italic) return 'bold-italic';
  if (style.bold) return 'bold';
  if (italic) return 'italic';
  return 'regular';
}

/** Names one font file, such as `inter-bold-italic`: for metrics, FontFace family names and PDF resources. */
export function fontKey(id: FontFamilyId, style: FontStyle): string {
  return `${id}-${styleName(id, style)}`;
}

/** The font file's URL, relative to the app's base (the page, not the worker script). */
export function fontFileUrl(id: FontFamilyId, style: FontStyle): string {
  return `fonts/${id}/${styleName(id, style)}.ttf`;
}
