// SPDX-License-Identifier: AGPL-3.0-only
// What the user is doing with the open document's objects: the active tool, the selected object,
// the text box being typed in and the style of the last styled box. One per tab; reset whenever another
// document opens.
import type { PageObject, TextObject } from '../engine/types';
import { layoutText, type Layout, type TextStyle } from '../text/layout';
import { DEFAULT_TEXT } from './model.svelte';

export type Tool = 'select' | 'text';

/** Merge key for typing into a box: creating it and typing in it is one step to undo. */
export const typingKey = (id: string) => `text:${id}`;

/** The style and colour a new text box gets: those of the box last styled. */
export type BoxStyle = { style: TextStyle; color: string };

const defaultStyle = (): BoxStyle => structuredClone(DEFAULT_TEXT);

class Editor {
  tool = $state<Tool>('select');
  /** The Text tool was double-clicked: it stays on after placing a box. */
  keepTool = $state(false);
  /** The selected object's id, or null. */
  selected = $state<string | null>(null);
  /** The text box being typed in (always also the selected one), or null. */
  editing = $state<string | null>(null);
  /** A box is being dragged or resized: the format bar steps aside until it is released. */
  dragging = $state(false);
  /**
   * The centre, in page view space, of the visible part of the page most on screen: where a new
   * picture or signature lands. Kept up to date by the viewer (so not part of `reset`); null with no page on screen.
   */
  viewCentre: { page: number; x: number; y: number } | null = null;
  /** Set whenever a box's style or colour changes, used for new boxes; kept in memory for the open document only. */
  lastStyle = $state<BoxStyle>(defaultStyle());
  /** Commits text the browser holds but the model doesn't yet (an IME composition). Set by the box being edited. */
  #commit: (() => void) | null = null;

  setTool(tool: Tool, keep = false): void {
    this.tool = tool;
    this.keepTool = tool === 'text' && keep;
  }

  reset(): void {
    this.tool = 'select';
    this.keepTool = false;
    this.selected = null;
    this.editing = null;
    this.dragging = false;
    this.lastStyle = defaultStyle();
    this.#commit = null;
  }

  /** Registers the editing box's commit; returns a function that unregisters it. */
  onCommit(commit: () => void): () => void {
    this.#commit = commit;
    return () => {
      if (this.#commit === commit) this.#commit = null;
    };
  }

  /** Puts text still being composed into the model, so every way out keeps it. */
  commit(): void {
    this.#commit?.();
  }
}

export const editor = new Editor();

const layouts = new WeakMap<TextObject, Layout>();

/**
 * The layout of a text box, shared by the overlay and the notices. Objects are never mutated (a
 * change replaces them), so the layout is kept per object.
 */
export function layoutFor(obj: TextObject): Layout {
  let layout = layouts.get(obj);
  if (!layout) {
    layout = layoutText(obj.text, obj.style, obj.width);
    layouts.set(obj, layout);
  }
  return layout;
}
