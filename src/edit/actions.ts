// SPDX-License-Identifier: AGPL-3.0-only
// What the Text tool, the boxes, the format row and the keyboard do to the open document's
// objects. Every change goes through the session's edit model, so it can be undone and is stored.
import { session } from '../app/session.svelte';
import {
  REDACT_MIN,
  REDACT_PLACED,
  WHITEOUT_FILL,
  clampBox,
  clampItem,
  clampLine,
  dragBox,
  dragLine,
  fitItemSize,
  normalizeRotation,
  placeBubble,
  resizeBox,
  resizeFromCorner,
  type Corner,
} from '../engine/geometry';
import { INK_COLOURS } from '../engine/ink';
import { MARKUP_QUADS_MAX, selectQuads, wordQuads } from '../engine/markup';
import { POINTS_MAX, SIZE_MAX, SIZE_MIN, TEXT_MAX, editedTextObject } from '../engine/objects';
import { canJoin, growPen, limitPoints, penGeometry, thinStroke, type ViewStroke } from '../engine/pen';
import { BUBBLE_PAD, COMMENT_WIDTH } from '../engine/shapes';
import {
  isItem,
  isLine,
  isRedact,
  type CommentObject,
  type EmbeddedFont,
  type ItemObject,
  type LineObject,
  type MarkupKind,
  type MarkupObject,
  type PageObject,
  type PageText,
  type PenObject,
  type Quad,
  type RedactObject,
  type ShapeKind,
  type ShapeObject,
  type Stroke,
  type TextObject,
  type TextRun,
} from '../engine/types';
import { images } from '../images/cache.svelte';
import { prepareImage, prepareSignaturePhoto, type PreparedImage } from '../images/prepare';
import { newDocId } from '../recents/address';
import { getImage, putImage, rememberSignature, forgetSignature, type RememberedSignature } from '../recents/store';
import { inputText, layoutText, type TextStyle } from '../text/layout';
import { placeCopy, type Payload } from './clipboard';
import { editor, layoutFor, outerSize, typingKey, type Tool } from './editor.svelte';
import { anchoredX, originFor, originOf, removeOnLeave, type Origin } from './edittext';
import { newTextObject } from './model.svelte';
import { snapDrop, snapPlacement } from './snap';

// Defined in engine/objects.ts, which the worker can import; the format row imports them from here.
export { SIZE_MAX, SIZE_MIN };

/** The object with `id` in the open document, or undefined. */
export function objectById(id: string | null): PageObject | undefined {
  return id === null ? undefined : session.edits.objects.find((o) => o.id === id);
}

/** A merge key is only unique per object: `key` scoped to `id` (undefined stays undefined, so the change doesn't merge). */
const scoped = (key: string | undefined, id: string): string | undefined => key && `${key}:${id}`;

/** The text box or comment with `id` in the open document, or undefined. Both are typed in and styled alike. */
function textualById(id: string | null): TextObject | CommentObject | undefined {
  const obj = objectById(id);
  return obj && (obj.type === 'text' || obj.type === 'comment') ? obj : undefined;
}

/** The item with `id` in the open document (an image or ink), or undefined. */
function itemById(id: string | null): ItemObject | undefined {
  const obj = objectById(id);
  return obj && isItem(obj) ? obj : undefined;
}

/** The shown size of page `index` (0-based) in points, or null without a document. */
function pageSize(index: number): { width: number; height: number } | null {
  const state = session.state;
  return state.kind === 'ready' ? (state.info.pages[index] ?? null) : null;
}

/** The shown size of `obj`'s page (points). */
function pageOf(obj: PageObject): { width: number; height: number } {
  return pageSize(obj.page) ?? { width: Infinity, height: Infinity };
}

/** `x, y` moved as little as possible to keep the box (or a comment's bubble) on its page (top-left first when it is larger). */
function clampToPage(obj: TextObject | CommentObject, x: number, y: number, width = outerSize(obj).width): { x: number; y: number } {
  const page = pageSize(obj.page);
  if (!page) return { x, y };
  const { height } = outerSize(obj);
  return {
    x: Math.max(0, Math.min(x, page.width - width)),
    y: Math.max(0, Math.min(y, page.height - height)),
  };
}

/**
 * Where a box must be to stay on its page, since the PDF clips what runs off it: a box growing past
 * the page's right edge gets a fixed width up to that edge, so its text wraps; one wider than the page
 * moves left; one running past the bottom moves up as far as the top allows.
 */
function fitOnPage(obj: TextObject | CommentObject): Pick<TextObject, 'x' | 'y' | 'width'> {
  const page = pageSize(obj.page);
  if (!page) return { x: obj.x, y: obj.y, width: obj.width };
  // An edited line of the page's own text never wraps and has no width: it is kept on its page by moving it.
  if (obj.type === 'text' && obj.source) return { ...clampToPage(obj, obj.x, obj.y), width: null };
  if (obj.type === 'comment') {
    // A bubble keeps its width (a bigger size may need more: the text must fit inside the padding) and moves
    // back onto the page instead; its height follows its text and a taller bubble moves up as far as the top allows.
    const width = Math.max(obj.style.size + 2 * BUBBLE_PAD, Math.min(obj.width, page.width));
    const height = outerSize({ ...obj, width }).height;
    return { x: Math.max(0, Math.min(obj.x, page.width - width)), y: Math.max(0, Math.min(obj.y, page.height - height)), width };
  }
  const x = Math.max(0, Math.min(obj.x, page.width));
  const room = page.width - x;
  let width = obj.width === null ? null : Math.min(obj.width, page.width);
  if (width === null ? layoutText(obj.text, obj.style, null).width > room : width > room) width = room;
  const layout = layoutText(obj.text, obj.style, width);
  return {
    x: Math.max(0, Math.min(x, page.width - layout.width)),
    y: Math.max(0, Math.min(obj.y, page.height - layout.height)),
    width,
  };
}

/**
 * A new empty box at `x, y` on `page`, being typed in. The tool returns to Select unless it was kept. Where the page's
 * form lines are already known (`session.peekRules`: placing never waits for them) and the click is on or just above
 * one, the box's first baseline goes onto that line instead (`snapPlacement`); `snap` false (Alt or Option held) places it
 * exactly at the click.
 */
