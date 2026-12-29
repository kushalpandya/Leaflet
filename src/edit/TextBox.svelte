<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts" module>
  /** Gesture serials, unique for the tab: drag merge keys must never repeat across mounts. */
  let serial = 0;
</script>

<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import copy from '../app/copy';
  import { session } from '../app/session.svelte';
  import { BUBBLE_LINE, BUBBLE_PAD, bubbleSegments, segmentsToSvg } from '../engine/shapes';
  import type { CommentObject, TextObject } from '../engine/types';
  import { fontKey } from '../text/fonts';
  import { ensureFont } from '../text/fontface';
  import { advance, drawableText, hasGlyphs, type LaidLine } from '../text/layout';
  import { endEditing, moveTail, moveTo, resize, select, setText, snapText, startEditing } from './actions';
  import { htmlText } from './copypaste';
  import { editor, layoutFor, outerSize } from './editor.svelte';
  import { caretIndex, overlapsOthers, prefixWidth } from './edittext';
  import { DRAG_SLOP } from './gesture';
  import { inputText } from './model.svelte';

  type Props = {
    /** A text box, or a comment: a text box with a bubble around it and a tail. */
    obj: TextObject | CommentObject;
    /** CSS pixels per point. */
    scale: number;
    /** The page's shown size in points: boxes stay on it, and nothing is drawn outside it. */
    pageWidth: number;
    pageHeight: number;
    /** The box's element, for the format bar that floats beside it. */
    box?: HTMLDivElement | null;
  };

  let { obj, scale, pageWidth, pageHeight, box = $bindable() }: Props = $props();


  const layout = $derived(layoutFor(obj));
  /** A comment: the box is the bubble, its text inset by the padding, and a tail handle sits on its tip. */
  const comment = $derived(obj.type === 'comment' ? obj : null);
  /** What the box takes on the page: a text box's text, a comment's whole bubble. */
  const outer = $derived(outerSize(obj));
  /** The inset of a comment's text inside its bubble, in points. */
  const pad = $derived(comment ? BUBBLE_PAD : 0);
  /** The bubble's outline: its rounded rectangle and the tail wedge, in page points (the same path the PDF draws). */
  const bubble = $derived(comment ? segmentsToSvg(bubbleSegments({ x: comment.x, y: comment.y, width: outer.width, height: outer.height }, { x: comment.tailX, y: comment.tailY })) : '');
  /**
   * The page's edges relative to the text's area, as a clip: the PDF clips anything past them, so the screen
   * does too. (A comment's text area is its bubble less the padding; its bubble is clipped by its own page-sized SVG.)
   */
  const pageClip = $derived(
    `inset(${-(obj.y + pad) * scale}px ${(outer.width - pad - (pageWidth - obj.x)) * scale}px ${(outer.height - pad - (pageHeight - obj.y)) * scale}px ${-(obj.x + pad) * scale}px)`,
  );
  /** An edited line of the page's own text: one line that never wraps, drawn in the document's font where it can be, over a mask. */
  const source = $derived(obj.type === 'text' ? obj.source : undefined);
  /** The line is drawn in an embedded font of the document: its glyphs, from the session's outlines. */
  const glyphs = $derived(source ? layout.embedded : undefined);
  /** The sources of the page's edited lines: the text under them is masked, so it is never what a line overlaps. */
  const editedKeys = $derived(
    source ? new Set(session.edits.objects.flatMap((o) => (o.type === 'text' && o.page === obj.page && o.source ? [o.source.key] : []))) : null,
  );
  /** The line has grown into other text of the page (once the page's runs are read). */
  const overlap = $derived(
    source && editedKeys && obj.type === 'text' ? overlapsOthers(obj, layout, session.peekRuns(obj.page)?.runs ?? [], editedKeys) : false,
  );
  /** An edited line left empty still shows its outline at the original's size, so it can be found and restored. */
  const hollow = $derived(source && obj.text.trim() === '' ? source : null);
  const boxWidth = $derived(hollow ? hollow.box[2] - hollow.box[0] : outer.width);
  const boxHeight = $derived(hollow ? hollow.box[3] - hollow.box[1] : outer.height);
  const selected = $derived(editor.selected === obj.id);
  /** A shape or text tool is armed: presses go to the page, so the handles take none. */
  const armed = $derived(editor.tool !== 'select');
  const editing = $derived(editor.editing === obj.id);
  /** The CSS family of the font the layout drew with (one family per style, see ensureFont). */
  const family = $derived(`leaflet-${fontKey(layout.font, obj.style)}`);

  // Load the font file; until then the browser shows a fallback, and positions still come from the layout.
  $effect(() => {
    void ensureFont(layout.font, obj.style).catch(() => {});
  });

  /** The session's outlines of each font the line draws with, by the layout's font index. */
  const outlines = $derived(glyphs ? glyphs.fonts.map((f) => session.glyphOutlines(f.id)) : []);

  // The glyphs of an edited line drawn in the document's font are loaded as the line needs them; until they are, they draw nothing.
  $effect(() => {
    if (!glyphs) return;
    const gids = glyphs.fonts.map((): number[] => []);
    for (const g of glyphs.glyphs) if (g.font >= 0) gids[g.font]?.push(g.gid);
    glyphs.fonts.forEach((f, i) => session.requestGlyphs(f.id, gids[i], obj.page));
  });

  type Drawn =
    | { kind: 'path'; x: number; d: string; evenOdd: boolean }
    | { kind: 'text'; x: number; ch: string }
    | { kind: 'missing'; x: number; width: number };

  /**
   * What the glyphs mode line draws, worked out once per layout and outline change: a page glyph's outline (a leading
   * `!` from the worker marks one filled even-odd, a Type 3 `f*`; a glyph still loading or with none, as a space, draws
   * nothing), a borrowed letter as stand-in text, or an empty box where no bundled font has it.
   */
  const drawn = $derived.by((): Drawn[] => {
    if (!glyphs) return [];
    const missing = new Set(layout.missing);
    const out: Drawn[] = [];
    for (const g of glyphs.glyphs) {
      if (g.font === -1) {
        if (missing.has(g.ch)) out.push({ kind: 'missing', x: g.x, width: (advance(layout.font, obj.style, g.ch) * obj.style.size) / 1000 });
        else out.push({ kind: 'text', x: g.x, ch: g.ch });
        continue;
      }
      const d = outlines[g.font]?.get(g.gid) ?? '';
      if (!d) continue;
      const evenOdd = d.startsWith('!');
      out.push({ kind: 'path', x: g.x, d: evenOdd ? d.slice(1) : d, evenOdd });
    }
    return out;
  });

  type Piece = { text: string; width: number | null };

  /**
   * A line as drawn: its drawable text, with characters the font lacks as placeholders as wide as
   * the font's missing glyph (what the PDF draws), so everything after them sits where it will in the PDF.
   */
  function pieces(line: LaidLine): Piece[] {
    const text = drawableText(line.text);
    if (layout.missing.length === 0 && hasGlyphs(layout.font, obj.style, text)) return [{ text, width: null }];
    const out: Piece[] = [];
    for (const ch of text) {
      if (hasGlyphs(layout.font, obj.style, ch)) {
        const last = out.at(-1);
        if (last && last.width === null) last.text += ch;
        else out.push({ text: ch, width: null });
      } else {
        out.push({ text: ch, width: (advance(layout.font, obj.style, ch) * obj.style.size) / 1000 });
      }
    }
    return out;
  }

  // Typing. The editable holds exactly the model's text, invisible, over the laid out lines: the
  // browser gives the caret, selection and input methods; the lines show what will be saved.
  let editable = $state<HTMLDivElement | null>(null);
  /** An input method is composing: the browser owns the editable's text until it ends. */
  let composing = $state(false);
  /** The text last put into the editable. */
  let shown = '';

  /** The editable's text: its text nodes (the trailing <br> that shows a last empty line has none). */
  function domText(el: HTMLElement): string {
    return el.textContent ?? '';
  }

  /** Puts `text` in the editable, with a <br> so a final new line shows an empty line to type on. */
  function show(el: HTMLElement, text: string): void {
    el.replaceChildren(document.createTextNode(text), document.createElement('br'));
    shown = text;
  }

  /** The text offset of a DOM position inside the editable. */
  function offsetOf(el: HTMLElement, node: Node, offset: number): number {
    const range = document.createRange();
    range.setStart(el, 0);
    range.setEnd(node, offset);
    return range.toString().length;
  }

  /** The selection inside the editable as text offsets, or null. */
  function selectionOffsets(el: HTMLElement): { start: number; end: number } | null {
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
    return { start: offsetOf(el, r.startContainer, r.startOffset), end: offsetOf(el, r.endContainer, r.endOffset) };
  }

  function setCaret(el: HTMLElement, offset: number): void {
    const sel = getSelection();
    if (!sel) return;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = (node as Text).data.length;
      if (left <= length) {
        sel.collapse(node, left);
        return;
      }
      left -= length;
    }
    sel.collapse(el, el.childNodes.length > 0 ? 1 : 0);
  }

  /** Replaces `[start, end)` of the text with `insert` and puts the caret after it. */
  function replace(el: HTMLElement, start: number, end: number, insert: string): void {
    // An edited line is one line: new lines read as spaces.
    if (source) insert = insert.replace(/(?:\r\n|[\r\n])+/g, ' ');
    const text = shown;
    const head = inputText(text.slice(0, start) + insert);
    const next = inputText(text.slice(0, start) + insert + text.slice(end));
    setText(obj.id, next);
    show(el, next);
    setCaret(el, Math.min(head.length, next.length));
  }

  /** Takes in text the browser changed itself (input methods, anything not handled below). */
  function sync(el: HTMLElement): void {
    const raw = domText(el);
    if (raw === shown) return;
    const caret = selectionOffsets(el)?.end ?? raw.length;
    // An edited line is one line: new lines read as spaces.
    const flat = (t: string) => (source ? t.replace(/(?:\r\n|[\r\n])+/g, ' ') : t);
    const next = inputText(flat(raw));
    setText(obj.id, next);
    if (next !== raw || el.lastChild?.nodeName !== 'BR') {
      show(el, next);
      setCaret(el, inputText(flat(raw.slice(0, caret))).length);
    } else {
      shown = next;
    }
  }

  function onbeforeinput(e: InputEvent) {
    const el = editable;
    if (!el) return;
    const type = e.inputType;
    if (type === 'historyUndo' || type === 'historyRedo') {
      // Undo is the document's (the keyboard shortcut is handled in App); the browser's would desync.
      e.preventDefault();
      return;
    }
    if (type.startsWith('format')) {
      e.preventDefault();
      return;
    }
    if (composing || e.isComposing || type === 'insertCompositionText') return;
    let insert: string;
    if (source && (type === 'insertParagraph' || type === 'insertLineBreak')) {
      // Enter ends typing in an edited line.
      e.preventDefault();
      endEditing();
      flushSync();
      box?.focus({ preventScroll: true });
      return;
    }
    if (type === 'insertParagraph' || type === 'insertLineBreak') insert = '\n';
    else if (type.startsWith('insert')) {
      const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      // Nothing plain to insert (a paste of only HTML, say): let the browser insert it, as plain text
      // in a plaintext-only box, and take the result in oninput.
      if (text === '') return;
      insert = text;
    } else if (type.startsWith('delete')) insert = '';
    else return;
    const target = e.getTargetRanges()[0];
    const range = target
      ? { start: offsetOf(el, target.startContainer, target.startOffset), end: offsetOf(el, target.endContainer, target.endOffset) }
      : selectionOffsets(el);
    // Without a range (or a deletion the browser didn't describe), let it edit and take the result in oninput.
    if (!range || (type.startsWith('delete') && range.start === range.end)) return;
    e.preventDefault();
    replace(el, Math.min(range.start, range.end), Math.max(range.start, range.end), insert);
  }

  // Pastes are always plain: the clipboard's plain text, or the text of its HTML when that is all it
  // has (some browsers insert nothing then, others formatting). Images and the like are ignored.
  function onpaste(e: ClipboardEvent) {
    const el = editable;
    const data = e.clipboardData;
    if (!el || !data || composing) return;
    const html = data.getData('text/html');
    const text = data.getData('text/plain') || (html ? htmlText(html) : '');
    const range = selectionOffsets(el);
    if (!range) return;
    e.preventDefault();
    if (text !== '') replace(el, Math.min(range.start, range.end), Math.max(range.start, range.end), text);
  }

  function oninput() {
    if (editable && !composing) sync(editable);
  }

  function oncompositionstart() {
    composing = true;
  }

  function oncompositionend() {
    composing = false;
    if (editable) sync(editable);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !composing && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      endEditing();
      flushSync();
      box?.focus({ preventScroll: true });
    }
  }

  function onblur(e: FocusEvent) {
    // Switching windows or tabs keeps the box open for typing on return.
    if (!document.hasFocus()) return;
    const to = e.relatedTarget as Element | null;
    // The format bar (data-keeps-editing) styles the box being typed in.
    if (to?.closest('[data-keeps-editing]')) return;
    if (editor.editing === obj.id) endEditing();
  }

  /** Sets up the editable as it appears: the model's text, the caret at the end, focus. Runs once per editable. */
  function attachEditable(el: HTMLDivElement) {
    return untrack(() => setUpEditable(el));
  }

  function setUpEditable(el: HTMLDivElement) {
    // plaintext-only keeps pasted and dropped content plain; older engines fall back to true.
    try {
      el.contentEditable = 'plaintext-only';
    } catch {
      el.contentEditable = 'true';
    }
    if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
    show(el, obj.text);
    const stop = editor.onCommit(() => {
      if (composing) {
        composing = false;
        sync(el);
      }
    });
    const hint = editor.caretHint?.id === obj.id ? editor.caretHint : null;
    if (hint) editor.caretHint = null;
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
      setCaret(el, hint ? caretAt(hint.x - obj.x) : obj.text.length);
    }
    return () => {
      stop();
      shown = '';
    };
  }

  // A newly selected box stays in view (on phones the format bar takes room from the pages).
  $effect(() => {
    if (!selected || !box) return;
    const el = box;
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  });

  // The text changed outside typing (undo, redo): show it, caret at the end.
  $effect(() => {
    const el = editable;
    const text = obj.text;
    if (!el || composing || text === shown) return;
    show(el, text);
    if (document.activeElement === el) setCaret(el, text.length);
  });

  /** The caret offset nearest `x` points from the start of an edited line's text. */
  function caretAt(x: number): number {
    return Math.min(obj.text.length, caretIndex(layout, x, (n) => prefixWidth(obj as TextObject, layout, n)));
  }

  /** Starts typing, with the caret at the screen point when given. Call from a click (iOS opens the keyboard only then). */
  function editAt(x?: number, y?: number) {
    startEditing(obj.id);
    flushSync();
    const el = editable;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (x === undefined || y === undefined) {
      setCaret(el, obj.text.length);
      return;
    }
    if (source && box) {
      // The glyphs are laid out by the document's own advances: the caret goes where they put it, not where the stand-in's would.
      setCaret(el, caretAt((x - box.getBoundingClientRect().left) / scale));
      return;
    }
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const pos = doc.caretPositionFromPoint?.(x, y);
    const range = pos ? null : doc.caretRangeFromPoint?.(x, y);
    const node = pos?.offsetNode ?? range?.startContainer;
    const offset = pos?.offset ?? range?.startOffset ?? 0;
    setCaret(el, node && el.contains(node) ? offsetOf(el, node, offset) : obj.text.length);
  }

  // Selecting, dragging and resizing.
  type Drag = { pointer: number; startX: number; startY: number; x: number; y: number; width: number; tailX: number; tailY: number; moved: boolean; dyPx: number; key: string; mode: 'move' | 'left' | 'right' | 'tail' };
  let drag: Drag | null = null;
  /** A drag just ended on this box: the click that follows isn't a tap. */
  let dragged = false;
  /** How the last press started, and whether the box was already selected then. */
  let pressType = 'mouse';
  let wasSelected = false;
  const SIDES = ['left', 'right'] as const;

  function beginDrag(e: PointerEvent, mode: Drag['mode']) {
    const width = obj.width ?? layout.width;
    const tail = obj.type === 'comment' ? { x: obj.tailX, y: obj.tailY } : { x: 0, y: 0 };
    // Reading the page's form lines now means a drop that ends a drag can snap to them.
    if (mode === 'move' && obj.type === 'text') void session.pageRules(obj.page);
    drag = { pointer: e.pointerId, startX: e.clientX, startY: e.clientY, x: obj.x, y: obj.y, width, tailX: tail.x, tailY: tail.y, moved: false, dyPx: 0, key: `${mode}:${obj.id}:${++serial}`, mode };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  function onpointerdown(e: PointerEvent) {
    pressType = e.pointerType;
    wasSelected = selected;
    dragged = false;
    if (editing || e.button !== 0) return;
    // With a shape or drawing tool armed the page under the box takes the press: a shape or stroke is drawn there.
    if (editor.draws) return;
    // So does it with the Comment tool armed: a click there places a comment.
    if (editor.tool === 'comment') return;
    // Edit text picks the page's own text: a box that isn't an edited line is the page's.
    if (editor.tool === 'edittext' && !source) return;
    // The page under the box mustn't place or deselect.
    e.stopPropagation();
    if (editor.tool === 'text' || editor.tool === 'edittext') return;
    if (e.pointerType === 'mouse') {
      // Select now, so one press selects and drags; no text selection or focus change from the press.
      e.preventDefault();
      select(obj.id);
      box?.focus({ preventScroll: true });
    } else if (!selected) {
      // A touch on a box that isn't selected may be the start of a scroll: a tap selects it.
      return;
    }
    beginDrag(e, 'move');
  }

  // Moves, releases and cancels of a handle's gesture bubble up to the box's own handlers (the handle
  // is captured, so they still arrive at it); only the press is handled here, to start the right one.
  function onhandledown(e: PointerEvent, mode: 'left' | 'right' | 'tail') {
    if (e.button !== 0) return;
    e.stopPropagation();
    // Keeps focus (and the caret) in the box being typed in.
    e.preventDefault();
    beginDrag(e, mode);
  }

  function onpointermove(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) < DRAG_SLOP) return;
    d.moved = true;
    d.dyPx = dyPx;
    editor.dragging = true;
    const dx = dxPx / scale;
    const dy = dyPx / scale;
    const min = Math.min(obj.style.size + 2 * pad, pageWidth);
    if (d.mode === 'move') {
      moveTo(obj.id, d.x + dx, d.y + dy, d.key);
    } else if (d.mode === 'tail') {
      moveTail(obj.id, d.tailX + dx, d.tailY + dy, d.key);
    } else if (d.mode === 'right') {
      const width = Math.max(min, Math.min(d.width + dx, pageWidth - d.x));
      resize(obj.id, d.x, width, d.key);
    } else {
      const right = d.x + d.width;
      const x = Math.max(0, Math.min(d.x + dx, right - min));
      resize(obj.id, x, right - x, d.key);
    }
  }

  // A box that goes away mid-drag (undo) must not leave the format bar hidden.
  $effect(() => () => {
    if (drag) editor.dragging = false;
  });

  function onpointerup(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    drag = null;
    editor.dragging = false;
    dragged = d.moved;
    // The drop snaps to a form line near it, as part of the drag's one undo step (not on cancel). Only a drag that
    // ended off its starting height snaps: sliding a box sideways never makes it jump. Alt or Option held at the drop skips it.
    if (d.moved && d.mode === 'move' && d.dyPx !== 0 && e.type === 'pointerup' && !e.altKey) snapText(obj.id, d.key);
  }

  function onclick(e: MouseEvent) {
    if (editor.draws) return;
    // With the Comment tool armed a click on a box is a click on the page (typing in this box is not).
    if (editor.tool === 'comment' && !editing) return;
    if (editor.tool === 'edittext' && !source && !editing) return;
    e.stopPropagation();
    if (editing) return;
    if (dragged) {
      dragged = false;
      return;
    }
    if (editor.tool === 'text' || editor.tool === 'edittext') {
      editAt(e.clientX, e.clientY);
      return;
    }
    // On touch, tapping the selected box again types in it (the double-tap of the spec).
    if (pressType !== 'mouse' && wasSelected) editAt(e.clientX, e.clientY);
    else select(obj.id);
  }

  function ondblclick(e: MouseEvent) {
    if (editor.draws || (editor.tool === 'comment' && !editing) || (editor.tool === 'edittext' && !source && !editing)) return;
    e.stopPropagation();
    if (!editing) editAt(e.clientX, e.clientY);
  }

  function onboxkeydown(e: KeyboardEvent) {
    if (e.target === box && e.key === 'Enter' && !editing) {
      e.preventDefault();
      editAt();
    }
  }
