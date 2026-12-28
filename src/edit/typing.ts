// SPDX-License-Identifier: AGPL-3.0-only
// Keeps typing going while the format row is used: its buttons don't take focus from the box being
// typed in, and pop-ups hand focus back to it when they close.
import { editor } from './editor.svelte';

/**
 * For a format row button's `pointerdown`: the press leaves focus where it is. Always for a mouse
 * (focus rings only for the keyboard), and for any pointer while a box is being typed in, so a tap on
 * iPhone keeps the keyboard up.
 */
export function keepTyping(e: PointerEvent): void {
  if (e.pointerType === 'mouse' || editor.editing !== null) e.preventDefault();
}

/** Focuses the box being typed in again, if one is and focus left it. Returns whether one is. */
export function backToTyping(): boolean {
  if (editor.editing === null) return false;
  const el = document.querySelector<HTMLElement>(`[data-object-id="${editor.editing}"] [data-text-editor]`);
  if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  return el !== null;
}

/**
 * Places a fixed pop-up next to its button: below it when it fits (the row under the top bar),
 * else above (the row over the phone tool bar); kept inside the window sideways.
 */
export function anchorPopup(popup: HTMLElement, anchor: HTMLElement): void {
  const a = anchor.getBoundingClientRect();
  const width = popup.offsetWidth;
  const height = popup.offsetHeight;
  const gap = 6;
  const margin = 8;
  const below = a.bottom + gap + height <= window.innerHeight - margin || a.top < height + gap + margin;
  popup.style.left = `${Math.max(margin, Math.min(a.left, window.innerWidth - width - margin))}px`;
  popup.style.top = below ? `${a.bottom + gap}px` : `${a.top - gap - height}px`;
}

/**
 * {@attach}: moves a popup to the page's body while it is open. The tool bar is its own stacking context,
 * which on phones sits under the format bar docked just above it, where a menu opens.
 */
export function toBody(el: HTMLElement): () => void {
  document.body.append(el);
  return () => el.remove();
}

/**
 * {@attach}: moves a format or options bar pop-up to the page's body while it is open, keeping the bar's
 * control size (`--control`) from `from`. The bars are fixed and scroll sideways, and Safari clips a fixed
 * pop-up to such an ancestor. Marked `data-keeps-editing`, so focus in it never ends typing in a box.
 */
export function popupToBody(from: () => HTMLElement | null) {
  return (el: HTMLElement): (() => void) => {
    const anchor = from();
    const control = anchor ? getComputedStyle(anchor).getPropertyValue('--control').trim() : '';
    if (control) el.style.setProperty('--control', control);
    el.dataset.keepsEditing = '';
    return toBody(el);
  };
}

/** Moves focus among `items` for ArrowDown, ArrowUp, Home and End (wrapping), `at` being where it is now. True when the key was one of these. */
export function menuNavigate(e: KeyboardEvent, items: HTMLElement[], at: number): boolean {
  const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
  if (to === null) return false;
  e.preventDefault();
  items[(to + items.length) % items.length]?.focus();
  return true;
}