export function placeText(page: number, x: number, y: number, snap = true): string {
  endEditing();
  const { style, color } = editor.lastStyle;
  const obj = { ...newTextObject(page, x, y), style: { ...style }, color };
  const rules = snap ? session.peekRules(page) : null;
  const layout = layoutFor(obj);
  const target = rules ? snapPlacement(rules, x, y, layout.lineHeight) : null;
  const at = clampToPage(obj, x, target === null ? y : target - layout.ascent);
  const placed = { ...obj, ...at };
  session.edits.add(placed, typingKey(placed.id));
  editor.selected = placed.id;
  editor.editing = placed.id;
  if (!editor.keepTool) editor.setTool('select');
  return placed.id;
}

/** The text box with `id` that is an edited line of the page's own text, or undefined. */
function sourceLineById(id: string | null): (TextObject & { source: NonNullable<TextObject['source']> }) | undefined {
  const obj = objectById(id);
  return obj?.type === 'text' && obj.source ? (obj as TextObject & { source: NonNullable<TextObject['source']> }) : undefined;
}

/**
 * Where edited line `obj` started: remembered when this tab made the edit, else read from the run it replaces if the
 * page's runs are known (a line read back from storage), else null.
 */
function originOfEdit(obj: TextObject): Origin | null {
  return originFor(obj, editor.origins, session.peekRuns(obj.page)?.runs);
}

/**
 * Starts editing the page's own text `run` of `page` (0-based; `fonts` are that page's `PageRuns.fonts`): the line that
 * already replaces it is selected and typed in, else a new edited line (see `editedTextObject`) is added, selected and
 * typed in, with the typing's merge key so adding it and typing in it are one step. The tool returns to Select unless it
 * was kept. `caretX` (points from the page's left) puts the caret at the character nearest it. Returns the line's id, or
 * '' when the model wouldn't take it.
 */
export function editRun(page: number, run: TextRun, fonts: Record<string, EmbeddedFont>, caretX?: number): string {
  endEditing();
  const existing = session.edits.objects.find((o) => o.type === 'text' && o.page === page && o.source?.key === run.key);
  let id: string;
  if (existing) id = existing.id;
  else {
    const obj = editedTextObject(page, run, fonts);
    // A source the model drops would leave a plain text box over the original text: never add that.
    if (!session.edits.add(obj, typingKey(obj.id))) return '';
    if (!sourceLineById(obj.id)) {
      session.edits.remove(obj.id, typingKey(obj.id));
      session.edits.seal();
      return '';
    }
    id = obj.id;
  }
  editor.origins.set(id, originOf(run));
  editor.caretHint = caretX === undefined ? null : { id, x: caretX };
  editor.selected = id;
  editor.editing = id;
  if (!editor.keepTool) editor.setTool('select');
  return id;
}

/**
 * Places a new empty comment on `page` with its tail pointing at `x, y` (kept on the page): the bubble above and
 * right of the tip, or below and left where the page has no room (`placeBubble`), `COMMENT_WIDTH` wide (the page's
 * width if narrower), in the style and colour of the last styled box and the last bubble fill. It is selected and
 * typed in, and the tool returns to Select unless it was kept. Returns its id, or null with no such page.
 */
export function placeComment(page: number, x: number, y: number): string | null {
  const size = pageSize(page);
  if (!size) return null;
  endEditing();
  const { style, color } = editor.lastStyle;
  const tip = { x: Math.max(0, Math.min(x, size.width)), y: Math.max(0, Math.min(y, size.height)) };
  const base: CommentObject = {
    id: newDocId(),
    type: 'comment',
    page,
    x: 0,
    y: 0,
    width: Math.max(style.size + 2 * BUBBLE_PAD, Math.min(COMMENT_WIDTH, size.width)),
    text: '',
    style: { ...style },
    color,
    fill: editor.lastBubbleFill,
    tailX: tip.x,
    tailY: tip.y,
  };
  const placed = { ...base, ...placeBubble(tip, outerSize(base), size) };
  session.edits.add(placed, typingKey(placed.id));
  editor.selected = placed.id;
  editor.editing = placed.id;
  if (!editor.keepTool) editor.setTool('select');
  return placed.id;
}

/** Moves comment `id`'s tail tip to `x, y` (kept on its page). The bubble stays. `mergeKey` names one drag. */
export function moveTail(id: string, x: number, y: number, mergeKey: string): void {
  const obj = objectById(id);
  if (!obj || obj.type !== 'comment') return;
  const size = pageOf(obj);
  session.edits.update(id, { tailX: Math.max(0, Math.min(x, size.width)), tailY: Math.max(0, Math.min(y, size.height)) }, mergeKey);
}

/**
 * Sets the selected comment's bubble colour: one step to undo per call (a run with the same `mergeKey`, a drag in
 * the custom colour picker, is one). What changed becomes the fill new comments take; a pick that leaves it as it
 * was changes nothing, that fill included. Anything else selected: nothing happens.
 */
export function setBubbleFill(color: string, mergeKey?: string): void {
  const obj = objectById(editor.selected);
  if (!obj || obj.type !== 'comment' || color === obj.fill) return;
  if (!session.edits.update(obj.id, { fill: color }, scoped(mergeKey, obj.id))) return;
  editor.lastBubbleFill = color;
}

/** `item`'s `x, y` moved the least that keeps its rotated bounds on its page (see `clampItem`). */
function keepItemOnPage(item: ItemObject): { x: number; y: number } {
  const page = pageSize(item.page);
  return page ? clampItem(item, page) : { x: item.x, y: item.y };
}

/** How wide a placed signature is, in points (2 in). */
const SIGNATURE_WIDTH = 144;

/** Where a new item goes: the visible centre of the page most on screen, else the middle of the first page. */
function placementSpot(): { page: number; x: number; y: number } | null {
  const seen = editor.viewCentre;
  if (seen && pageSize(seen.page)) return seen;
  const first = pageSize(0);
  return first ? { page: 0, x: first.width / 2, y: first.height / 2 } : null;
}

/** Adds `fields` as an item of `size` centred on `spot` (kept on its page), selected, and returns its id. */
function placeItem(
  fields: { type: 'image'; image: string; signature: boolean } | { type: 'ink'; color: string; strokes: Stroke[] },
  sizeOn: (page: { width: number; height: number }) => { width: number; height: number },
): string | null {
  const spot = placementSpot();
  const page = spot && pageSize(spot.page);
  if (!spot || !page) return null;
  const size = sizeOn(page);
  endEditing();
  const item = {
    ...fields,
    id: newDocId(),
    page: spot.page,
    x: spot.x - size.width / 2,
    y: spot.y - size.height / 2,
    width: size.width,
    height: size.height,
    rotation: 0,
  } as ItemObject;
  if (!session.edits.add({ ...item, ...keepItemOnPage(item) })) return null;
  editor.selected = item.id;
  editor.setTool('select');
  return item.id;
}

