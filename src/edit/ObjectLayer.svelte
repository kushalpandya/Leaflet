<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { flushSync } from 'svelte';
  import { session } from '../app/session.svelte';
  import type { ViewStroke } from '../engine/pen';
  import { isItem, isLine, type PageSize } from '../engine/types';
  import { addStroke, deselect, drawShape, placeShape, placeText } from './actions';
  import { editor } from './editor.svelte';
  import FormatBar from './FormatBar.svelte';
  import ItemBox from './ItemBox.svelte';
  import LineBox from './LineBox.svelte';
  import PenPreview from './PenPreview.svelte';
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

  // Drawing with a shape tool armed: a mouse or pen press starts a drag that draws the shape; a finger
  // never draws (its drag scrolls), and neither does a press that never moves (its click places one).
  type Draw = { pointer: number; clientX: number; clientY: number; from: { x: number; y: number }; to: { x: number; y: number }; shift: boolean; moved: boolean };
  let draw = $state<Draw | null>(null);
  // Drawing with the Pen or the Highlighter armed: a mouse or pen press starts a stroke that every move extends.
  // A finger never draws, and a press that never moves still leaves a dot.
  type Stroke = { pointer: number; points: ViewStroke; highlighter: boolean };
  let stroke = $state.raw<Stroke | null>(null);
  /** A drag just drew a shape or stroke: the click that follows it isn't a placing click. */
  let drew = false;
  /** A pen is drawing: its touch events are cancelled (see the listeners below), a finger's never. */
  let penDrawing = false;
  /** Pointer travel before a press counts as a drag, in CSS pixels. */
  const DRAW_SLOP = 4;

  function onpointerdown(e: PointerEvent) {
    drew = false;
    const pens = editor.tool === 'pen' || editor.tool === 'highlighter';
    if ((editor.tool !== 'shape' && !pens) || e.button !== 0 || e.pointerType === 'touch') return;
    // The format bar floats inside this layer: its presses aren't the page's.
    if ((e.target as Element).closest('.format-bar')) return;
    const at = pointOf(e);
    if (pens) stroke = { pointer: e.pointerId, points: [pointAt(e, at)], highlighter: editor.tool === 'highlighter' };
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

  function onpointermove(e: PointerEvent) {
    const s = stroke;
    if (s && e.pointerId === s.pointer) {
      // Every sample the browser coalesced into this event, so a fast stroke stays smooth.
      const samples = e.getCoalescedEvents?.() ?? [];
      const added = (samples.length > 0 ? samples : [e]).map((sample) => pointAt(sample));
      stroke = { ...s, points: [...s.points, ...added] };
      return;
    }
    const d = draw;
    if (!d || e.pointerId !== d.pointer) return;
    if (!d.moved && Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) < DRAW_SLOP) return;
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
    const d = draw;
    if (!d || e.pointerId !== d.pointer) return;
    draw = null;
    penDrawing = false;
    if (!d.moved) return;
    drew = true;
    const to = pointOf(e);
    focusNew(drawShape(index, d.from.x, d.from.y, to.x, to.y, e.shiftKey));
  }

  function ondrawcancel(e: PointerEvent) {
    if (stroke && e.pointerId === stroke.pointer) {
      stroke = null;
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

  // A tool disarmed with a draw or stroke in progress (Escape) leaves no preview behind.
  $effect(() => {
    if (editor.tool !== 'shape') draw = null;
    if (editor.tool !== 'pen' && editor.tool !== 'highlighter') stroke = null;
    if (!editor.draws) penDrawing = false;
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

  // A click (or tap) on the page itself: with the Text tool, a new box there; with a shape tool, a shape
  // there; otherwise it clears the selection. A click, not a press, so a touch that scrolls places nothing.
  function onclick(e: MouseEvent) {
    if (drew) {
      drew = false;
      return;
    }
    if (editor.tool === 'shape') {
      const at = pointOf(e);
      focusNew(placeShape(index, at.x, at.y));
      return;
    }
    if (editor.tool !== 'text') {
      deselect();
      return;
    }
    const x = pointOf(e).x;
    const y = pointOf(e).y;
    const id = placeText(index, x, y);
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
  class={['layer', { placing: editor.tool === 'text', drawing: editor.draws }]}
  data-scale={scale}
  inert={session.readOnly}
  {onclick}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={ondrawcancel}
  onlostpointercapture={ondrawcancel}
>
  {#each objects as obj (obj.id)}
    {#if obj.type === 'text'}
      <TextBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
      <!-- Right after its box, so Tab goes from the box to its bar. It floats (fixed), so the layer never clips it. -->
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if isItem(obj)}
      <!-- Marks and comments have no element yet: they are saved and restored, and show nothing here. -->
      <ItemBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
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
  {#if stroke}
    <PenPreview
      points={stroke.points}
      highlighter={stroke.highlighter}
      style={stroke.highlighter ? editor.lastHighlighterStyle : editor.lastPenStyle}
      pageWidth={page.width}
      pageHeight={page.height}
    />
  {/if}
  {#if draw?.moved}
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

  .drawing {
    cursor: crosshair;
    -webkit-user-select: none;
    user-select: none;
  }
</style>
