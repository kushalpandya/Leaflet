// SPDX-License-Identifier: AGPL-3.0-only
// What Cut, Copy and Paste put on the system clipboard and where a pasted object lands. Pure: no DOM, no Svelte.
// The payload rides in `text/html` (every browser carries it, Safari included) and is read as strictly as stored edits.
import { clampBox, clampItem, clampLine, fitItemSize, REDACT_MIN, rotatedBounds } from '../engine/geometry';
import { commentHeight, isRecord, layoutOf, parseObject, textLayout } from '../engine/objects';
import { BUBBLE_PAD } from '../engine/shapes';
import { isItem, isLine, isRedact, isComment, type CommentObject, type PageObject, type TextObject } from '../engine/types';

/** How far each paste of the same copy moves right and down, in points. */
export const PASTE_STEP = 12;
/** The most characters of clipboard HTML read: anything longer is ignored. */
export const PAYLOAD_MAX = 8 * 1024 * 1024;

type Unpaged<T> = T extends PageObject ? Omit<T, 'page'> & { page?: number } : never;
export type PayloadPicture = { hash: string; type: 'image/jpeg' | 'image/png'; data?: Uint8Array };
export type Payload = { copyId: string; object: Unpaged<PageObject>; fromPage: number; picture?: PayloadPicture };

const ATTRIBUTE = 'data-leaflet-clipboard';
const ID_MAX = 64;
const CHUNK = 0x8000;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Whether `obj` can be copied: every type except a text mark. */
export function canCopy(obj: PageObject | undefined): boolean {
  return obj !== undefined && obj.type !== 'markup';
}

/** `obj` as it is copied: an edited line of the page's own text becomes a plain text box (a pasted source would remove the wrong glyphs on save). */
export function copyableObject(obj: PageObject): PageObject {
  if (obj.type !== 'text' || !obj.source) return obj;
  const { source: _source, ...plain } = obj;
  return plain;
}

/** The plain text other apps get: the text of a text box or comment, else ''. */
export function plainTextOf(obj: PageObject): string {
  return obj.type === 'text' || obj.type === 'comment' ? obj.text : '';
}

