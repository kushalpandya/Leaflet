// SPDX-License-Identifier: AGPL-3.0-only
// What the user is doing with the open document's objects: the active tool, the selected object,
// the text box being typed in and the style of the last styled box. One per tab; reset whenever another
// document opens.
import { REDACT_FILL } from '../engine/geometry';
import { commentHeight, textLayout } from '../engine/objects';
import { BUBBLE_FILL } from '../engine/shapes';
import type { CommentObject, MarkupKind, PenObject, RedactKind, ShapeKind, TextObject } from '../engine/types';
import { drawableText, type Layout, type TextStyle } from '../text/layout';
import type { Origin } from './edittext';
import { DEFAULT_TEXT } from './model.svelte';

export type Tool = 'select' | 'text' | 'edittext' | 'shape' | 'pen' | 'highlighter' | 'markup' | 'comment' | 'redact';

/** What the Shapes tool draws: a box shape, or a line with or without an arrow head. */
export type ShapeTool = ShapeKind | 'line' | 'arrow';

/** The line colour, weight and fill a new shape gets: those of the shape last styled. */
export type ShapeStyle = { stroke: string; thickness: number; fill: string | null };

const defaultShapeStyle = (): ShapeStyle => ({ stroke: '#B3261E', thickness: 2, fill: null });

/** The colour and weight the next stroke of the Pen or the Highlighter gets. */
export type PenStyle = { color: string; thickness: number };

const defaultPenStyle = (): PenStyle => ({ color: '#2A1E17', thickness: 2 });
const defaultHighlighterStyle = (): PenStyle => ({ color: '#FFE45C', thickness: 12 });

/** Merge key for typing into a box: creating it and typing in it is one step to undo. */
export const typingKey = (id: string) => `text:${id}`;

/** The style and colour a new text box gets: those of the box last styled. */
export type BoxStyle = { style: TextStyle; color: string };

const defaultStyle = (): BoxStyle => structuredClone(DEFAULT_TEXT);

class Editor {
  tool = $state<Tool>('select');
  /** What the Shapes tool draws while it is armed. */
  shapeKind = $state<ShapeTool>('rectangle');
  /** What the Redact tool draws while it is armed. */
  redactKind = $state<RedactKind>('redact');
  /** The Text, Shapes or Redact tool was double-clicked: it stays on after placing a box or shape. */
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
  /** Set whenever a shape's style changes, used for new shapes; kept in memory for the open document only. */
  lastShapeStyle = $state<ShapeStyle>(defaultShapeStyle());
  /** Set whenever a pen drawing's style changes (or the Pen's options do), used for new strokes; kept in memory for the open document only. */
  lastPenStyle = $state<PenStyle>(defaultPenStyle());
  /** The same for the Highlighter. */
  lastHighlighterStyle = $state<PenStyle>(defaultHighlighterStyle());
  /** What the Markup tool marks while it is armed. */
  markupKind = $state<MarkupKind>('highlight');
  /** The colour of the next highlight: set by recolouring a highlight or by the options bar; kept in memory for the open document only. */
  lastHighlightColor = $state('#FFE45C');
  /** The colour of the next underline or strike-out, kept the same way. */
  lastLineMarkColor = $state('#B3261E');
  /** The fill of the next comment's bubble: set by recolouring a bubble; kept in memory for the open document only. */
  lastBubbleFill = $state(BUBBLE_FILL);
  /** The fill of the next Redact: set by recolouring a Redact; kept in memory for the open document only. A Whiteout is always white. */
  lastRedactFill = $state(REDACT_FILL);
  /**
   * The pen or highlighter object the next stroke may join: the one the last stroke made or grew. It
   * only counts while the model still holds this very object (identity), so moving, resizing, restyling
   * or undoing it ends the group. Plain, not reactive: reactive state would wrap it in a proxy.
   */
  penGroup: PenObject | null = null;
  /** Where each edited line of the page's own text started (by object id), for noticing when typing leaves it as it was. Plain, in memory for the open document only. */
  origins = new Map<string, Origin>();
  /** Where the caret goes when the edited line `id` starts being typed in: `x` points from the page's left. Consumed by the box. */
  caretHint: { id: string; x: number } | null = null;
  /** Commits text the browser holds but the model doesn't yet (an IME composition). Set by the box being edited. */
  #commit: (() => void) | null = null;

  /** A tool that draws or marks on the page with a drag (shapes, the pens, markup and redaction boxes): presses on existing objects go to the page. */
  get draws(): boolean {
    return this.tool === 'shape' || this.tool === 'pen' || this.tool === 'highlighter' || this.tool === 'markup' || this.tool === 'redact';
  }

  setTool(tool: Tool, keep = false): void {
    this.penGroup = null;
    this.tool = tool;
    this.keepTool = tool !== 'select' && keep;
  }

  /** Arms the Shapes tool for `kind`; `keep` leaves it armed after each shape. */
  armShape(kind: ShapeTool, keep = false): void {
    this.shapeKind = kind;
    this.setTool('shape', keep);
  }

  /** Arms the Redact tool for `kind` (redact or whiteout); `keep` leaves it armed after each box. */
  armRedact(kind: RedactKind, keep = false): void {
    this.redactKind = kind;
    this.setTool('redact', keep);
  }

  reset(): void {
    this.tool = 'select';
    this.keepTool = false;
    this.selected = null;
    this.editing = null;
    this.dragging = false;
    this.lastStyle = defaultStyle();
    this.lastShapeStyle = defaultShapeStyle();
    this.shapeKind = 'rectangle';
    this.lastPenStyle = defaultPenStyle();
    this.lastHighlighterStyle = defaultHighlighterStyle();
    this.markupKind = 'highlight';
    this.lastHighlightColor = '#FFE45C';
    this.lastLineMarkColor = '#B3261E';
    this.lastBubbleFill = BUBBLE_FILL;
    this.redactKind = 'redact';
    this.lastRedactFill = REDACT_FILL;
    this.penGroup = null;
    this.origins.clear();
    this.caretHint = null;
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

const layouts = new WeakMap<TextObject | CommentObject, Layout>();

/**
 * The layout of a text box or a comment's text, shared by the overlay and the notices. A comment's text
 * wraps inside its bubble's padding. Objects are never mutated (a change replaces them), so the layout is
 * kept per object.
 */
export function layoutFor(obj: TextObject | CommentObject): Layout {
  let layout = layouts.get(obj);
  if (!layout) {
    layout = textLayout(obj);
    layouts.set(obj, layout);
  }
  return layout;
}

/** The size a text box or a comment's bubble takes on its page, in points: what must stay on the page. */
export function outerSize(obj: TextObject | CommentObject): { width: number; height: number } {
  const layout = layoutFor(obj);
  if (obj.type !== 'comment') return { width: layout.width, height: layout.height };
  // As the save sees it: text with nothing to draw (white space only) is a single empty line.
  const blank = drawableText(obj.text).replace(/[\r\n]/g, '') === '';
  return { width: obj.width, height: commentHeight(obj, blank ? null : layout) };
}