</script>

<!-- A button (pressed when selected) until typing starts, when the textbox inside takes over. -->
<!-- svelte-ignore a11y_no_static_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  class={['text-box', { selected, editing, composing, moving: selected && !editing }]}
  data-object-id={obj.id}
  data-item-type={comment ? 'comment' : undefined}
  data-edited={source ? '' : undefined}
  data-overlap={overlap ? '' : undefined}
  aria-describedby={overlap ? `overlap-${obj.id}` : undefined}
  role={editing ? undefined : 'button'}
  aria-label={editing ? undefined : comment ? copy.itemLabelComment : source ? copy.editedText : undefined}
  aria-pressed={editing ? undefined : selected}
  tabindex={editing ? undefined : 0}
  style:left="{obj.x * scale}px"
  style:top="{obj.y * scale}px"
  style:width="{boxWidth * scale}px"
  style:height="{boxHeight * scale}px"
  style:color={obj.color}
  style:font-family="{family}, sans-serif"
  style:font-size="{obj.style.size * scale}px"
  style:line-height="{layout.lineHeight * scale}px"
  bind:this={box}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={onpointerup}
  {onclick}
  {ondblclick}
  onkeydown={onboxkeydown}
  onfocus={(e) => e.target === box && !selected && !editing && !armed && select(obj.id)}