/** `bytes` as base64, converted in chunks so a few megabytes never overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** The bytes of padded base64, or null for any character outside the alphabet or a length that isn't a multiple of 4. */
export function fromBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !BASE64.test(text)) return null;
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The clipboard HTML for a payload: the object (never its `page` or an edited line's `source`) as base64 JSON in
 * `data-payload`, a picture's bytes in `data-picture`, and the plain text escaped inside. The picture's bytes are
 * left out when the HTML would pass `PAYLOAD_MAX`: the picture then pastes only where its hash is known.
 */
export function payloadHtml(p: Payload, plain: string): string {
  const { page: _page, source: _source, ...object } = p.object as Record<string, unknown>;
  const json = {
    v: 1,
    kind: 'leaflet-object',
    copyId: p.copyId,
    object,
    from: { page: p.fromPage },
    ...(p.picture ? { picture: { hash: p.picture.hash, type: p.picture.type } } : {}),
  };
  const head = `<meta charset="utf-8"><div ${ATTRIBUTE}="1" data-payload="${toBase64(new TextEncoder().encode(JSON.stringify(json)))}"`;
  const tail = `>${escapeHtml(plain)}</div>`;
  const data = p.picture?.data;
  if (data) {
    const withData = `${head} data-picture="${toBase64(data)}"${tail}`;
    if (withData.length <= PAYLOAD_MAX) return withData;
  }
  return head + tail;
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

/** The attributes of the tag around `at`, first one of a name winning, or null when it isn't a complete tag. One linear pass: no pattern can backtrack on a hostile run of name characters. */
function attributesAt(html: string, at: number): Map<string, string> | null {
  const start = html.lastIndexOf('<', at);
  const end = html.indexOf('>', at);
  if (start < 0 || end < 0) return null;
  const attributes = new Map<string, string>();
  let i = start + 1;
  while (i < end && !isSpace(html.charCodeAt(i))) i++; // the tag's name
  while (i < end) {
    while (i < end && (isSpace(html.charCodeAt(i)) || html[i] === '/')) i++;
    const nameStart = i;
    while (i < end && !isSpace(html.charCodeAt(i)) && html[i] !== '=' && html[i] !== '/') i++;
    const name = html.slice(nameStart, i).toLowerCase();
    while (i < end && isSpace(html.charCodeAt(i))) i++;
    let value = '';
    if (html[i] === '=') {
      i++;
      while (i < end && isSpace(html.charCodeAt(i))) i++;
      const quote = html[i];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        const stop = close < 0 || close > end ? end : close;
        value = html.slice(i + 1, stop);
        i = stop + 1;
      } else {
        const valueStart = i;
        while (i < end && !isSpace(html.charCodeAt(i))) i++;
        value = html.slice(valueStart, i);
      }
    } else if (i === nameStart) {
      i++; // a stray character: always move on
    }
    if (name !== '' && !attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

/** The tag that carries `data-leaflet-clipboard="1"`, found without parsing the whole HTML (at most a few candidates are tried). */
function payloadTag(html: string): Map<string, string> | null {
  let at = html.indexOf(ATTRIBUTE);
  for (let tries = 0; at >= 0 && tries < 8; tries++) {
    const attributes = attributesAt(html, at);
    if (attributes?.get(ATTRIBUTE) === '1' && attributes.has('data-payload')) return attributes;
    at = html.indexOf(ATTRIBUTE, at + ATTRIBUTE.length);
  }
  return null;
}

/** The payload in clipboard HTML, or null: not Leaflet's, too long, malformed, hostile or a kind this version doesn't paste. Never throws. */
export function readPayload(html: string): Payload | null {
  try {
    if (typeof html !== 'string' || html.length > PAYLOAD_MAX) return null;
    const attributes = payloadTag(html);
    if (!attributes) return null;
    const bytes = fromBase64(attributes.get('data-payload')!);
    if (!bytes) return null;
    const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!isRecord(json) || json.v !== 1 || json.kind !== 'leaflet-object') return null;
    const { copyId, from, object, picture } = json;
    if (typeof copyId !== 'string' || copyId.length < 1 || copyId.length > ID_MAX) return null;
    if (!isRecord(from) || typeof from.page !== 'number' || !Number.isInteger(from.page) || from.page < 0) return null;
    if (!isRecord(object) || object.type === 'markup') return null;
    // The id is only a placeholder for the parser: the caller gives the copy a fresh one. A source is never read.
    const { source: _source, ...rest } = object;
    const parsed = parseObject({ ...rest, id: typeof rest.id === 'string' && rest.id.length >= 1 && rest.id.length <= ID_MAX ? rest.id : 'x' });
    if (!parsed || parsed.type === 'markup') return null;
    const { page: _page, ...clean } = parsed;
    const result: Payload = { copyId, object: clean as Payload['object'], fromPage: from.page };
    if (parsed.type === 'image') {
      if (!isRecord(picture) || picture.hash !== parsed.image) return null;
      if (picture.type !== 'image/jpeg' && picture.type !== 'image/png') return null;
      result.picture = { hash: picture.hash, type: picture.type };
      const encoded = attributes.get('data-picture');
      if (encoded !== undefined) {
        const data = fromBase64(encoded);
        if (!data) return null;
        result.picture.data = data;
      }
    }
    return result;
  } catch {
    return null;
  }
}

type Size = { width: number; height: number };

/** The outer size a text box or comment occupies, laid out as the editor does. */
function outerSizeOf(obj: TextObject | CommentObject): Size {
  if (isComment(obj)) return { width: obj.width, height: commentHeight(obj, layoutOf(obj)) };
  const layout = textLayout(obj);
  return { width: layout.width, height: layout.height };
}

/** An item whose rotated bounds pass the page, scaled about its centre to fit (aspect kept, shorter side at least `ITEM_MIN`, as `fitItemSize` sizes a placed picture). */
function shrinkItem<T extends { x: number; y: number; width: number; height: number; rotation: number }>(o: T, page: Size): T {
  const b = rotatedBounds(o);
  const k = Math.min(1, page.width / (b.x1 - b.x0), page.height / (b.y1 - b.y0));
  if (k >= 1) return o;
  const { width, height } = fitItemSize(o.width, o.height, o.width * k, o.height * k);
  return { ...o, x: o.x + (o.width - width) / 2, y: o.y + (o.height - height) / 2, width, height };
}

const clampTo = (v: number, max: number) => Math.max(0, Math.min(v, max));

/**
 * `obj` set on `page` (0-based) where a paste lands. `at` is `{ step }` (moved `PASTE_STEP * step` right and down from where
 * it was) or `{ x, y }` (its bounds centred on that point). An object larger than the page is scaled down first (items keep
 * their aspect, a line is shortened about its centre, a box side limited to the page, a text box's or comment's width limited
 * to the page), then it is moved onto the page. `outer` is a text box's or comment's laid-out outer size (worked out here
 * when missing); the caller then runs `fitOnPage`. The id is unchanged: the caller gives the copy a fresh one.
 */
export function placeCopy(obj: PageObject, page: number, size: Size, at: { step: number } | { x: number; y: number }, outer?: Size): PageObject {
  const move = (b: { x0: number; y0: number; x1: number; y1: number }) =>
    'step' in at
      ? { dx: PASTE_STEP * at.step, dy: PASTE_STEP * at.step }
      : { dx: at.x - (b.x0 + b.x1) / 2, dy: at.y - (b.y0 + b.y1) / 2 };

  if (isLine(obj)) {
    const dx = Math.abs(obj.x2 - obj.x1);
    const dy = Math.abs(obj.y2 - obj.y1);
    const k = Math.min(1, dx > 0 ? size.width / dx : Infinity, dy > 0 ? size.height / dy : Infinity);
    const mx = (obj.x1 + obj.x2) / 2;
    const my = (obj.y1 + obj.y2) / 2;
    const along = (v: number, m: number) => m + (v - m) * k;
    const sx1 = along(obj.x1, mx);
    const sy1 = along(obj.y1, my);
    const sx2 = along(obj.x2, mx);
    const sy2 = along(obj.y2, my);
    const m = move({ x0: Math.min(sx1, sx2), y0: Math.min(sy1, sy2), x1: Math.max(sx1, sx2), y1: Math.max(sy1, sy2) });
    return { ...obj, page, ...clampLine({ x1: sx1 + m.dx, y1: sy1 + m.dy, x2: sx2 + m.dx, y2: sy2 + m.dy }, size) };
  }

  if (isRedact(obj)) {
    const width = Math.max(REDACT_MIN, Math.min(obj.width, size.width));
    const height = Math.max(REDACT_MIN, Math.min(obj.height, size.height));
    const m = move({ x0: obj.x, y0: obj.y, x1: obj.x + obj.width, y1: obj.y + obj.height });
    const cx = obj.x + obj.width / 2 + m.dx;
    const cy = obj.y + obj.height / 2 + m.dy;
    const box = { x: cx - width / 2, y: cy - height / 2, width, height };
    return { ...obj, page, ...box, ...clampBox(box, size) };
  }

  if (isItem(obj)) {
    const fitted = shrinkItem(obj, size);
    const m = move(rotatedBounds(fitted));
    const moved = { ...fitted, x: fitted.x + m.dx, y: fitted.y + m.dy };
    return { ...moved, page, ...clampItem(moved, size) } as PageObject;
  }

  if (obj.type === 'text' || obj.type === 'comment') {
    const comment = isComment(obj);
    let scaled: TextObject | CommentObject = obj;
    let width: number | null = null;
    if (comment) width = Math.max(obj.style.size + 2 * BUBBLE_PAD, Math.min(obj.width, size.width));
    else if (obj.width !== null) width = Math.max(obj.style.size, Math.min(obj.width, size.width));
    if (width !== null && width !== obj.width) scaled = { ...obj, width } as TextObject | CommentObject;
    let box = outer ?? outerSizeOf(scaled);
    if (width !== null && width !== obj.width) box = { ...box, width };
    const m = move({ x0: scaled.x, y0: scaled.y, x1: scaled.x + box.width, y1: scaled.y + box.height });
    // A point centres the box, a step moves it from where it was; either way the box then lands on the page.
    const x0 = 'step' in at ? scaled.x + m.dx : at.x - box.width / 2;
    const y0 = 'step' in at ? scaled.y + m.dy : at.y - box.height / 2;
    const clamped = clampItem({ x: x0, y: y0, width: box.width, height: box.height, rotation: 0 }, size);
    const placed = { ...scaled, page, x: clamped.x, y: clamped.y };
    if (!comment) return placed;
    const c = scaled as CommentObject;
    const dx = clamped.x - c.x;
    const dy = clamped.y - c.y;
    return { ...placed, tailX: clampTo(c.tailX + dx, size.width), tailY: clampTo(c.tailY + dy, size.height) } as CommentObject;
  }

  return { ...obj, page };
}
