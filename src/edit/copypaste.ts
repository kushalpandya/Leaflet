// SPDX-License-Identifier: AGPL-3.0-only
// Cut, Copy and Paste through the system clipboard: the document's `copy`, `cut` and `paste` events (they carry the
// clipboard's data and need no permission), and the code the buttons share with them. What goes on the clipboard and where
// a paste lands is `clipboard.ts`; what it does to the document is `actions.ts`.
import { flushSync } from 'svelte';
import copy from '../app/copy';
import { session } from '../app/session.svelte';
import { images } from '../images/cache.svelte';
import { newDocId } from '../recents/address';
import { objectById, pasteObject, pastePicture, pasteText, rememberCopy, removeSelected, watchDocument } from './actions';
import { canCopy, copyableObject, PAYLOAD_MAX, payloadHtml, plainTextOf, readPayload, type Payload, type PayloadPicture } from './clipboard';
import { editor } from './editor.svelte';
import { isTypingTarget } from './shortcuts';

/** What a paste brings: the clipboard's HTML and plain text, and its first picture file. */
export type ClipSource = { html?: string; text?: string; image?: Blob };

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/gif'];

/** Plain text from pasted HTML: its text, with a new line after each line break and block. */
export function htmlText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) out += (node as Text).data.replace(/\s+/g, ' ');
    for (const child of node.childNodes) walk(child);
    if (node.nodeName === 'BR' || /^(P|DIV|LI|H[1-6]|TR|BLOCKQUOTE|PRE)$/.test(node.nodeName)) out += '\n';
  };
  walk(doc.body);
  return out.replace(/ *\n */g, '\n').replace(/^\s+|\s+$/g, '');
}

/** What a paste event carries: the HTML, the plain text and the first picture file (among `files`, else among the items). */
export function sourceOf(data: DataTransfer): ClipSource {
  const src: ClipSource = {};
  const html = data.getData('text/html');
  const text = data.getData('text/plain');
  if (html) src.html = html;
  if (text) src.text = text;
  const files = [...(data.files ?? [])];
  for (const item of data.items ?? []) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  const image = files.find((f) => IMAGE_TYPES.includes(f.type.toLowerCase()));
  if (image) src.image = image;
  return src;
}

// The encoded bytes of the selected picture, ready before Copy is pressed: a copy event has to write its data
// synchronously, and reading a picture from memory or storage is not.
const PICTURES_KEPT = 4;
const pictures = new Map<string, { type: PayloadPicture['type']; bytes: Uint8Array }>();

/** The selected picture's bytes if `preparePicture` has read them, else undefined. */
export function pictureData(hash: string): Uint8Array | undefined {
  return pictures.get(hash)?.bytes;
}

/** Reads picture `hash` into the small cache `pictureData` answers from (the last four). A picture nowhere to be found is marked missing by the image cache. */
export function preparePicture(hash: string): void {
  if (pictures.has(hash)) return;
  void images
    .bytes(hash)
    .then((bytes) => {
      if (!bytes || pictures.has(hash)) return;
      const type = images.blob(hash)?.type === 'image/png' ? 'image/png' : 'image/jpeg';
      pictures.set(hash, { type, bytes });
      while (pictures.size > PICTURES_KEPT) pictures.delete(pictures.keys().next().value as string);
    })
    .catch(() => {});
}

/** Tells assistive technology `text` through the page's polite live region, and clears it again after two seconds. */
let clearAnnouncement = 0;
export function announce(text: string): void {
  const region = document.getElementById('clipboard-status');
  if (!region) return;
  region.textContent = text;
  clearTimeout(clearAnnouncement);
  clearAnnouncement = window.setTimeout(() => (region.textContent = ''), 2000);
}

/** The copy of the selected object: `null` when nothing copyable is selected, else its payload (a picture without its bytes yet) and plain text. */
function selectedCopy(): { payload: Payload; plain: string } | null {
  const obj = objectById(editor.selected);
  if (!obj || !canCopy(obj)) return null;
  const object = copyableObject(obj);
  const payload: Payload = { copyId: newDocId(), object, fromPage: obj.page };
  if (object.type === 'image') payload.picture = { hash: object.image, type: 'image/jpeg' };
  return { payload, plain: plainTextOf(object) };
}