>
  {#if overlap}
    <span class="visually-hidden" id="overlap-{obj.id}">{copy.editOverlapDescription}</span>
  {/if}
  {#if comment}
    <!-- The bubble: page-sized (so the page's edges clip it, as in the PDF), only its painted path takes presses, so the tail selects and drags the comment too. -->
    <svg
      class="bubble"
      aria-hidden="true"
      focusable="false"
      style:left="{-obj.x * scale}px"
      style:top="{-obj.y * scale}px"
      width={pageWidth * scale}
      height={pageHeight * scale}
      viewBox="0 0 {pageWidth} {pageHeight}"
    >
      <path d={bubble} fill={comment.fill} stroke="currentColor" stroke-width={BUBBLE_LINE} />
    </svg>
  {/if}
  <div class="content" style:clip-path={pageClip} style:inset="{pad * scale}px">
    <div class="lines" aria-hidden={editing}>
      {#if glyphs}
        <!-- The line in the document's own letters: the worker's outlines in em units, y flipped and scaled to the size. -->
        <svg class="glyphs" aria-hidden="true" focusable="false" width={layout.width * scale} height={layout.lineHeight * scale} viewBox="0 0 {layout.width} {layout.lineHeight}">
          {#each drawn as g, i (i)}
            {#if g.kind === 'missing'}
              <rect
                class="missing-glyph"
                x={g.x}
                y={layout.ascent - obj.style.size * 0.75}
                width={g.width}
                height={obj.style.size * 0.75}
                fill="none"
                stroke="currentColor"
                stroke-width={Math.max(0.5, obj.style.size * 0.06)}
              />
            {:else if g.kind === 'text'}
              <text x={g.x} y={layout.ascent} font-family="{family}, sans-serif" font-size={obj.style.size} fill="currentColor">{g.ch}</text>
            {:else}
              <path
                d={g.d}
                fill-rule={g.evenOdd ? 'evenodd' : 'nonzero'}
                transform="translate({g.x} {layout.ascent}) scale({obj.style.size} {-obj.style.size})"
                fill="currentColor"
              />
            {/if}
          {/each}
        </svg>
      {:else}
      {#each layout.lines as line, i (i)}
        <span class="line" style:left="{line.x * scale}px" style:top="{i * layout.lineHeight * scale}px"
          >{#each pieces(line) as piece, j (j)}{#if piece.width === null}{piece.text}{:else}<span
                class="missing"
                style:width="{piece.width * scale}px">{piece.text}</span
              >{/if}{/each}</span
        >
        {#if layout.underline && line.inkWidth > 0}
          <!-- The same rectangle the PDF fills: under the drawn text, at the font's underline. -->
          <span
            class="underline"
            style:left="{line.x * scale}px"
            style:top="{(i * layout.lineHeight + layout.ascent + layout.underline.offset) * scale}px"
            style:width="{line.inkWidth * scale}px"
            style:height="{layout.underline.thickness * scale}px"
          ></span>
        {/if}
      {/each}
      {/if}
    </div>
    {#if editing}
      <div
        class={['editable', obj.width === null ? 'grow' : 'fixed']}
        role="textbox"
        tabindex="0"
        aria-multiline={source ? 'false' : 'true'}
        aria-label={comment ? copy.commentBox : source ? copy.editedText : copy.textBox}
        data-text-editor
        spellcheck="false"
        autocapitalize="off"
        style:width="{obj.width === null ? layout.width * scale : (obj.width - 2 * pad) * scale + 0.5}px"
        style:text-align={obj.style.align}
        style:caret-color={obj.color}
        bind:this={editable}
        {@attach attachEditable}
        {onbeforeinput}
        {onpaste}
        {oninput}
        {oncompositionstart}
        {oncompositionend}
        {onkeydown}
        {onblur}
      ></div>
    {/if}
  </div>
  {#if selected}
    {#each source ? [] : SIDES as side (side)}
      <div
        class={['handle', side]}
        data-handle={side}
        style:pointer-events={armed ? 'none' : undefined}
        aria-hidden="true"
        onpointerdown={(e) => onhandledown(e, side)}
      ></div>
    {/each}
    {#if comment}
      <!-- On the tail's tip: drag it to aim the tail. After the side handles, so where they overlap (the tip sits 12 pt from the bubble's side) it is on top. -->
      <div
        class="handle tail"
        data-handle="tail"
        title={copy.commentTail}
        style:left="{(comment.tailX - obj.x) * scale - 22}px"
        style:top="{(comment.tailY - obj.y) * scale - 22}px"
        style:pointer-events={armed ? 'none' : undefined}
        aria-hidden="true"
        onpointerdown={(e) => onhandledown(e, 'tail')}
      ></div>
    {/if}
  {/if}
</div>

<style>
  .text-box {
    position: absolute;
    min-width: 2px;
    /* Exactly the layout: no browser kerning, ligatures or contextual alternates. */
    font-kerning: none;
    font-variant-ligatures: none;
    font-feature-settings:
      'kern' 0,
      'liga' 0;
    font-synthesis: none;
    white-space: pre;
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }

  .text-box:focus {
    outline: none;
  }

  .text-box.selected {
    outline: 1.5px solid var(--accent);
    outline-offset: 3px;
  }

  .text-box.selected:focus-visible {
    outline-width: 2.5px;
  }

  /* A selected box drags under a finger instead of scrolling the page. */
  .text-box.moving {
    cursor: move;
    touch-action: none;
  }

  .text-box.editing {
    outline-style: dashed;
  }

  /* An edited line that has grown into other text of the page: outlined whether or not it is selected. */
  .text-box[data-overlap] {
    outline: 1.5px dashed var(--danger);
    outline-offset: 3px;
  }

  .text-box[data-overlap].selected:focus-visible {
    outline-width: 2.5px;
  }

  /* Read by assistive technology only (the overlap outline's description). */
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .glyphs {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
  }

  /* A borrowed letter is measured by the layout's advances, as in the PDF: no kerning, no ligatures. */
  .glyphs text {
    font-kerning: none;
    font-variant-ligatures: none;
    font-feature-settings:
      'kern' 0,
      'liga' 0;
    white-space: pre;
  }

  .glyphs .missing-glyph {
    opacity: 0.6;
  }

  .content {
    position: absolute;
    inset: 0;
  }

  /* The bubble's outline and fill in the text's colour and the comment's own fill; below the text. */
  .bubble {
    position: absolute;
    overflow: hidden;
    pointer-events: none;
  }

  .bubble path {
    pointer-events: visiblePainted;
    stroke-linejoin: miter;
  }

  .lines {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .line {
    position: absolute;
    white-space: pre;
  }

  /* At least a pixel, so a thin underline stays visible when zoomed out; its top is exact. */
  .underline {
    position: absolute;
    min-height: 1px;
    background: currentColor;
  }

  /* A character no bundled font has: an empty box as wide as the missing glyph the PDF draws. */
  .missing {
    display: inline-block;
    box-sizing: border-box;
    height: 0.75em;
    vertical-align: -0.05em;
    border: max(1px, 0.06em) solid currentColor;
    color: transparent;
    overflow: hidden;
    opacity: 0.6;
  }

  .missing::selection {
    color: transparent;
  }

  /* The text is drawn by .lines; the editable only provides the caret, selection and input. */
  .editable {
    position: absolute;
    top: 0;
    left: 0;
    min-height: 100%;
    min-width: 1px;
    margin: 0;
    padding: 0;
    color: transparent;
    outline: none;
    cursor: text;
    -webkit-user-select: text;
    user-select: text;
    -webkit-text-fill-color: transparent;
  }

  .editable.grow {
    white-space: pre;
    /* Room for the caret after the last character, outside the aligned width. */
    padding-right: 2px;
  }

  .editable.fixed {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /* While an input method composes, its text is shown as the browser lays it out. */
  .composing .editable {
    color: inherit;
    -webkit-text-fill-color: currentColor;
  }

  .composing .lines {
    visibility: hidden;
  }

  /* 44 px targets just outside the box's edges, so the whole box still drags; the grip sits on the edge. */
  .handle {
    position: absolute;
    top: 50%;
    width: 44px;
    height: 44px;
    margin-top: -22px;
    cursor: ew-resize;
    touch-action: none;
  }

  .handle.left {
    right: 100%;
  }

  .handle.right {
    left: 100%;
  }

  .handle::after {
    content: '';
    position: absolute;
    top: 50%;
    width: 8px;
    height: 18px;
    margin-top: -9px;
    border-radius: 4px;
    background: var(--surface);
    border: 1.5px solid var(--accent);
    box-sizing: border-box;
  }

  /* Centred on the outline, which sits 3 px outside the box. */
  .handle.left::after {
    right: -1px;
  }

  .handle.right::after {
    left: -1px;
  }

  /* A round grip on the tail's tip inside a 44 px target; not an edge handle. */
  .handle.tail {
    /* Above the side handles, which it overlaps on a short bubble (the tip sits 12 pt from the bubble's side): its grip is always reachable. */
    z-index: 1;
    margin: 0;
    cursor: move;
    border-radius: 50%;
  }

  .handle.tail::after {
    left: 50%;
    top: 50%;
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    border-radius: 50%;
  }
</style>
