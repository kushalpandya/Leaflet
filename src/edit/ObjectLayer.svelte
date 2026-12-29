<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import { session } from '../app/session.svelte';
  import { WHITEOUT_FILL } from '../engine/geometry';
  import type { ViewStroke } from '../engine/pen';
  import { selectQuads } from '../engine/markup';
  import { isItem, isLine, isRedact, type MarkupKind, type PageSize, type PageText, type TextRun } from '../engine/types';
  import { addStroke, deselect, drawRedaction, editRun, drawShape, markPage, markText, markupColorOf, placeComment, placeRedaction, placeShape, placeText } from './actions';
  import FieldLayer from '../forms/FieldLayer.svelte';
  import { editor } from './editor.svelte';
  import EditMask from './EditMask.svelte';
  import { runAt } from './edittext';
  import FormatBar from './FormatBar.svelte';
  import { PAGE_GAP } from '../viewer/layout';
  import { DRAG_SLOP } from './gesture';
  import ItemBox from './ItemBox.svelte';
  import LineBox from './LineBox.svelte';
  import MarkupBox from './MarkupBox.svelte';
  import MarkupPreview from './MarkupPreview.svelte';
  import PenPreview from './PenPreview.svelte';
  import RedactBox from './RedactBox.svelte';
  import RedactPreview from './RedactPreview.svelte';
  import ShapePreview from './ShapePreview.svelte';
  import TextBox from './TextBox.svelte';

  type Props = {
    /** The page, 0-based. */
    index: number;
    page: PageSize;
    /** CSS pixels per point. */
    scale: number;
  };

  let { index, page, scale }: Props = $props();

  const objects = $derived(session.edits.objects.filter((o) => o.page === index));
  /** Each box's element: the format bar is placed from its selected box's. */
  const elements = $state<Record<string, HTMLDivElement | null>>({});

  let layer = $state<HTMLDivElement | null>(null);

  /** `e`'s place on this page, in points. */
  function pointOf(e: MouseEvent): { x: number; y: number } {
    const rect = layer!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / scale, y: (e.clientY - rect.top) / scale };
  }

  // Drawing with a shape or the Redact tool armed: a mouse or pen press starts a drag that draws the shape; a finger
  // never draws (its drag scrolls), and neither does a press that never moves (its click places one).
  type Draw = { pointer: number; clientX: number; clientY: number; from: { x: number; y: number }; to: { x: number; y: number }; shift: boolean; moved: boolean };
  let draw = $state<Draw | null>(null);
  // Drawing with the Pen or the Highlighter armed: a mouse or pen press starts a stroke that every move extends.
  // A finger never draws, and a press that never moves still leaves a dot.
  type Stroke = { pointer: number; points: ViewStroke; highlighter: boolean };
  let stroke = $state.raw<Stroke | null>(null);
  // Marking text with the Markup tool armed: a mouse or pen press starts a selection (the page's text is read as
  // it starts), moves past the slop show what a drag would mark, and a release marks it. A finger never marks (its
  // drag scrolls), and a press that never moves marks the word under it through the click that follows (so a tap does too; a pen marks on release, see onpointerup).
  type Mark = { press: number; kind: MarkupKind; pointer: number; clientX: number; clientY: number; from: { x: number; y: number }; to: { x: number; y: number }; moved: boolean; text: PageText | null };
  let mark = $state.raw<Mark | null>(null);
  /** Counts the markup presses: the text read for one press goes to that press's selection, however often the selection object has been replaced since. */
  let presses = 0;
  /** A drag just drew a shape or stroke: the click that follows it isn't a placing click. */
  let drew = false;
  /** A pen is drawing: its touch events are cancelled (see the listeners below), a finger's never. */
  let penDrawing = false;

  function onpointerdown(e: PointerEvent) {
    drew = false;
    const pens = editor.tool === 'pen' || editor.tool === 'highlighter';
    const marking = editor.tool === 'markup';
    if ((editor.tool !== 'shape' && editor.tool !== 'redact' && !pens && !marking) || e.button !== 0 || e.pointerType === 'touch') return;
    // The format bar floats inside this layer: its presses aren't the page's.
    if ((e.target as Element).closest('.format-bar')) return;
    const at = pointOf(e);
    if (marking) {
      const started: Mark = { press: ++presses, kind: editor.markupKind, pointer: e.pointerId, clientX: e.clientX, clientY: e.clientY, from: at, to: at, moved: false, text: null };
      mark = started;
      void markText(index).then((text) => {
        // Still the same press (a newer one, a release or a tool change ended it): the preview can use the text.
        // The selection object itself has usually been replaced by moves meanwhile, so the press is matched by its number.
        if (text && mark?.press === started.press) mark = { ...mark, text };
      });
    } else if (pens) stroke = { pointer: e.pointerId, points: [pointAt(e, at)], highlighter: editor.tool === 'highlighter' };
    else draw = { pointer: e.pointerId, clientX: e.clientX, clientY: e.clientY, from: at, to: at, shift: e.shiftKey, moved: false };
    penDrawing = e.pointerType === 'pen';
    // No text selection while dragging.
    e.preventDefault();
    try {
      layer!.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer has: the drag goes on while it stays over the layer.
    }
  }

  /** `e` as a stroke point: its place on this page (kept on it) with its pressure (0.5 for anything but a pen). */
  function pointAt(e: PointerEvent, at = pointOf(e)): [number, number, number] {
    return [Math.max(0, Math.min(at.x, page.width)), Math.max(0, Math.min(at.y, page.height)), e.pointerType === 'pen' ? e.pressure : 0.5];
  }

  // Edit text armed: the run under a mouse gets a dashed outline (a finger has no hover; its tap picks).
  // The mouse's last point on this page; the run under it follows from the runs, so one that arrives under a still mouse is outlined.
  // The client point is kept as well: scrolling or zooming moves the page under a still mouse, so the page point is read again then.
  let mouseAt = $state.raw<{ x: number; y: number } | null>(null);
  let mouseClient: { x: number; y: number } | null = null;

  /** The page point under the mouse's last client point, or null once that point is not over this page (or there is no mouse). */
  function pointUnderMouse(): { x: number; y: number } | null {
    if (!mouseClient || !layer) return null;
    const rect = layer.getBoundingClientRect();
    const x = (mouseClient.x - rect.left) / scale;
    const y = (mouseClient.y - rect.top) / scale;
    return x < 0 || y < 0 || x > page.width || y > page.height ? null : { x, y };
  }

  function forgetMouse() {
    mouseClient = null;
    mouseAt = null;
  }
  // A line already edited has its own box, which takes the click, so only the page's own text is outlined.
  const hover = $derived.by((): TextRun | null => {
    if (!mouseAt || editor.tool !== 'edittext') return null;
    const edited = new Set<string>();
    for (const o of objects) if (o.type === 'text' && o.source) edited.add(o.source.key);
    const runs = session.peekRuns(index)?.runs ?? [];
    const run = runAt(runs, mouseAt.x, mouseAt.y);
    return run && !edited.has(run.key) ? run : null;
  });

  function onpointermove(e: PointerEvent) {
    if (editor.tool === 'edittext' && e.pointerType === 'mouse') {
      mouseClient = { x: e.clientX, y: e.clientY };
      mouseAt = pointOf(e);
      return;
    }
    const s = stroke;
    if (s && e.pointerId === s.pointer) {
      // Every sample the browser coalesced into this event, so a fast stroke stays smooth.
      const samples = e.getCoalescedEvents?.() ?? [];
      const added = (samples.length > 0 ? samples : [e]).map((sample) => pointAt(sample));
      stroke = { ...s, points: [...s.points, ...added] };
      return;
    }
    const m = mark;
    if (m && e.pointerId === m.pointer) {
      if (!m.moved && Math.hypot(e.clientX - m.clientX, e.clientY - m.clientY) < DRAG_SLOP) return;
      mark = { ...m, moved: true, to: pointOf(e) };
      return;
    }
    const d = draw;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.moved && Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) < DRAG_SLOP) return;
    draw = { ...d, moved: true, to: pointOf(e), shift: e.shiftKey };
  }

  function onpointerup(e: PointerEvent) {
    const s = stroke;
    if (s && e.pointerId === s.pointer) {
      stroke = null;
      penDrawing = false;
      drew = true;
      const last = s.points[s.points.length - 1];
      const end = pointAt(e);
      addStroke(index, end[0] === last[0] && end[1] === last[1] ? s.points : [...s.points, end], s.highlighter);
      return;
    }
    const m = mark;
    if (m && e.pointerId === m.pointer) {
      mark = null;
      penDrawing = false;
      drew = true;
      // A press that never moved marks the word under it. A mouse's (or a finger's) click that follows does it; a
      // pen's may never come (the pen's touchstart is cancelled, and WebKit then sends no click), so it marks here
      // and the click, if it does come, is ignored (`drew`).
      if (!m.moved) {
        if (e.pointerType === 'pen') void markPage(index, m.from, undefined, m.kind);
        else drew = false;
        return;
      }
      void markPage(index, m.from, pointOf(e), m.kind);
      return;
    }
    const d = draw;
    if (!d || e.pointerId !== d.pointer) return;
    draw = null;
    penDrawing = false;
    if (!d.moved) {
      // As for marking: a pen's tap places the default shape here, since its click may never come.
      if (e.pointerType === 'pen') {
        drew = true;
        focusNew(editor.tool === 'redact' ? placeRedaction(index, d.from.x, d.from.y) : placeShape(index, d.from.x, d.from.y));
      }
      return;
    }
    drew = true;
    const to = pointOf(e);
    focusNew(editor.tool === 'redact' ? drawRedaction(index, d.from.x, d.from.y, to.x, to.y) : drawShape(index, d.from.x, d.from.y, to.x, to.y, e.shiftKey));
  }

  function ondrawcancel(e: PointerEvent) {
    if (stroke && e.pointerId === stroke.pointer) {
      stroke = null;
      penDrawing = false;
    }
    if (mark && e.pointerId === mark.pointer) {
      mark = null;
      penDrawing = false;
    }
    if (draw && e.pointerId === draw.pointer) {
      draw = null;
      penDrawing = false;
    }
  }

  // A pen's touches would pan the page, or go to Scribble as handwriting: cancelled, while (and only while)
  // a draw started by a pen is in progress. Pointer events arrive before the touch events they belong to, so
  // `penDrawing` is known by then. Added by hand: Svelte's touch handlers are passive and can't cancel.
  $effect(() => {
    const el = layer;
    if (!el) return;
    const cancel = (e: TouchEvent) => {
      if (penDrawing && e.cancelable) e.preventDefault();
    };
    el.addEventListener('touchstart', cancel, { passive: false });
    el.addEventListener('touchmove', cancel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', cancel);
      el.removeEventListener('touchmove', cancel);
    };
  });

  // With the Text tool armed the page's form lines are read ahead (once per page, kept by the session), so the click
  // that places a box finds them; placing never waits for them.
  $effect(() => {
    if (editor.tool === 'text') void session.pageRules(index);
  });

  // Edit text reads the page's text runs: while the tool is armed (so a click finds its run), and for every page that holds
  // an edited line (the overlap check needs the other runs, and so does the stored line's original, after a reload).
  const hasEdits = $derived(objects.some((o) => o.type === 'text' && o.source !== undefined));
  $effect(() => {
    if (editor.tool === 'edittext' || hasEdits) void session.pageRuns(index);
  });

  // A tool disarmed with a draw or stroke in progress (Escape) leaves no preview behind.
  $effect(() => {
    if (editor.tool !== 'shape' && editor.tool !== 'redact') draw = null;
    if (editor.tool !== 'pen' && editor.tool !== 'highlighter') stroke = null;
    if (editor.tool !== 'markup') mark = null;
    if (editor.tool !== 'edittext') forgetMouse();
    if (!editor.draws) penDrawing = false;
  });

  // Another tab took over editing: the layer is inert, so a gesture in progress never gets its release. Its preview and pointer state go.
  $effect(() => {
    if (!session.readOnly) return;
    const ids = untrack(() => [draw?.pointer, stroke?.pointer, mark?.pointer]);
    for (const id of ids) {
      if (id === undefined) continue;
      try {
        layer?.releasePointerCapture(id);
      } catch {
        // The browser no longer has that pointer.
      }
    }
    draw = null;
    stroke = null;
    mark = null;
    penDrawing = false;
    drew = false;
    forgetMouse();
  });

  // The outline follows the page under a still mouse: scrolling the viewer and zooming read the point again.
  $effect(() => {
    void scale;
    if (mouseClient) mouseAt = pointUnderMouse();
  });
  $effect(() => {
    const view = layer?.closest<HTMLElement>('[data-doc-id]');
    if (!view || editor.tool !== 'edittext') return;
    const follow = () => {
      if (mouseClient) mouseAt = pointUnderMouse();
    };
    view.addEventListener('scroll', follow, { passive: true });
    return () => view.removeEventListener('scroll', follow);
  });

  /**
   * Focus goes to a shape just drawn, as a mouse press on one would: otherwise it stays on the Shapes
   * button, where the arrow keys open its menu instead of nudging the shape.
   */
  function focusNew(id: string | null) {
    if (id === null) return;
    flushSync();
    document.querySelector<HTMLElement>(`[data-object-id="${id}"]`)?.focus({ preventScroll: true });
  }

  // A click (or tap) on the page itself: with the Text tool, a new box there; with the Comment tool, a comment whose tail points there; with a shape tool, a shape
  // there; otherwise it clears the selection. A click, not a press, so a touch that scrolls places nothing.
  function onclick(e: MouseEvent) {
    if (drew) {
      drew = false;
      return;
    }
    if (editor.tool === 'shape' || editor.tool === 'redact') {
      const at = pointOf(e);
      focusNew(editor.tool === 'redact' ? placeRedaction(index, at.x, at.y) : placeShape(index, at.x, at.y));
      return;
    }
    // A click or a finger's tap marks the word under it (a drag's own click was ignored above).
    if (editor.tool === 'markup') {
      void markPage(index, pointOf(e));
      return;
    }
    // Edit text: a click or tap on a run of the page's own text edits it; anywhere else ends typing and clears the
    // selection, the tool staying armed (Firefox doesn't move focus off the line for a press on the layer).
    if (editor.tool === 'edittext') {
      const at = pointOf(e);
      const runs = session.peekRuns(index);
      const run = runs && runAt(runs.runs, at.x, at.y);
      if (!runs || !run) {
        deselect();
        return;
      }
      forgetMouse();
      const id = editRun(index, run, runs.fonts, at.x);
      if (id === '') return;
      // Focus within the click itself: iOS opens the keyboard only then.
      flushSync();
      document.querySelector<HTMLElement>(`[data-object-id="${id}"] [data-text-editor]`)?.focus({ preventScroll: true });
      return;
    }
    if (editor.tool !== 'text' && editor.tool !== 'comment') {
      deselect();
      return;
    }
    const x = pointOf(e).x;
    const y = pointOf(e).y;
    const id = editor.tool === 'comment' ? placeComment(index, x, y) : placeText(index, x, y, !e.altKey);
    if (id === null) return;
    // Focus within the click itself: iOS opens the keyboard only then.
    flushSync();
    document.querySelector<HTMLElement>(`[data-object-id="${id}"] [data-text-editor]`)?.focus({ preventScroll: true });
  }
