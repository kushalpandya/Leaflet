// SPDX-License-Identifier: AGPL-3.0-only
// Editing shortcuts. Undo, redo, underline, copy and cut use the platform's modifier (Cmd on Apple, Ctrl elsewhere); the
// rest are plain keys (R and Shift+R turn a selected picture, T, E, P and H arm the Text, Edit text, Pen and Highlighter tools). The caller ignores everything but undo, redo and underline while the user is typing.
import { isApple } from '../landing/shortcut';

export type Shortcut =
  | 'undo'
  | 'redo'
  | 'underline'
  | 'copy'
  | 'cut'
  | 'delete'
  | 'nudge-up'
  | 'nudge-down'
  | 'nudge-left'
  | 'nudge-right'
  | 'tool-text'
  | 'tool-edittext'
  | 'tool-pen'
  | 'tool-highlighter'
  | 'rotate-right'
  | 'rotate-left'
  | 'escape';

type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/**
 * The letter a key means for shortcuts: the one typed, or, when the layout types no Latin letter
 * there (Cyrillic, Greek and so on), the one at its physical position.
 */
function letter(e: ShortcutKeys): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  const m = /^Key([A-Z])$/.exec(e.code);
  return m ? m[1].toLowerCase() : '';
}

const NUDGES: Record<string, Shortcut> = {
  ArrowUp: 'nudge-up',
  ArrowDown: 'nudge-down',
  ArrowLeft: 'nudge-left',
  ArrowRight: 'nudge-right',
};

/**
 * The editing command a key press means on `platform` (`navigator.platform`), or null. Nudges keep
 * Shift (10 pt instead of 1): the caller reads `shiftKey`.
 */
export function matchShortcut(e: ShortcutKeys, platform: string): Shortcut | null {
  const apple = isApple(platform);
  const command = apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (command) {
    if (e.altKey) return null;
    const l = letter(e);
    if (l === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (l === 'y' && !apple && !e.shiftKey) return 'redo';
    if (l === 'u' && !e.shiftKey) return 'underline';
    // Only a fallback for browsers that fire no copy or cut event (see "Copy and paste"); paste has none.
    if (l === 'c' && !e.shiftKey) return 'copy';
    if (l === 'x' && !e.shiftKey) return 'cut';
    return null;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (e.key === 'Escape') return 'escape';
  if (e.key in NUDGES) return NUDGES[e.key];
  if (letter(e) === 'r') return e.shiftKey ? 'rotate-left' : 'rotate-right';
  if (e.shiftKey) return null;
  if (e.key === 'Delete' || e.key === 'Backspace') return 'delete';
  if (letter(e) === 't') return 'tool-text';
  if (letter(e) === 'e') return 'tool-edittext';
  if (letter(e) === 'p') return 'tool-pen';
  if (letter(e) === 'h') return 'tool-highlighter';
  return null;
}

/** Input types that don't take typed text, so plain-key shortcuts still apply in them. */
const NOT_TYPED = new Set(['button', 'checkbox', 'color', 'radio', 'range', 'reset', 'submit', 'file', 'image']);

/** True when key presses on `target` type text (a field, a menu, or editable text). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NOT_TYPED.has((el.type ?? 'text').toLowerCase());
  return false;
}
