<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { arrowHeadSegments, lineSegments, segmentsToSvg } from '../engine/shapes';
  import type { LineObject } from '../engine/types';
  import { moveLineEnd, moveTo, select } from './actions';
  import { editor } from './editor.svelte';

  type Props = {
    /** A line or an arrow: two ends in view space. */
    obj: LineObject;
    /** CSS pixels per point. */
    scale: number;
    /** The page's shown size in points: nothing is drawn outside it. */
    pageWidth: number;
    pageHeight: number;
    /** The line's element, for the format bar that floats beside it. */
    box?: HTMLDivElement | null;
  };

  let { obj, scale, pageWidth, pageHeight, box = $bindable() }: Props = $props();

  /** Room, in px, between the element's edge and the line's bounds, so the element is never flat. */
  const PAD = 8;

  const selected = $derived(editor.selected === obj.id);
  /** A shape or text tool is armed: presses go to the page, so the handles take none. */
  const armed = $derived(editor.tool !== 'select');
  const label = $derived(obj.arrow ? copy.itemLabelArrow : copy.itemLabelLine);
  const minX = $derived(Math.min(obj.x1, obj.x2));
  const minY = $derived(Math.min(obj.y1, obj.y2));
  const maxX = $derived(Math.max(obj.x1, obj.x2));
  const maxY = $derived(Math.max(obj.y1, obj.y2));
  /** The element's top-left, in px from the page's. */
  const left = $derived(minX * scale - PAD);
  const top = $derived(minY * scale - PAD);
  /** The same segments the PDF is drawn from. */
  const shaft = $derived(segmentsToSvg(lineSegments(obj)));
  const head = $derived(obj.arrow ? segmentsToSvg(arrowHeadSegments(obj)) : '');
  const whole = $derived(`M${obj.x1} ${obj.y1}L${obj.x2} ${obj.y2}`);
  /** The line takes presses over at least 12 CSS pixels, so a thin one stays easy to hit. */
  const hitWidth = $derived(Math.max(obj.thickness, 12 / scale));
  /** Where the points are drawn: the group maps view-space points into the element, in px. */
  const place = $derived(`translate(${PAD - minX * scale} ${PAD - minY * scale}) scale(${scale})`);
  /** An end's handle centre, in px within the element. */
  const startAt = $derived({ x: PAD + (obj.x1 - minX) * scale, y: PAD + (obj.y1 - minY) * scale });
  const endAt = $derived({ x: PAD + (obj.x2 - minX) * scale, y: PAD + (obj.y2 - minY) * scale });

  /** The page's corners relative to the element, as a clip: the PDF clips anything past the page, so the screen does too. */
  const pageClip = $derived(
    `polygon(${[
      [0, 0],
      [pageWidth, 0],
      [pageWidth, pageHeight],
      [0, pageHeight],
    ]
      .map(([px, py]) => `${px * scale - left}px ${py * scale - top}px`)
      .join(', ')})`,
  );

  // A newly selected line stays in view (on phones the format bar takes room from the pages).
  $effect(() => {
    if (!selected || !box) return;
    const el = box;
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  });

  // Selecting, dragging and moving an end: one gesture, one merge key, one step to undo.
  type Drag = {
    pointer: number;
    startX: number;
    startY: number;
    moved: boolean;
    key: string;
    mode: 'move' | 'start' | 'end';
    /** Where the thing dragged was when the press began, in points: the box's top-left for a move, the end for an end. */
    x: number;
    y: number;
  };
  let drag: Drag | null = null;
  let serial = 0;
  /** A drag just ended on this line: the click that follows isn't a tap. */
  let dragged = false;
  /** Pointer travel before a press counts as a drag, in CSS pixels. */
  const DRAG_SLOP = 4;

  function begin(e: PointerEvent, mode: Drag['mode']) {
    drag = {
      pointer: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      key: `${mode === 'move' ? 'move' : 'end'}:${obj.id}:${++serial}`,
      mode,
      x: mode === 'move' ? minX : mode === 'start' ? obj.x1 : obj.x2,
      y: mode === 'move' ? minY : mode === 'start' ? obj.y1 : obj.y2,
    };
    // The captured element is the one pressed: the line's own box takes no presses, its stroke and handles do.
    (e.target as Element).setPointerCapture?.(e.pointerId);
  }

  function onpointerdown(e: PointerEvent) {
    dragged = false;
    // With the Text or a shape tool armed a click on a line places there: the page under it takes the press.
    if (e.button !== 0 || editor.tool !== 'select') return;
    // The page under the line mustn't deselect.
    e.stopPropagation();
    if (e.pointerType === 'mouse') {
      // Select now, so one press selects and drags; no focus change from the press itself.
      e.preventDefault();
      select(obj.id);
      box?.focus({ preventScroll: true });
    } else if (!selected) {
      // A touch on a line that isn't selected may be the start of a scroll: a tap selects it.
      return;
    }
    begin(e, 'move');
  }

  // Moves, releases and cancels of a handle's gesture bubble up to the line's own handlers (the handle
  // is captured, so they still arrive at it); only the press is handled here, to start the right one.
  function onhandledown(e: PointerEvent, mode: 'start' | 'end') {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    begin(e, mode);
  }

  function onpointermove(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) < DRAG_SLOP) return;
    d.moved = true;
    editor.dragging = true;
    const x = d.x + dxPx / scale;
    const y = d.y + dyPx / scale;
    if (d.mode === 'move') moveTo(obj.id, x, y, d.key);
    else moveLineEnd(obj.id, d.mode === 'start' ? 1 : 2, x, y, e.shiftKey, d.key);
  }

  // A line that goes away mid-drag (undo) must not leave the format bar hidden.
  $effect(() => () => {
    if (drag) editor.dragging = false;
  });

  function onpointerup(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    drag = null;
    editor.dragging = false;
    dragged = d.moved;
  }

  function onclick(e: MouseEvent) {
    if (editor.tool !== 'select') return;
    e.stopPropagation();
    if (dragged) {
      dragged = false;
      return;
    }
    select(obj.id);
  }

  // Enter or Space on the focused line selects it (focusing already did): nothing more happens, and
  // Space doesn't scroll the page.
  function onkeydown(e: KeyboardEvent) {
    if (e.target === box && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      select(obj.id);
    }
  }

  // Focus inside the line is kept by hand (removing a focused element fires no event to read it from):
  // when the line goes away with focus on it (Delete), focus goes to the viewer, which can hold it,
  // never to another object (focusing one selects it, and the next Delete would remove that too).
  let focused = false;

  function onfocusin() {
    focused = true;
  }

  function onfocusout(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && !box?.contains(to)) focused = false;
  }

  /** Runs once, when the element is mounted; its cleanup runs only when the line goes away (not when it changes). */
  function watchRemoval(el: HTMLElement) {
    const view = el.closest<HTMLElement>('[data-doc-id]');
    return () => {
      if (!focused) return;
      focused = false;
      // After the removal has reached the page, whichever order the teardown ran in.
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        view?.focus({ preventScroll: true });
      });
    };
  }
