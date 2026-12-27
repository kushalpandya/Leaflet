// SPDX-License-Identifier: AGPL-3.0-only
// What the Text tool, the boxes, the format row and the keyboard do to the open document's
// objects. Every change goes through the session's edit model, so it can be undone and is stored.
import { session } from '../app/session.svelte';
import { SIZE_MAX, SIZE_MIN } from '../engine/objects';
import type { PageObject, TextObject } from '../engine/types';
import { inputText, layoutText, type TextStyle } from '../text/layout';
import { editor, layoutFor, typingKey } from './editor.svelte';
import { newTextObject } from './model.svelte';

// Defined in engine/objects.ts, which the worker can import; the format row imports them from here.
export { SIZE_MAX, SIZE_MIN };

/** The object with `id` in the open document, or undefined. */
export function objectById(id: string | null): PageObject | undefined {
  return id === null ? undefined : session.edits.objects.find((o) => o.id === id);
}

/** The text box with `id` in the open document, or undefined (also for an object of another type). */
function textById(id: string | null): TextObject | undefined {
  const obj = objectById(id);
  return obj?.type === 'text' ? obj : undefined;
}

/** The shown size of page `index` (0-based) in points, or null without a document. */
function pageSize(index: number): { width: number; height: number } | null {
  const state = session.state;
  return state.kind === 'ready' ? (state.info.pages[index] ?? null) : null;
}

/** `x, y` moved as little as possible to keep the box on its page (top-left first when it is larger). */
export function clampToPage(obj: TextObject, x: number, y: number, width = layoutFor(obj).width): { x: number; y: number } {
  const page = pageSize(obj.page);
  if (!page) return { x, y };
  const height = layoutFor(obj).height;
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
export function fitOnPage(obj: TextObject): Pick<TextObject, 'x' | 'y' | 'width'> {
  const page = pageSize(obj.page);
  if (!page) return { x: obj.x, y: obj.y, width: obj.width };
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

/** A new empty box at `x, y` on `page`, being typed in. The tool returns to Select unless it was kept. */
export function placeText(page: number, x: number, y: number): string {
  endEditing();
  const { style, color } = editor.lastStyle;
  const obj = { ...newTextObject(page, x, y), style: { ...style }, color };
  const at = clampToPage(obj, x, y);
  const placed = { ...obj, ...at };
  session.edits.add(placed, typingKey(placed.id));
  editor.selected = placed.id;
  editor.editing = placed.id;
  if (!editor.keepTool) editor.setTool('select');
  return placed.id;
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

/**
 * Ends typing in the box being edited: what was typed becomes one step to undo, and a box left
 * empty is removed (merged into the same step, so an empty box that was just placed leaves nothing).
 */
export function endEditing(): void {
  const id = editor.editing;
  if (id === null) return;
  editor.commit();
  editor.editing = null;
  const obj = textById(id);
  if (obj && obj.text.trim() === '') {
    session.edits.remove(id, typingKey(id));
    if (editor.selected === id) editor.selected = null;
  }
  session.edits.seal();
}

/** Replaces the typed text of `id` (one step per editing session). */
export function setText(id: string, text: string): void {
  const obj = textById(id);
  if (!obj) return;
  session.edits.update(id, { text, ...fitOnPage({ ...obj, text: inputText(text) }) }, typingKey(id));
}

/**
 * Changes the selected box's style (nothing selected: nothing happens), and new boxes take that style
 * from then on. `mergeKey` groups a run of changes (typing a size, dragging the colour picker).
 */
export function setStyle(patch: Partial<TextStyle>, mergeKey?: string): void {
  const obj = textById(editor.selected);
  if (!obj) return;
  const style = { ...obj.style, ...patch };
  if (style.size < SIZE_MIN || style.size > SIZE_MAX || !Number.isFinite(style.size)) return;
  session.edits.update(obj.id, { style, ...fitOnPage({ ...obj, style }) }, mergeKey && `${mergeKey}:${obj.id}`);
  editor.lastStyle = { style: { ...style }, color: obj.color };
}

/** Underlines the selected box, or stops underlining it (Cmd+U or Ctrl+U, also while typing). */
export function toggleUnderline(): boolean {
  const obj = textById(editor.selected);
  if (!obj) return false;
  setStyle({ underline: !obj.style.underline });
  return true;
}

/** Colours the selected box (nothing selected: nothing happens), and new boxes take that colour. */
export function setColor(color: string, mergeKey?: string): void {
  const obj = textById(editor.selected);
  if (!obj) return;
  session.edits.update(obj.id, { color }, mergeKey && `${mergeKey}:${obj.id}`);
  editor.lastStyle = { style: { ...obj.style }, color };
}

/** Moves the selected box by `dx, dy` points, staying on its page. Consecutive nudges are one step. */
export function nudge(dx: number, dy: number): void {
  const obj = textById(editor.selected);
  if (!obj) return;
  session.edits.update(obj.id, clampToPage(obj, obj.x + dx, obj.y + dy), `nudge:${obj.id}`);
}

/** Moves `id` to `x, y` (clamped to its page). `mergeKey` names one drag. */
export function moveTo(id: string, x: number, y: number, mergeKey: string): void {
  const obj = textById(id);
  if (!obj) return;
  session.edits.update(id, clampToPage(obj, x, y), mergeKey);
}

/** Sets `id`'s left edge and fixed width (both in points), kept on its page. `mergeKey` names one drag. */
export function resize(id: string, x: number, width: number, mergeKey: string): void {
  const obj = textById(id);
  if (!obj) return;
  session.edits.update(id, fitOnPage({ ...obj, x, width }), mergeKey);
}

/** Removes the selected box. */
export function removeSelected(): void {
  const id = editor.selected;
  if (id === null) return;
  editor.editing = null;
  editor.selected = null;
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

/** Drops a selection whose object no longer exists (undone, or removed). */
export function forgetMissing(): void {
  if (editor.selected !== null && !objectById(editor.selected)) {
    editor.selected = null;
    editor.editing = null;
  }
}