/** The size, in points, a picture of `width` by `height` px (or aspect) is placed at on `page`. */
function placedSize(page: { width: number; height: number }, width: number, height: number, signature: boolean) {
  if (signature) {
    const wide = Math.min(SIGNATURE_WIDTH, page.width);
    return fitItemSize(wide, (wide * height) / width, wide, page.height);
  }
  return fitItemSize(width, height, page.width / 2, page.height / 2);
}

/**
 * Places a prepared picture or signature, centred in the view, selected; the tool returns to Select.
 * Its bytes are written to storage first (when this document's edits are stored), so a reload right
 * after never finds the object without its picture. Resolves the new object's id, or null when it
 * wasn't placed (another document opened or this tab stopped editing meanwhile, or the object was rejected).
 */
async function placeImage(p: PreparedImage, opts: { signature: boolean }): Promise<string | null> {
  // Storing takes a while: another tab may have taken the document over meanwhile, and a picture added here would be lost.
  const changed = watchDocument();
  if (!(await session.storeImage(p)) || changed()) return null;
  return placeItem({ type: 'image', image: p.hash, signature: opts.signature }, (page) =>
    placedSize(page, p.width, p.height, opts.signature),
  );
}

/**
 * Whether the open document has changed since this call (another one opened, or this one closed) or
 * this tab may no longer edit it. Work that takes a while (preparing a photo, a dialog) checks it
 * before placing anything, and drops its result quietly when it is true.
 */
export function watchDocument(): () => boolean {
  const token = session.docToken;
  return () => session.docToken !== token || session.readOnly;
}

/** A picked file as a picture on the page; a file that can't be used shows a notice instead. Resolves the new object's id, or null when nothing was placed. */
export async function addImageFile(file: Blob): Promise<string | null> {
  // Preparing takes a while: a picture is only for the document that was open when it was picked,
  // and only while this tab may still edit it.
  const changed = watchDocument();
  if (changed()) return null;
  let prepared: PreparedImage;
  try {
    prepared = await prepareImage(file);
  } catch {
    if (!changed()) session.imageUnreadable();
    return null;
  }
  if (changed()) return null;
  return placeImage(prepared, { signature: false });
}

/** A picture from the clipboard (a screenshot, a copied image) as a picture on the page, as an image picked from a file. */
export function pastePicture(file: Blob): Promise<string | null> {
  return addImageFile(file);
}

/** The last copy this tab made, for the offset of the pastes of it (see `pasteObject`). */
let lastCopy: { copyId: string; docToken: number; page: number; pastes: number } | null = null;

/**
 * Remembers that this tab just put copy `copyId` of an object of `page` (0-based) on the clipboard. The pastes of that copy
 * in this document move 12 pt each from where it was; after a cut the first one lands exactly there.
 */
export function rememberCopy(copyId: string, page: number, cut: boolean): void {
  lastCopy = { copyId, docToken: session.docToken, page, pastes: cut ? -1 : 0 };
}

/**
 * The hash of a picture of a payload as this document can use it: the picture is kept (memory, and storage where edits are
 * stored) when this browser already holds that hash, else the payload's bytes (anyone can write anything there, a matching
 * hash proves nothing) are prepared as a picked file is, which gives them a hash of their own. Null when there is no picture
 * to use or the document changed meanwhile.
 */
async function pictureFor(picture: NonNullable<Payload['picture']>, changed: () => boolean): Promise<string | null> {
  const known = images.blob(picture.hash) ?? (await getImage(picture.hash).catch(() => null));
  if (changed()) return null;
  if (known) {
    const type = known.type === 'image/png' || known.type === 'image/jpeg' ? known.type : picture.type;
    const bytes = new Uint8Array(await known.arrayBuffer());
    if (changed()) return null;
    return (await session.storeImage({ hash: picture.hash, type, bytes })) && !changed() ? picture.hash : null;
  }
  if (!picture.data) return null;
  let prepared: PreparedImage;
  try {
    prepared = await prepareImage(new Blob([picture.data.slice()], { type: picture.type }));
  } catch {
    if (!changed()) session.imageUnreadable();
    return null;
  }
  if (changed()) return null;
  return (await session.storeImage(prepared)) && !changed() ? prepared.hash : null;
}

/**
 * Pastes a copied object (`readPayload`'s) as a new one: a fresh id, selected, the tool back to Select, one step to undo. It lands
 * 12 pt right and down from where it was when it is the last copy this tab made and its page is the one under the view's
 * centre (each paste of it a further 12 pt), else centred on the view; either way kept on the page and, when larger,
 * scaled down to it. A picture is found in memory or storage by its hash, else made from the payload's bytes. Resolves the new
 * id, or null when nothing was pasted (read-only, no picture, another document opened meanwhile, the model refused it).
 */
export async function pasteObject(p: Payload): Promise<string | null> {
  if (session.readOnly) return null;
  const changed = watchDocument();
  endEditing();
  let object = { ...p.object, id: newDocId() } as PageObject;
  if (object.type === 'image') {
    if (!p.picture) return null;
    const hash = await pictureFor(p.picture, changed);
    if (hash === null) return null;
    object = { ...object, image: hash };
  }
  if (changed()) return null;
  const spot = placementSpot();
  const size = spot && pageSize(spot.page);
  if (!spot || !size) return null;
  const cascade = lastCopy !== null && lastCopy.copyId === p.copyId && lastCopy.docToken === session.docToken && lastCopy.page === spot.page;
  // The step is counted once the paste is placed: a refused add leaves the next paste where this one would have landed.
  const at = cascade ? { step: lastCopy!.pastes + 1 } : { x: spot.x, y: spot.y };
  let placed = placeCopy(object, spot.page, size, at, object.type === 'text' || object.type === 'comment' ? outerSize(object) : undefined);
  if (placed.type === 'comment') {
    // `fitOnPage` can move the bubble (a taller one moves up): the tail moves with it, and stays on the page.
    const fit = fitOnPage(placed);
    placed = {
      ...placed,
      ...fit,
      tailX: Math.max(0, Math.min(placed.tailX + (fit.x - placed.x), size.width)),
      tailY: Math.max(0, Math.min(placed.tailY + (fit.y - placed.y), size.height)),
    } as PageObject;
  } else if (placed.type === 'text') placed = { ...placed, ...fitOnPage(placed) } as PageObject;
  if (!session.edits.add(placed)) return null;
  if (cascade) lastCopy!.pastes++;
  session.edits.seal();
  editor.selected = placed.id;
  editor.setTool('select');
  return placed.id;
}