/** `copySelected`'s answer: written, bytes of the picture not ready (use the asynchronous clipboard), or nothing was or could be copied. */
export type CopyOutcome = 'written' | 'wait' | 'nothing';

/** What Copy does once its data is on the clipboard: remember it, and Cut removes the object (as Delete does), Copy announces itself. */
function copied(payload: Payload, cut: boolean): void {
  rememberCopy(payload.copyId, payload.fromPage, cut);
  if (cut) removeSelected();
  else announce(copy.copied);
}

/** Copy (or Cut) of the selected object into a copy event's `data`, as `copySelected`, with the reason it wrote nothing. */
export function copyOutcome(data: DataTransfer, cut: boolean): CopyOutcome {
  const c = selectedCopy();
  if (!c) return 'nothing';
  if (c.payload.object.type === 'image') {
    const hash = c.payload.object.image;
    const kept = pictures.get(hash);
    if (!kept) {
      // Nowhere to be found: copying nothing is better than a picture that pastes as a placeholder.
      if (images.missing(hash)) {
        session.imageMissing();
        return 'nothing';
      }
      return 'wait';
    }
    c.payload.picture = { hash, type: kept.type, data: kept.bytes };
  }
  data.setData('text/html', payloadHtml(c.payload, c.plain));
  if (c.plain !== '') data.setData('text/plain', c.plain);
  copied(c.payload, cut);
  return 'written';
}

/**
 * Puts the selected object on `data` (a copy or cut event's clipboard data): Leaflet's payload as HTML and, for text, its plain
 * text; then remembers the copy and, for a cut, removes the object. True when it did. False when it didn't: nothing copyable is
 * selected, the picture is nowhere (a notice shows), or the picture's bytes aren't ready yet (`copyViaClipboard` then does it).
 */
export function copySelected(data: DataTransfer, cut: boolean): boolean {
  return copyOutcome(data, cut) === 'written';
}

/**
 * Copy (or Cut) of the selected object through the asynchronous clipboard, for a picture whose bytes weren't ready when a
 * copy event fired and for the buttons where the browser has no copy event. The HTML is a promise, so the write starts inside
 * the gesture. Resolves whether it wrote; a picture nowhere shows its notice. A cut removes the object only if the same document is
 * still open and the same object still selected.
 */
