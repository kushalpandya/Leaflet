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

/**
 * Copy (or Cut) of the selected object into a copy event's `data`, as `copySelected`, with the reason it wrote nothing.
 * `written` runs once the data is set and before a cut removes the object: the event handler cancels the browser's own copy there.
 */
export function copyOutcome(data: DataTransfer, cut: boolean, written?: () => void): CopyOutcome {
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
  written?.();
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

/** What `copyViaClipboard` did: wrote, found the picture nowhere (its own notice is up), or couldn't write (the `copyFailed` notice is the caller's). */
export type ViaOutcome = 'written' | 'missing' | 'failed';

/** Shows the `copyFailed` notice for a copy that failed to write, and nothing for one that wrote or has shown its own notice. */
function reportVia(outcome: ViaOutcome): void {
  if (outcome === 'failed') session.copyFailed();
}

/**
 * Copy (or Cut) of the selected object through the asynchronous clipboard, for a picture whose bytes weren't ready when a
 * copy event fired and for the buttons where the browser has no copy event. The HTML is a promise, so the write starts inside
 * the gesture. Resolves whether it wrote; a picture nowhere shows its own notice (`missing`). A cut removes the object only if the same document is
 * still open and the same object still selected.
 */
export async function copyViaClipboard(cut: boolean): Promise<ViaOutcome> {
  const c = selectedCopy();
  if (!c || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return 'failed';
  const changed = watchDocument();
  const id = editor.selected;
  let missing = false;
  const html = (async () => {
    if (c.payload.object.type === 'image') {
      const hash = c.payload.object.image;
      const bytes = pictures.get(hash)?.bytes ?? (await images.bytes(hash));
      if (!bytes) {
        missing = true;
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
    return missing ? 'missing' : 'failed';
  }
  if (cut && (changed() || editor.selected !== id)) return 'written';
  if (cut) copied(c.payload, true);
  else {
    rememberCopy(c.payload.copyId, c.payload.fromPage, false);
    announce(copy.copied);
  }
  return 'written';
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
    // Longer HTML is never read (see `readPayload`): not parsed here either. Text over the limit places nothing, so it is not worked on.
    const plain = src.text && src.text.trim() !== '' ? src.text : '';
    const fromHtml = !plain && src.html && src.html.length <= PAYLOAD_MAX ? htmlText(src.html) : '';
    const text = plain || fromHtml;
    if (text) id = pasteText(text);
  }
  if (id) {
    session.pasteWorked();
    focusObject(id);
  }
}

// The buttons call these with the guard on the event's target off (their own click is the target).
let forced = false;
// A Cut button asks the browser for a copy (the only command that fires an event outside an editable element): the copy
// event's handler then cuts. And what the handler did, for the button to read after the command returns.
let forcedCut = false;
let handled: CopyOutcome | null = null;

/** Runs `fn` with the clipboard handlers acting whatever the event's target (a button's `execCommand('copy')` fires one with focus on the button). */
export function withForced<T>(fn: () => T): T {
  forced = true;
  try {
    return fn();
  } finally {
    forced = false;
  }
}

/**
 * The Cut and Copy buttons. `document.execCommand('copy')` inside the click fires the same `copy` event the keys do, so the
 * handler does the work and keeps the click's gesture; what it did (not the command's return value, which WebKit reports false
 * though the data was written) says whether it worked. When no handler acted (the browser fired no event, or none applied),
 * the asynchronous clipboard writes the copy; if that fails too, the `copyFailed` notice shows.
 */
export function copyButton(cut: boolean): void {
  try {
    if (session.state.kind !== 'ready' || !session.engine || editor.editing !== null) return;
    if (!canCopy(objectById(editor.selected)) || (cut && session.readOnly)) return;
    handled = null;
    forcedCut = cut;
    try {
      withForced(() => document.execCommand('copy'));
    } catch {
      // Treated as no handler having acted.
    } finally {
      forcedCut = false;
    }
    // Written, or told the user why not (picture nowhere), or waiting on the asynchronous clipboard from inside the handler.
    if (handled !== null) return;
    void copyViaClipboard(cut)
      .then(reportVia)
      .catch(() => session.copyFailed());
  } catch {
    session.copyFailed();
  }
}

/** The first of the clipboard item's types that `pick` accepts, as a Blob. */
async function itemBlob(item: ClipboardItem, pick: (type: string) => boolean): Promise<Blob | undefined> {
  const type = item.types.find(pick);
  return type ? item.getType(type) : undefined;
}

/**
 * The Paste button: reads the system clipboard (`navigator.clipboard.read`, which asks the user the first time in some browsers
 * and shows Safari's own Paste bubble) and pastes what it holds as the key does. Where reading is missing or refused it tries
 * `readText`; when that fails too the `pasteUseKeys` notice tells the user to press the keys. Not while read-only.
 */
export async function pasteButton(): Promise<void> {
  if (session.state.kind !== 'ready' || !session.engine || session.readOnly) return;
  let src: ClipSource | null = null;
  try {
    if (navigator.clipboard?.read) {
      src = {};
      for (const item of await navigator.clipboard.read()) {
        const html = await itemBlob(item, (t) => t === 'text/html');
        const text = await itemBlob(item, (t) => t === 'text/plain');
        const image = await itemBlob(item, (t) => IMAGE_TYPES.includes(t.toLowerCase()));
        if (html && src.html === undefined) src.html = await html.text();
        if (text && src.text === undefined) src.text = await text.text();
        if (image && !src.image) src.image = image;
      }
    }
  } catch {
    src = null;
  }
  if (!src) {
    try {
      src = { text: await navigator.clipboard.readText() };
    } catch {
      session.pasteUseKeys();
      return;
    }
  }
  if (!src.html && !src.text && !src.image) return;
  try {
    await pasteFrom(src);
  } catch {
    // Nothing is placed; the clipboard itself was read.
  }
}

/** Elements whose own copy and paste the page leaves alone, besides the typing targets. */
const OWN_CLIPBOARD = '[data-form-field], dialog, [role="dialog"], [role="menu"], [role="listbox"]';

function ownsClipboard(el: EventTarget | null): boolean {
  return isTypingTarget(el) || (el instanceof Element && el.closest(OWN_CLIPBOARD) !== null);
}

/** Whether a clipboard event on `target` is for the document's objects: a document is open and nothing the user types into, or a menu or dialog, has it. */
function applies(target: EventTarget | null): boolean {
  if (session.state.kind !== 'ready' || !session.engine) return false;
  // Firefox reports the body as an event's target whatever has focus: both are looked at.
  if (!forced && (ownsClipboard(target) || ownsClipboard(document.activeElement))) return false;
  return editor.editing === null;
}

/** True when the user has selected some text on the page on purpose: Copy and Cut are then the browser's. */
function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && selection.toString() !== '';
}

/** Whether a copy (or cut) event on `target` would be answered: the one test the handler, `beforecopy` and the key fallback share. */
function wouldCopy(cut: boolean, target: EventTarget | null): boolean {
  if (!applies(target)) return false;
  if (cut && session.readOnly) return false;
  // A button's copy is of the selected object whatever text the page has selected.
  return canCopy(objectById(editor.selected)) && (forced || !hasTextSelection());
}

/** Whether a paste event on `target` would be answered (what the clipboard holds is only known once it fires). */
function wouldPaste(target: EventTarget | null): boolean {
  return applies(target) && !session.readOnly;
}

// How many copy and cut events the handler has acted on: the key fallback compares it before and after a key press.
let acted = 0;

function onCopyOrCut(e: ClipboardEvent, cut: boolean): void {
  try {
    if (!e.clipboardData || !wouldCopy(cut, e.target)) return;
    acted++;
    const asCut = cut || forcedCut;
    const outcome = copyOutcome(e.clipboardData, asCut, () => e.preventDefault());
    if (forced) handled = outcome;
    if (outcome === 'nothing') return;
    e.preventDefault();
    if (outcome === 'wait') void copyViaClipboard(asCut).then(reportVia).catch(() => session.copyFailed());
  } catch {
    // A clipboard handler never throws: the browser's own copy or cut is then what happens.
  }
}

function onPaste(e: ClipboardEvent): void {
  try {
    if (!e.clipboardData || !wouldPaste(e.target)) return;
    const src = sourceOf(e.clipboardData);
    if (!src.html && !src.text && !src.image) return;
    e.preventDefault();
    void pasteFrom(src).catch(() => {});
  } catch {
    // As above.
  }
}

/**
 * The key fallback for Cmd or Ctrl+C and +X (called from the `keydown`, which is not cancelled). Browsers fire a copy or cut
 * event for the key and the handler answers it. Where one may fire none (Safari with focus on something that isn't
 * editable and no text selected, which can leave the Edit menu's items disabled) a task later, when no handler acted since the
 * key went down, the buttons' path does the copy. A browser that did fire the event has acted by then, so nothing is done
 * twice. There is no such fallback for paste: reading the clipboard from a key needs a user-visible prompt or a hidden editable
 * to receive the paste event (the Paste button covers it).
 */
export function keyCopy(cut: boolean, target: EventTarget | null): void {
  if (!wouldCopy(cut, target)) return;
  const before = acted;
  setTimeout(() => {
    if (acted === before) copyButton(cut);
  }, 0);
}

/** Starts listening for the document's copy, cut and paste events. Returns the function that stops it. */
export function installClipboard(): () => void {
  const oncopy = (e: ClipboardEvent) => onCopyOrCut(e, false);
  const oncut = (e: ClipboardEvent) => onCopyOrCut(e, true);
  // WebKit enables its Edit menu's items for an event that isn't editable only when the matching `before` event is cancelled,
  // and the menu item is what fires the real event: cancelled exactly when the handler would act.
  const beforecopy = (e: Event) => {
    if (wouldCopy(false, e.target)) e.preventDefault();
  };
  const beforecut = (e: Event) => {
    if (wouldCopy(true, e.target)) e.preventDefault();
  };
  const beforepaste = (e: Event) => {
    if (wouldPaste(e.target)) e.preventDefault();
  };
  document.addEventListener('copy', oncopy);
  document.addEventListener('cut', oncut);
  document.addEventListener('paste', onPaste);
  document.addEventListener('beforecopy', beforecopy);
  document.addEventListener('beforecut', beforecut);
  document.addEventListener('beforepaste', beforepaste);
  return () => {
    document.removeEventListener('copy', oncopy);
    document.removeEventListener('cut', oncut);
    document.removeEventListener('paste', onPaste);
    document.removeEventListener('beforecopy', beforecopy);
    document.removeEventListener('beforecut', beforecut);
    document.removeEventListener('beforepaste', beforepaste);
  };
}