/**
 * Pastes text as a new text box in the last used style, centred on the view, wrapped at the page's edge, selected (not typed
 * in). Resolves its id, or null for white space only, no document or a read-only tab.
 */
export function pasteText(text: string): string | null {
  if (session.readOnly) return null;
  // Over the limit the model refuses it, after laying out all of it for nothing.
  if (text.length > TEXT_MAX) return null;
  const clean = inputText(text);
  if (clean.trim() === '') return null;
  const spot = placementSpot();
  const size = spot && pageSize(spot.page);
  if (!spot || !size) return null;
  endEditing();
  const { style, color } = editor.lastStyle;
  const box = { ...newTextObject(spot.page, 0, 0), text: clean, style: { ...style }, color };
  let placed = placeCopy(box, spot.page, size, { x: spot.x, y: spot.y }, outerSize(box)) as TextObject;
  placed = { ...placed, ...fitOnPage(placed) };
  if (!session.edits.add(placed)) return null;
  session.edits.seal();
  editor.selected = placed.id;
  editor.setTool('select');
  return placed.id;
}

/**
 * Places drawn ink as a signature 144 pt wide, `aspect` (width over height) kept, centred in the
 * view and selected. Returns its id, or null when it wasn't placed.
 */
export function placeInk(strokes: Stroke[], aspect: number, color: string = INK_COLOURS[0]): string | null {
  return placeItem({ type: 'ink', color, strokes }, (page) => placedSize(page, aspect, 1, true));
}

/**
 * Places a signature drawn on the pad (`strokes` in the item's unit square, see `normalizeStrokes`) and
 * remembers it. Nothing happens when the document changed meanwhile (`stale`). Returns the new id.
 */
export function placeDrawnSignature(strokes: Stroke[], aspect: number, stale: () => boolean): string | null {
  if (stale()) return null;
  const id = placeInk(strokes, aspect);
  if (id) void rememberSignature({ id: newDocId(), kind: 'ink', strokes, aspect });
  return id;
}

/**
 * A photo of a signature with the paper removed, ready to preview. Null when there is nothing to
 * place: the document changed meanwhile (`stale`, quietly), the photo can't be read (a notice) or has
 * no ink in it (a notice).
 */
export async function prepareSignatureFile(file: Blob, stale: () => boolean): Promise<PreparedImage | null> {
  if (stale()) return null;
  let prepared: PreparedImage | null;
  try {
    prepared = await prepareSignaturePhoto(file);
  } catch {
    if (!stale()) session.imageUnreadable();
    return null;
  }
  if (stale()) return null;
  if (!prepared) session.noInkFound();
  return prepared;
}

/** Places a cleaned signature photo (from `prepareSignatureFile`) and remembers it. Returns the new id, or null. */
export async function placePhotoSignature(p: PreparedImage, stale: () => boolean): Promise<string | null> {
  if (stale()) return null;
  const id = await placeImage(p, { signature: true });
  // The picture is kept for the signature even where the document's own edits aren't stored (a password document).
  if (id && (await putImage(p.hash, p.type, new Blob([p.bytes.slice()], { type: p.type })))) {
    await rememberSignature({ id: newDocId(), kind: 'image', image: p.hash, aspect: p.width / p.height });
  }
  return id;
}