</script>

<!-- Pointer only: keyboard users place nothing here, they select boxes with Tab. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<!-- Inert while another tab edits the document: the boxes show, but can't be selected or changed. -->
<div
  bind:this={layer}
  class={['layer', { picking: editor.tool === 'edittext', overrun: hover !== null, placing: editor.tool === 'text' || editor.tool === 'comment', drawing: editor.draws, marking: editor.tool === 'markup' }]}
  data-scale={scale}
  inert={session.readOnly}
  {onclick}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={ondrawcancel}
  onlostpointercapture={ondrawcancel}
  onpointerleave={forgetMouse}
>
  <!-- Under everything: where the page's own text was replaced, the paper hides the original glyphs. -->
  {#each objects as obj (obj.id)}
    {#if obj.type === 'text' && obj.source}
      <EditMask source={obj.source} {scale} />
    {/if}
  {/each}
  <FieldLayer {index} {scale} />
  {#each objects as obj (obj.id)}
    {#if obj.type === 'text' || obj.type === 'comment'}
      <TextBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
      <!-- Right after its box, so Tab goes from the box to its bar. It floats (fixed), so the layer never clips it. -->
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if isItem(obj)}
      <ItemBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} roomAbove={index === 0 ? PAGE_GAP : Infinity} bind:box={elements[obj.id]} />
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if obj.type === 'markup'}
      <MarkupBox {obj} {scale} bind:box={elements[obj.id]} />
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if isRedact(obj)}
      <RedactBox {obj} {scale} bind:box={elements[obj.id]} />
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if isLine(obj)}
      <LineBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {/if}
  {/each}
  {#if hover && editor.tool === 'edittext'}
    <div
      class="run-hover"
      aria-hidden="true"
      style:left="{hover.box[0] * scale}px"
      style:top="{hover.box[1] * scale}px"
      style:width="{(hover.box[2] - hover.box[0]) * scale}px"
      style:height="{(hover.box[3] - hover.box[1]) * scale}px"
    ></div>
  {/if}
  {#if stroke}
    <PenPreview
      points={stroke.points}
      highlighter={stroke.highlighter}
      style={stroke.highlighter ? editor.lastHighlighterStyle : editor.lastPenStyle}
      pageWidth={page.width}
      pageHeight={page.height}
    />
  {/if}
  {#if mark?.moved && mark.text}
    <MarkupPreview
      quads={selectQuads(mark.text, mark.from, mark.to)}
      kind={editor.markupKind}
      color={markupColorOf(editor.markupKind)}
      pageWidth={page.width}
      pageHeight={page.height}
    />
  {/if}
  {#if draw?.moved && editor.tool === 'redact'}
    <RedactPreview
      kind={editor.redactKind}
      fill={editor.redactKind === 'whiteout' ? WHITEOUT_FILL : editor.lastRedactFill}
      from={draw.from}
      to={draw.to}
      pageWidth={page.width}
      pageHeight={page.height}
    />
  {:else if draw?.moved}
    <ShapePreview
      kind={editor.shapeKind}
      from={draw.from}
      to={draw.to}
      shift={draw.shift}
      style={editor.lastShapeStyle}
      pageWidth={page.width}
      pageHeight={page.height}
    />
  {/if}
</div>

<style>
  .layer {
    position: absolute;
    inset: 0;
  }

  .placing {
    cursor: text;
  }

  /* Edit text: the I-beam over a run, the plain pointer elsewhere. */
  .picking {
    cursor: default;
  }

  .picking.overrun {
    cursor: text;
  }

  /* The run a click would edit. */
  .run-hover {
    position: absolute;
    box-sizing: border-box;
    border: 1.5px dashed var(--accent);
    pointer-events: none;
  }

  .drawing {
    cursor: crosshair;
    -webkit-user-select: none;
    user-select: none;
  }

  /* Marking text: the I-beam, as over text. */
  .marking {
    cursor: text;
  }
</style>