</script>

<!-- A button (pressed when selected): Tab reaches it, arrow keys move it, Delete removes it. -->
<div
  class={['line', { selected, moving: selected }]}
  data-object-id={obj.id}
  data-item-type="line"
  role="button"
  aria-pressed={selected}
  aria-label={label}
  tabindex="0"
  style:left="{left}px"
  style:top="{top}px"
  style:width="{(maxX - minX) * scale + 2 * PAD}px"
  style:height="{(maxY - minY) * scale + 2 * PAD}px"
  bind:this={box}
  {@attach watchRemoval}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={onpointerup}
  {onclick}
  {onkeydown}
  {onfocusin}
  {onfocusout}
  onfocus={(e) => e.target === box && !selected && select(obj.id)}
>
  <div class="content" style:clip-path={pageClip}>
    <svg aria-hidden="true" focusable="false">
      <g transform={place}>
        <path d={shaft} fill="none" stroke={obj.stroke} stroke-width={obj.thickness} stroke-linecap="butt" />
        {#if obj.arrow}
          <path d={head} fill={obj.stroke} stroke="none" />
        {/if}
        <path class="hit" d={whole} fill="none" stroke="transparent" stroke-width={hitWidth} stroke-linecap="round" />
      </g>
    </svg>
  </div>
  {#if selected}
    <div
      class="handle"
      data-handle="start"
      style:pointer-events={armed ? 'none' : undefined}
      aria-hidden="true"
      title={copy.lineEndStart}
      style:left="{startAt.x - 22}px"
      style:top="{startAt.y - 22}px"
      onpointerdown={(e) => onhandledown(e, 'start')}
    ></div>
    <div
      class="handle"
      data-handle="end"
      style:pointer-events={armed ? 'none' : undefined}
      aria-hidden="true"
      title={copy.lineEndEnd}
      style:left="{endAt.x - 22}px"
      style:top="{endAt.y - 22}px"
      onpointerdown={(e) => onhandledown(e, 'end')}
    ></div>
  {/if}
</div>

<style>
  /* The element's own box takes no presses (it is only the bounds of the line, for the format bar to float
     beside): the stroke does, through the hit path, and the handles. */
  .line {
    position: absolute;
    box-sizing: border-box;
    pointer-events: none;
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }

  .line:focus {
    outline: none;
  }

  .line.selected {
    outline: 1.5px solid var(--accent);
    outline-offset: 3px;
  }

  .line.selected:focus-visible {
    outline-width: 2.5px;
  }

  /* A selected line drags under a finger instead of scrolling the page. */
  .line.moving {
    touch-action: none;
  }

  .content {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
  }

  .hit {
    pointer-events: stroke;
    cursor: pointer;
  }

  .line.moving .hit {
    cursor: move;
  }

  /* 44 px targets centred on the ends; the grip is drawn inside. */
  .handle {
    position: absolute;
    width: 44px;
    height: 44px;
    touch-action: none;
    pointer-events: auto;
    cursor: crosshair;
  }

  .handle::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    box-sizing: border-box;
    border-radius: 50%;
    background: var(--surface);
    border: 1.5px solid var(--accent);
  }
</style>