/** Places a copy of a remembered signature and moves it to the front of the list. */
export async function placeRememberedSignature(sig: RememberedSignature, stale: () => boolean): Promise<string | null> {
  if (stale()) return null;
  let id: string | null;
  if (sig.kind === 'ink') {
    id = placeInk(sig.strokes, sig.aspect);
  } else {
    const blob = await getImage(sig.image);
    if (stale()) return null;
    if (!blob || (blob.type !== 'image/png' && blob.type !== 'image/jpeg')) {
      // Its picture is gone from storage: nothing to reuse, so it leaves the list.
      await forgetSignature(sig.id);
      return null;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Only the picture's aspect matters for its placed size, and a signature keeps its own.
    id = await placeImage({ hash: sig.image, type: blob.type, bytes, width: sig.aspect, height: 1 }, { signature: true });
  }
  if (id) await rememberSignature(sig);
  return id;
}

/** Adds a placed shape, line, redaction or whiteout, selects it, and returns the tool to Select unless it was kept. Its id, or null if refused. */
function addPlaced(obj: ShapeObject | LineObject | RedactObject): string | null {
  if (!session.edits.add(obj)) return null;
  editor.selected = obj.id;
  if (!editor.keepTool) editor.setTool('select');
  return obj.id;
}

/** How big a placed shape is, in points: a circle 72 across, the others 96 by 64 (a line or arrow is 96 long). */
const PLACED_SIZE: Record<ShapeKind, { width: number; height: number }> = {
  rectangle: { width: 96, height: 64 },
  ellipse: { width: 72, height: 72 },
  triangle: { width: 96, height: 64 },
};
const PLACED_LINE = 96;

/**
 * Places the armed shape (`editor.shapeKind`) at the default size centred on `x, y` of `page` (kept on
 * it), in the style of the last shape styled. It is selected and the tool returns to Select unless it was
 * kept. Returns its id, or null when it wasn't placed.
 */
export function placeShape(page: number, x: number, y: number): string | null {
  const size = pageSize(page);
  if (!size) return null;
  endEditing();
  const kind = editor.shapeKind;
  const { stroke, thickness, fill } = editor.lastShapeStyle;
  if (kind === 'line' || kind === 'arrow') {
    const ends = clampLine({ x1: x - PLACED_LINE / 2, y1: y, x2: x + PLACED_LINE / 2, y2: y }, size);
    return addPlaced({ type: 'line', id: newDocId(), page, arrow: kind === 'arrow', ...ends, stroke, thickness });
  }
  const { width, height } = PLACED_SIZE[kind];
  const box = { type: 'shape', id: newDocId(), page, kind, x: x - width / 2, y: y - height / 2, width, height, rotation: 0, stroke, thickness, fill } as const;
  return addPlaced({ ...box, ...clampItem(box, size) });
}

/**
 * Draws the armed shape from the press at `x1, y1` to the release at `x2, y2` on `page`: a box from the
 * two corners (square with `shift`), or a line between the points (snapped to 45 degrees with `shift`),
 * both kept on the page. A drag under the minimum size is a click: the default shape goes at the press
 * point. Returns the new id, or null when nothing was placed.
 */
export function drawShape(page: number, x1: number, y1: number, x2: number, y2: number, shift: boolean): string | null {
  const size = pageSize(page);
  if (!size) return null;
  const kind = editor.shapeKind;
  if (kind === 'line' || kind === 'arrow') {
    const ends = dragLine(x1, y1, x2, y2, shift, size);
    if (!ends) return placeShape(page, x1, y1);
    endEditing();
    const { stroke, thickness } = editor.lastShapeStyle;
    return addPlaced({ type: 'line', id: newDocId(), page, arrow: kind === 'arrow', ...ends, stroke, thickness });
  }
  const box = dragBox(x1, y1, x2, y2, shift, size);
  if (!box) return placeShape(page, x1, y1);
  endEditing();
  const { stroke, thickness, fill } = editor.lastShapeStyle;
  return addPlaced({ type: 'shape', id: newDocId(), page, kind, ...box, rotation: 0, stroke, thickness, fill });
}

/** The fill a box of `kind` gets: a Redact's last colour, a Whiteout's always white. */
const fillOf = (kind: RedactObject['kind']): string => (kind === 'whiteout' ? WHITEOUT_FILL : editor.lastRedactFill);

/**
 * Places the armed box (`editor.redactKind`) at `REDACT_PLACED` size centred on `x, y` of `page` (kept on it).
 * A Redact is filled with the last Redact fill, a Whiteout with white. It is selected and the tool returns to
 * Select unless it was kept. Returns its id, or null when it wasn't placed.
 */
export function placeRedaction(page: number, x: number, y: number): string | null {
  const size = pageSize(page);
  if (!size) return null;
  endEditing();
  const kind = editor.redactKind;
  const { width, height } = REDACT_PLACED;
  const box = { x: x - width / 2, y: y - height / 2, width, height };
  return addPlaced({ type: 'redact', id: newDocId(), page, kind, ...box, ...clampBox(box, size), fill: fillOf(kind) });
}

/**
 * Draws the armed box from the press at `x1, y1` to the release at `x2, y2` on `page`, kept on it. A drag under
 * `REDACT_MIN` on a side is a click: the default box goes at the press point. Returns the new id, or null when
 * nothing was placed.
 */
export function drawRedaction(page: number, x1: number, y1: number, x2: number, y2: number): string | null {
  const size = pageSize(page);
  if (!size) return null;
  const box = dragBox(x1, y1, x2, y2, false, size, REDACT_MIN);
  if (!box) return placeRedaction(page, x1, y1);
  endEditing();
  const kind = editor.redactKind;
  return addPlaced({ type: 'redact', id: newDocId(), page, kind, ...box, fill: fillOf(kind) });
}

/** The box a resize drag started from, by the drag's merge key: every move of a drag is measured from it. */
let redactStart: { key: string; box: RedactObject } | null = null;

/**
 * Resizes box `id` by dragging `corner` by `dx, dy` points (view space) from where the drag began: free, the
 * opposite corner fixed, each side at least `REDACT_MIN`, kept on the page. `mergeKey` names one drag.
 */
export function resizeRedaction(id: string, corner: Corner, dx: number, dy: number, mergeKey: string): void {
  const current = objectById(id);
  if (!current || !isRedact(current)) return;
  if (redactStart?.key !== mergeKey) redactStart = { key: mergeKey, box: current };
  session.edits.update(id, resizeBox(redactStart.box, corner, dx, dy, REDACT_MIN, pageOf(current)), mergeKey);
}

/**
 * Sets the selected Redact's fill: one step to undo per call (a run with the same `mergeKey`, a drag in the custom
 * colour picker, is one). What changed becomes the fill the next Redact takes; a pick that leaves it as it was
 * changes nothing, that fill included. A Whiteout is always white, and anything else selected: nothing happens.
 */
export function setRedactFill(color: string, mergeKey?: string): void {
  const obj = objectById(editor.selected);
  if (!obj || !isRedact(obj) || obj.kind !== 'redact' || color === obj.fill) return;
  if (!session.edits.update(obj.id, { fill: color }, scoped(mergeKey, obj.id))) return;
  editor.lastRedactFill = color;
}

/** Merge keys of strokes: one per stroke, so each is its own step to undo. */
let strokeSerial = 0;

/**
 * Adds a pen or highlighter stroke (`points` in view space with pressure) to `page`: the stroke is thinned
 * and kept on the page, then it joins the group the last stroke made while that object is unchanged since
 * and has room (see `canJoin`), else it starts a new object in the tool's last style. Each stroke is one
 * step to undo. Nothing is selected and the tool stays armed. Returns the object's id, or null when
 * nothing was added.
 */
export function addStroke(page: number, points: ViewStroke, highlighter: boolean): string | null {
  const size = pageSize(page);
  if (!size) return null;
  const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
  // A highlighter has no pressure: the stored 0.5 is what a mouse gives too.
  // A stroke still over the most a file may hold after thinning is sampled down to it, not dropped.
  const stroke = limitPoints(
    thinStroke(points.map(([x, y, p]) => [clamp(x, size.width), clamp(y, size.height), highlighter ? 0.5 : p] as [number, number, number])),
    POINTS_MAX,
  );
  if (stroke.length === 0) return null;
  const { color, thickness } = highlighter ? editor.lastHighlighterStyle : editor.lastPenStyle;
  const style = { color, thickness, highlighter };
  const group = editor.penGroup;
  let id: string | null = null;
  // Only the object the last stroke left, still exactly as it left it (the model replaces an object on every change).
  if (group && objectById(group.id) === group && canJoin(group, style, page, stroke.length)) {
    const geometry = growPen(group, stroke, style);
    if (session.edits.update(group.id, geometry, `stroke:${group.id}:${++strokeSerial}`)) id = group.id;
  }
  if (id === null) {
    const obj: PenObject = { id: newDocId(), type: 'pen', page, rotation: 0, highlighter, color, thickness, ...penGeometry([stroke], style) };
    if (!session.edits.add(obj)) return null;
    id = obj.id;
  }
  const made = objectById(id);
  editor.penGroup = made?.type === 'pen' ? made : null;
  return id;
}

/**
 * Sets the selected drawing's colour and weight: one step to undo per call (a run with the same
 * `mergeKey`, a drag in the custom colour picker, is one). What changed becomes the style the next strokes
 * of its tool take; a pick that leaves it as it was changes nothing, that style included. Anything else
 * selected: nothing happens.
 */
export function setPenStyle(patch: Partial<{ color: string; thickness: number }>, mergeKey?: string): void {
  const obj = objectById(editor.selected);
  if (!obj || obj.type !== 'pen') return;
  const next: Partial<{ color: string; thickness: number }> = {};
  if (patch.color !== undefined && patch.color !== obj.color) next.color = patch.color;
  if (patch.thickness !== undefined && patch.thickness !== obj.thickness) next.thickness = patch.thickness;
  if (Object.keys(next).length === 0) return;
  if (!session.edits.update(obj.id, next, scoped(mergeKey, obj.id))) return;
  if (obj.highlighter) editor.lastHighlighterStyle = { ...editor.lastHighlighterStyle, ...next };
  else editor.lastPenStyle = { ...editor.lastPenStyle, ...next };
}

/**
 * Sets the armed Pen's or Highlighter's colour and weight for the next strokes, or the armed Markup tool's
 * colour for the next marks of its kind (a weight means nothing there): no step to undo. Another tool armed:
 * nothing happens.
 */
export function setToolStyle(patch: Partial<{ color: string; thickness: number }>): void {
  if (editor.tool === 'pen') editor.lastPenStyle = { ...editor.lastPenStyle, ...patch };
  else if (editor.tool === 'highlighter') editor.lastHighlighterStyle = { ...editor.lastHighlighterStyle, ...patch };
  else if (editor.tool === 'markup' && patch.color !== undefined) {
    if (editor.markupKind === 'highlight') editor.lastHighlightColor = patch.color;
    else editor.lastLineMarkColor = patch.color;
  }
}

/** Arms a drawing or markup tool: typing ends and the selection clears, so the tool's options and a box's bar never show together. */
export function armTool(tool: Tool, keep = false): void {
  endEditing();
  editor.selected = null;
  editor.setTool(tool, keep);
}

/** Arms the Markup tool for `kind` (highlight, underline or strike-out): the next marks are of that kind. */
export function armMarkup(kind: MarkupKind): void {
  editor.markupKind = kind;
  armTool('markup');
}

/** The colour the next mark of `kind` gets. */
export const markupColorOf = (kind: MarkupKind): string => (kind === 'highlight' ? editor.lastHighlightColor : editor.lastLineMarkColor);

/**
 * Marks `quads` (one per line, see `selectQuads` and `wordQuads`) on `page` with the armed kind, in that kind's
 * last colour: one step to undo. Nothing is selected and the tool stays armed. Returns the object's id, or null
 * when there were no quads or the model wouldn't take them.
 */
function placeMarkup(page: number, quads: Quad[], kind: MarkupKind = editor.markupKind): string | null {
  if (quads.length === 0) return null;
  const obj: MarkupObject = { id: newDocId(), type: 'markup', page, kind, color: markupColorOf(kind), quads: quads.slice(0, MARKUP_QUADS_MAX) };
  return session.edits.add(obj) ? obj.id : null;
}

/**
 * The characters of page `index` for marking (cached by the session). A page with no text shows the notice that
 * says so. Null when the document changed, or this tab may no longer edit it, while the text was being read
 * (nothing should be marked then), and when the read failed (nothing is said about the page).
 */
export async function markText(index: number): Promise<PageText | null> {
  const changed = watchDocument();
  const text = await session.pageText(index);
  // Null: the read failed. That says nothing about the page, so no notice; the next press reads it again.
  if (changed() || text === null) return null;
  if (text.lines.length === 0) session.noTextToMark();
  return text;
}

/**
 * Marks the text a drag covers on page `index`, from `from` to `to` (points, view space), or, without `to`, the
 * word at `from` (a click or tap), with `kind` (the armed kind when called, which a press passes so a change of
 * kind while its text is being read doesn't change the mark). One step to undo; returns the new mark's id or null
 * when nothing was marked (no text there, the document changed meanwhile, or the Markup tool was disarmed).
 */
export async function markPage(
  index: number,
  from: { x: number; y: number },
  to?: { x: number; y: number },
  kind: MarkupKind = editor.markupKind,
): Promise<string | null> {
  const text = await markText(index);
  if (!text || editor.tool !== 'markup') return null;
  return placeMarkup(index, to ? selectQuads(text, from, to) : wordQuads(text, from), kind);
}

/**
 * Sets the selected mark's colour: one step to undo per call (a run with the same `mergeKey`, a drag in the
 * custom colour picker, is one). What changed becomes the colour the next marks of its kind take; a pick that
 * leaves it as it was changes nothing, that colour included. Anything else selected: nothing happens.
 */
export function setMarkupColor(color: string, mergeKey?: string): void {
  const obj = objectById(editor.selected);
  if (!obj || obj.type !== 'markup' || color === obj.color) return;
  if (!session.edits.update(obj.id, { color }, scoped(mergeKey, obj.id))) return;
  if (obj.kind === 'highlight') editor.lastHighlightColor = color;
  else editor.lastLineMarkColor = color;
}

/** Turns the selected item a quarter turn clockwise (90) or anticlockwise (-90), staying on its page. */
export function rotateBy(deg: 90 | -90): void {
  const obj = itemById(editor.selected);
  if (obj) turnTo(obj, obj.rotation + deg);
}

/** Sets `id`'s rotation (degrees clockwise, any value) about its centre, kept on its page. `mergeKey` names one drag. */
export function rotateTo(id: string, deg: number, mergeKey: string): void {
  const obj = itemById(id);
  if (obj) turnTo(obj, deg, mergeKey);
}

function turnTo(obj: ItemObject, deg: number, mergeKey?: string): void {
  const rotation = normalizeRotation(deg);
  session.edits.update(obj.id, { rotation, ...keepItemOnPage({ ...obj, rotation }) }, mergeKey);
}

/** The item a resize drag started from, by the drag's merge key: every move of a drag is measured from it. */
let resizeStart: { key: string; item: ItemObject } | null = null;

/**
 * Resizes `id` by dragging `corner` by `dx, dy` points (view space) from where the drag began, the
 * opposite corner fixed, then kept on the page. With `lock` (pictures and ink, and a shape while Shift
 * is held) the aspect ratio is kept; without it each side follows the drag. `mergeKey` names one drag.
 */
export function resizeItem(id: string, corner: Corner, dx: number, dy: number, mergeKey: string, lock = true): void {
  const current = itemById(id);
  if (!current) return;
  if (resizeStart?.key !== mergeKey) resizeStart = { key: mergeKey, item: current };
  const start = resizeStart.item;
  const box = resizeFromCorner(start, corner, dx, dy, lock);
  session.edits.update(id, { ...box, ...keepItemOnPage({ ...start, ...box }) }, mergeKey);
}

/** Ends a drag, resize or rotate: the objects a resize measured from are let go, so the next gesture measures from the object as it is then. */
export function endGesture(): void {
  resizeStart = null;
  redactStart = null;
}

/** Sets the selected ink's colour: one step to undo. Anything else selected: nothing happens. */
export function setInkColor(color: string): void {
  const obj = itemById(editor.selected);
  if (obj?.type === 'ink') session.edits.update(obj.id, { color });
}

/**
 * Sets the selected shape's or line's line colour, thickness and fill: one step to undo per call (a
 * run with the same `mergeKey`, such as a drag in the custom colour picker, is one). A line has no fill, so
 * it ignores one. What changed becomes the style new shapes take; a pick that leaves the object as it was
 * changes nothing, the style for new shapes included. Anything else selected: nothing happens.
 */
export function setShapeStyle(patch: Partial<{ stroke: string; thickness: number; fill: string | null }>, mergeKey?: string): void {
  const obj = objectById(editor.selected);
  if (!obj || (obj.type !== 'shape' && obj.type !== 'line')) return;
  const next: Partial<{ stroke: string; thickness: number; fill: string | null }> = {};
  if (patch.stroke !== undefined && patch.stroke !== obj.stroke) next.stroke = patch.stroke;
  if (patch.thickness !== undefined && patch.thickness !== obj.thickness) next.thickness = patch.thickness;
  if (obj.type === 'shape' && patch.fill !== undefined && patch.fill !== obj.fill) next.fill = patch.fill;
  if (Object.keys(next).length === 0) return;
  if (!session.edits.update(obj.id, next, scoped(mergeKey, obj.id))) return;
  editor.lastShapeStyle = { ...editor.lastShapeStyle, ...next };
}

/** Selects `id` (ending typing in another box). */
export function select(id: string): void {
  if (editor.editing !== null && editor.editing !== id) endEditing();
  editor.selected = id;
}

/** Clears the selection, ending any typing. */
export function deselect(): void {
  endEditing();
  editor.selected = null;
}

/** Starts typing in `id`. */
export function startEditing(id: string): void {
  select(id);
  editor.editing = id;
}

/** Ends the run of changes that share a merge key (a drag in the custom colour picker), so the next change is a step of its own. */
export function sealHistory(): void {
  session.edits.seal();
}

/**
 * Ends typing in the box being edited: what was typed becomes one step to undo, and a box left
 * empty is removed (merged into the same step, so an empty box that was just placed leaves nothing).
 */
export function endEditing(): void {
  const id = editor.editing;
  if (id === null) return;
  editor.commit();
  editor.editing = null;
  const obj = textualById(id);
  // An edited line of the page's own text is kept when empty (it deletes the original), and removed when it still says
  // what the page did, so clicking a line and leaving it changes nothing.
  const line = sourceLineById(id);
  editor.caretHint = null;
  if (obj && removeOnLeave(obj, line ? originOfEdit(line) : null)) {
    session.edits.remove(id, typingKey(id));
    editor.origins.delete(id);
    if (editor.selected === id) editor.selected = null;
  }
  session.edits.seal();
}

/** Replaces the typed text of `id` (one step per editing session). */
export function setText(id: string, text: string): void {
  const obj = textualById(id);
  if (!obj) return;
  if (obj.type === 'text' && obj.source) {
    // One line, new lines read as spaces; its anchor edge stays where it was as the width changes.
    const next = { ...obj, text: inputText(text).replace(/[\r\n]/g, ' ') };
    const at = fitOnPage({ ...next, x: anchoredX(obj, next) });
    session.edits.update(id, { text: next.text, x: at.x, y: at.y }, typingKey(id));
    return;
  }
  session.edits.update(id, { text, ...fitOnPage({ ...obj, text: inputText(text) }) }, typingKey(id));
}

/**
 * Changes the selected box's style (nothing selected: nothing happens), and new boxes take that style
 * from then on. `mergeKey` groups a run of changes (typing a size, dragging the colour picker).
 */
export function setStyle(patch: Partial<TextStyle>, mergeKey?: string): void {
  const obj = textualById(editor.selected);
  if (!obj) return;
  if (obj.type === 'text' && obj.source) {
    // An edited line keeps the original's look: only its size changes, about the baseline and the anchor edge.
    const size = patch.size ?? obj.style.size;
    if (size === obj.style.size || size < SIZE_MIN || size > SIZE_MAX || !Number.isFinite(size)) return;
    const next = { ...obj, style: { ...obj.style, size }, y: obj.y + (obj.source.ascent * obj.style.size - obj.source.ascent * size) };
    const at = fitOnPage({ ...next, x: anchoredX(obj, next) });
    session.edits.update(obj.id, { style: next.style, x: at.x, y: at.y }, scoped(mergeKey, obj.id));
    return;
  }
  const style = { ...obj.style, ...patch };
  if (style.size < SIZE_MIN || style.size > SIZE_MAX || !Number.isFinite(style.size)) return;
  // New boxes take the style only when this really changed the box (a pick of what it already has, or a refused one, changes nothing).
  const before = session.edits.revision;
  session.edits.update(obj.id, { style, ...fitOnPage({ ...obj, style }) }, scoped(mergeKey, obj.id));
  if (session.edits.revision === before) return;
  editor.lastStyle = { style: { ...style }, color: obj.color };
}

/** Underlines the selected box, or stops underlining it (Cmd+U or Ctrl+U, also while typing). */
export function toggleUnderline(): boolean {
  const obj = textualById(editor.selected);
  // An edited line of the page's own text keeps the original's look: the browser keeps the shortcut.
  if (!obj || (obj.type === 'text' && obj.source)) return false;
  setStyle({ underline: !obj.style.underline });
  return true;
}

/** Colours the selected box (nothing selected: nothing happens), and new boxes take that colour. */
export function setColor(color: string, mergeKey?: string): void {
  const obj = textualById(editor.selected);
  if (!obj) return;
  const before = session.edits.revision;
  session.edits.update(obj.id, { color }, scoped(mergeKey, obj.id));
  // Only a real change counts, and new boxes don't take an edited line's colour: it is the page's own.
  if (session.edits.revision === before || (obj.type === 'text' && obj.source)) return;
  editor.lastStyle = { style: { ...obj.style }, color };
}

/** Moves the selected box by `dx, dy` points, staying on its page. Consecutive nudges are one step. */
export function nudge(dx: number, dy: number): void {
  const obj = objectById(editor.selected);
  if (!obj) return;
  if (isItem(obj)) {
    session.edits.update(obj.id, keepItemOnPage({ ...obj, x: obj.x + dx, y: obj.y + dy }), `nudge:${obj.id}`);
    return;
  }
  if (isLine(obj)) {
    const ends = clampLine({ x1: obj.x1 + dx, y1: obj.y1 + dy, x2: obj.x2 + dx, y2: obj.y2 + dy }, pageOf(obj));
    session.edits.update(obj.id, ends, `nudge:${obj.id}`);
    return;
  }
  if (isRedact(obj)) {
    session.edits.update(obj.id, clampBox({ ...obj, x: obj.x + dx, y: obj.y + dy }, pageOf(obj)), `nudge:${obj.id}`);
    return;
  }
  // Marks belong to their text and never move. A comment's bubble moves; its tail tip stays where it points.
  if (obj.type !== 'text' && obj.type !== 'comment') return;
  session.edits.update(obj.id, clampToPage(obj, obj.x + dx, obj.y + dy), `nudge:${obj.id}`);
}

/**
 * Moves `id` to `x, y` (clamped to its page), `x, y` being its top-left (a line's: the top-left of the
 * box around its ends, which both ends move with). `mergeKey` names one drag.
 */
export function moveTo(id: string, x: number, y: number, mergeKey: string): void {
  const obj = objectById(id);
  if (!obj) return;
  if (isItem(obj)) {
    session.edits.update(id, keepItemOnPage({ ...obj, x, y }), mergeKey);
    return;
  }
  if (isLine(obj)) {
    const dx = x - Math.min(obj.x1, obj.x2);
    const dy = y - Math.min(obj.y1, obj.y2);
    const ends = clampLine({ x1: obj.x1 + dx, y1: obj.y1 + dy, x2: obj.x2 + dx, y2: obj.y2 + dy }, pageOf(obj));
    session.edits.update(id, ends, mergeKey);
    return;
  }
  if (isRedact(obj)) {
    session.edits.update(id, clampBox({ ...obj, x, y }, pageOf(obj)), mergeKey);
    return;
  }
  if (obj.type !== 'text' && obj.type !== 'comment') return;
  session.edits.update(id, clampToPage(obj, x, y), mergeKey);
}

/**
 * Puts the first baseline of text box `id` on a form line when it is within `SNAP` of one (`snapDrop`), as the last
 * part of a drag: `mergeKey` is the drag's, so the snap and the drag are one undo step. Does nothing for anything
 * but a text box, while the page's lines aren't known (`session.peekRules`), or when no line is near. Nudges never call it.
 */
export function snapText(id: string, mergeKey: string): void {
  const obj = objectById(id);
  if (!obj || obj.type !== 'text' || obj.source) return;
  const rules = session.peekRules(obj.page);
  if (!rules) return;
  const { ascent } = layoutFor(obj);
  const target = snapDrop(rules, obj.x, obj.y + ascent);
  if (target === null) return;
  const { y } = clampToPage(obj, obj.x, target - ascent);
  if (y !== obj.y) session.edits.update(id, { y }, mergeKey);
}

/**
 * Moves one end of line `id` to `x, y`, kept on the page and, with `shift`, snapped to 45 degrees about
 * the other end (the line shortened where the snapped end would pass the page's edge). A move that would
 * leave the line under `LINE_MIN` long is ignored. `mergeKey` names one drag.
 */
export function moveLineEnd(id: string, end: 1 | 2, x: number, y: number, shift: boolean, mergeKey: string): void {
  const obj = objectById(id);
  if (!obj || !isLine(obj)) return;
  const [fx, fy] = end === 1 ? [obj.x2, obj.y2] : [obj.x1, obj.y1];
  // Drawn from the fixed end, as a new line is, so a snapped end keeps its angle at the page's edge.
  const moved = dragLine(fx, fy, x, y, shift, pageOf(obj));
  if (!moved) return;
  session.edits.update(id, end === 1 ? { x1: moved.x2, y1: moved.y2 } : { x2: moved.x2, y2: moved.y2 }, mergeKey);
}

/** Sets `id`'s left edge and fixed width (both in points), kept on its page. `mergeKey` names one drag. */
export function resize(id: string, x: number, width: number, mergeKey: string): void {
  const obj = textualById(id);
  if (!obj || (obj.type === 'text' && obj.source)) return;
  session.edits.update(id, fitOnPage({ ...obj, x, width }), mergeKey);
}

/** Removes the selected box. */
export function removeSelected(): void {
  const id = editor.selected;
  if (id === null) return;
  editor.editing = null;
  editor.selected = null;
  editor.origins.delete(id);
  session.edits.remove(id);
  session.edits.seal();
}

export function undo(): void {
  editor.commit();
  session.edits.undo();
  forgetMissing();
}

export function redo(): void {
  editor.commit();
  session.edits.redo();
  forgetMissing();
}

/**
 * Reset to original: ends typing (the text typed so far is taken in first), clears the selection and puts the
 * document back as it was last saved, all as one step to undo. Nothing happens when there is nothing to reset.
 */
export function resetToOriginal(): void {
  endEditing();
  editor.selected = null;
  session.resetToSaved();
  forgetMissing();
}

/** Drops a selection whose object no longer exists (undone, or removed). */
export function forgetMissing(): void {
  if (editor.selected !== null && !objectById(editor.selected)) {
    editor.selected = null;
    editor.editing = null;
  }
}

/**
 * Sets form field `name` to `value`, undoable: consecutive calls with one `mergeKey` (typing) are one step.
 * False when nothing was set: another tab edits the document, or the model refuses the value (too long).
 */
export function setFieldValue(name: string, value: string, mergeKey?: string): boolean {
  if (session.readOnly) return false;
  return session.edits.setField(name, value, mergeKey);
}

/** Ends the stretch of typing in a field, so the next change is a step of its own. */
export function sealFieldTyping(): void {
  session.edits.seal();
}