export async function copyViaClipboard(cut: boolean): Promise<boolean> {
  const c = selectedCopy();
  if (!c || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false;
  const changed = watchDocument();
  const id = editor.selected;
  const html = (async () => {
    if (c.payload.object.type === 'image') {
      const hash = c.payload.object.image;
      const bytes = pictures.get(hash)?.bytes ?? (await images.bytes(hash));
      if (!bytes) {
        session.imageMissing();
        throw new Error('missing-image');
      }
      c.payload.picture = { hash, type: images.blob(hash)?.type === 'image/png' ? 'image/png' : 'image/jpeg', data: bytes };
    }
    return new Blob([payloadHtml(c.payload, c.plain)], { type: 'text/html' });
  })();
  const items: Record<string, Blob | Promise<Blob>> = { 'text/html': html };
  if (c.plain !== '') items['text/plain'] = new Blob([c.plain], { type: 'text/plain' });
  try {
    await navigator.clipboard.write([new ClipboardItem(items)]);
  } catch {
    return false;
  }
  if (cut && (changed() || editor.selected !== id)) return true;
  if (cut) copied(c.payload, true);
  else {
    rememberCopy(c.payload.copyId, c.payload.fromPage, false);
    announce(copy.copied);
  }
  return true;
}

/** Focuses the object `id` (so the keys act on it), as a newly drawn shape is: its element exists after the pending render. */
function focusObject(id: string): void {
  flushSync();
  document.querySelector<HTMLElement>(`[data-object-id="${id}"]`)?.focus({ preventScroll: true });
}

/**
 * Pastes what `src` carries: Leaflet's own copy first, then a picture, then text (the plain text, or the text of HTML that isn't
 * Leaflet's). A copy that is Leaflet's but can't be placed (its picture is nowhere) pastes nothing, not its text; one that is
 * only shaped like it, and fails the strict reading, falls back to its text. The new object is selected and focused.
 */
export async function pasteFrom(src: ClipSource): Promise<void> {
  let id: string | null = null;
  const payload = src.html ? readPayload(src.html) : null;
  if (payload) id = await pasteObject(payload);
  else if (src.image) id = await pastePicture(src.image);
  else {
    // Longer HTML is never read (see `readPayload`): not parsed here either.
    const fromHtml = src.html && src.html.length <= PAYLOAD_MAX ? htmlText(src.html) : '';
    const text = src.text && src.text.trim() !== '' ? src.text : fromHtml;
    if (text) id = pasteText(text);
  }
  if (id) focusObject(id);
}

// The buttons call these with the guard on the event's target off (their own click is the target).
let forced = false;

/** Runs `fn` with the clipboard handlers acting whatever the event's target (a button's `execCommand('copy')` fires one with focus on the button). */
export function withForced<T>(fn: () => T): T {
  forced = true;
  try {
    return fn();
  } finally {
    forced = false;
  }
}

/** Elements whose own copy and paste the page leaves alone, besides the typing targets. */
const OWN_CLIPBOARD = '[data-form-field], dialog, [role="dialog"], [role="menu"], [role="listbox"]';

function ownsClipboard(el: EventTarget | null): boolean {
  return isTypingTarget(el) || (el instanceof Element && el.closest(OWN_CLIPBOARD) !== null);
}

/** Whether a clipboard event is for the document's objects: a document is open and nothing the user types into, or a menu or dialog, has it. */
function applies(e: ClipboardEvent): boolean {
  if (session.state.kind !== 'ready' || !session.engine) return false;
  // Firefox reports the body as an event's target whatever has focus: both are looked at.
  if (!forced && (ownsClipboard(e.target) || ownsClipboard(document.activeElement))) return false;
  return editor.editing === null;
}

/** True when the user has selected some text on the page on purpose: Copy and Cut are then the browser's. */
function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString() !== '';
}

function onCopyOrCut(e: ClipboardEvent, cut: boolean): void {
  try {
    if (!applies(e) || !e.clipboardData) return;
    if (cut && session.readOnly) return;
    if (!canCopy(objectById(editor.selected)) || hasTextSelection()) return;
    const outcome = copyOutcome(e.clipboardData, cut);
    if (outcome === 'nothing') return;
    e.preventDefault();
    if (outcome === 'wait') void copyViaClipboard(cut).then((ok) => ok || session.copyFailed()).catch(() => session.copyFailed());
  } catch {
    // A clipboard handler never throws: the browser's own copy or cut is then what happens.
  }
}

function onPaste(e: ClipboardEvent): void {
  try {
    if (!applies(e) || !e.clipboardData || session.readOnly) return;
    const src = sourceOf(e.clipboardData);
    if (!src.html && !src.text && !src.image) return;
    e.preventDefault();
    void pasteFrom(src).catch(() => {});
  } catch {
    // As above.
  }
}

/** Starts listening for the document's copy, cut and paste events. Returns the function that stops it. */
export function installClipboard(): () => void {
  const oncopy = (e: ClipboardEvent) => onCopyOrCut(e, false);
  const oncut = (e: ClipboardEvent) => onCopyOrCut(e, true);
  document.addEventListener('copy', oncopy);
  document.addEventListener('cut', oncut);
  document.addEventListener('paste', onPaste);
  return () => {
    document.removeEventListener('copy', oncopy);
    document.removeEventListener('cut', oncut);
    document.removeEventListener('paste', onPaste);
  };
}
