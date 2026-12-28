<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts" module>
  /** Gesture serials, unique for the tab: drag merge keys (and the resize start cache kept under them) must never repeat across mounts. */
  let serial = 0;
</script>

<script lang="ts">
  import copy from '../app/copy';
  import type { Corner } from '../engine/geometry';
  import type { RedactObject } from '../engine/types';
  import { endGesture, moveTo, resizeRedaction, select } from './actions';
  import { editor } from './editor.svelte';
  import { CORNERS, DRAG_SLOP, activateKey, handleSpread } from './gesture';
  import { redactBorder, redactLook } from './redactLook';
  import { focusOnRemoval } from './removal';

  type Props = {
    /** A redaction or whiteout: an outline over the page until it is saved, never removing anything on screen. */
    obj: RedactObject;
    /** CSS pixels per point. */
    scale: number;
    /** The box's element, for the format bar that floats beside it. */
    box?: HTMLDivElement | null;
  };

  let { obj, scale, box = $bindable() }: Props = $props();

  const selected = $derived(editor.selected === obj.id);
  /** A tool is armed: presses go to the page (a Whiteout can be typed over), so the handles take none. */
  const armed = $derived(editor.tool !== 'select');
  const label = $derived(obj.kind === 'whiteout' ? copy.itemLabelWhiteout : copy.itemLabelRedact);
  const look = $derived(redactLook(obj.kind, obj.fill));
  /** The corner targets sit on the box's outer corners, outside its border; on a box under two targets across they move out so they never overlap. */
  const spreadX = $derived(handleSpread(obj.width * scale));
  const spreadY = $derived(handleSpread(obj.height * scale));

  // A newly selected box stays in view (on phones the format bar takes room from the pages).
  $effect(() => {
    if (!selected || !box) return;
    const el = box;
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  });

  // Selecting, dragging and resizing: one gesture, one merge key, one step to undo.
  type Drag = { pointer: number; startX: number; startY: number; moved: boolean; key: string; mode: 'move' | Corner; x: number; y: number };
  let drag: Drag | null = null;
  /** A drag just ended on this box: the click that follows isn't a tap. */
  let dragged = false;

  function begin(e: PointerEvent, mode: Drag['mode']) {
    drag = {
      pointer: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      key: `${mode === 'move' ? 'move' : 'corner'}:${obj.id}:${++serial}`,
      mode,
      x: obj.x,
      y: obj.y,
    };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  }

  function onpointerdown(e: PointerEvent) {
    dragged = false;
    // With a tool armed a press on a box goes to the page under it.
    if (e.button !== 0 || editor.tool !== 'select') return;
    // The page under the box mustn't deselect.
    e.stopPropagation();
    if (e.pointerType === 'mouse') {
      // Select now, so one press selects and drags; no focus change from the press itself.
      e.preventDefault();
      select(obj.id);
      box?.focus({ preventScroll: true });
    } else if (!selected) {
      // A touch on a box that isn't selected may be the start of a scroll: a tap selects it.
      return;
    }
    begin(e, 'move');
  }

  // Moves, releases and cancels of a handle's gesture bubble up to the box's own handlers (the handle is
  // captured, so they still arrive at it); only the press is handled here, to start the right one.
  function onhandledown(e: PointerEvent, corner: Corner) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    begin(e, corner);
  }

  function onpointermove(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const dxPx = e.clientX - d.startX;
    const dyPx = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxPx, dyPx) < DRAG_SLOP) return;
    d.moved = true;
    editor.dragging = true;
    if (d.mode === 'move') moveTo(obj.id, d.x + dxPx / scale, d.y + dyPx / scale, d.key);
    else resizeRedaction(obj.id, d.mode, dxPx / scale, dyPx / scale, d.key);
  }

  // A box that goes away mid-drag (undo) must not leave the format bar hidden.
  $effect(() => () => {
    if (drag) editor.dragging = false;
  });

  function onpointerup(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    drag = null;
    endGesture();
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

  // Enter or Space on the focused box selects it (focusing already did): nothing more happens, and Space doesn't scroll the page.
  function onkeydown(e: KeyboardEvent) {
    activateKey(e, box, () => select(obj.id));
  }

  // When the box goes away with focus on it (Delete), focus goes to the viewer, never to another object.
  const { onfocusin, onfocusout, watchRemoval } = focusOnRemoval(() => box);
</script>

<!-- A button (pressed when selected): Tab reaches it, arrow keys move it, Delete removes it. -->
<div
  class={['redact', { selected }]}
  data-object-id={obj.id}
  data-item-type="redact"
  data-kind={obj.kind}
  role="button"
  aria-pressed={selected}
  aria-label={label}
  tabindex="0"
  style:left="{obj.x * scale}px"
  style:top="{obj.y * scale}px"
  style:width="{obj.width * scale}px"
  style:height="{obj.height * scale}px"
  style:background={look.background}
  style:border={look.border}
  style:box-shadow={look['box-shadow']}
  style:--border={`${redactBorder(obj.kind)}px`}
  style:--spread-x="{spreadX}px"
  style:--spread-y="{spreadY}px"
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
  onfocus={(e) => e.target === box && !selected && !armed && select(obj.id)}
>
  {#if selected}
    {#each CORNERS as corner (corner)}
      <div
        class={['handle', corner]}
        data-handle={corner}
        style:pointer-events={armed ? 'none' : undefined}
        aria-hidden="true"
        title={copy.resizeHandle(copy.cornerNames[corner])}
        onpointerdown={(e) => onhandledown(e, corner)}
      ></div>
    {/each}
  {/if}
</div>

<style>
  .redact {
    position: absolute;
    box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }

  .redact:focus {
    outline: none;
  }

  .redact.selected {
    outline: 1.5px solid var(--accent);
    outline-offset: 3px;
    /* A selected box drags under a finger instead of scrolling the page. */
    cursor: move;
    touch-action: none;
  }

  .redact.selected:focus-visible {
    outline-width: 2.5px;
  }

  /* 44 px targets centred on the outer corners (the offsets are from the padding box, so the border is added); the grip is drawn inside. */
  .handle {
    position: absolute;
    width: 44px;
    height: 44px;
    touch-action: none;
    pointer-events: auto;
  }

  .handle::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    box-sizing: border-box;
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    border-radius: 3px;
    background: var(--surface);
    border: 1.5px solid var(--accent);
  }

  .handle.nw {
    left: calc(-22px - var(--border) - var(--spread-x));
    top: calc(-22px - var(--border) - var(--spread-y));
    cursor: nwse-resize;
  }

  .handle.se {
    right: calc(-22px - var(--border) - var(--spread-x));
    bottom: calc(-22px - var(--border) - var(--spread-y));
    cursor: nwse-resize;
  }

  .handle.ne {
    right: calc(-22px - var(--border) - var(--spread-x));
    top: calc(-22px - var(--border) - var(--spread-y));
    cursor: nesw-resize;
  }

  .handle.sw {
    left: calc(-22px - var(--border) - var(--spread-x));
    bottom: calc(-22px - var(--border) - var(--spread-y));
    cursor: nesw-resize;
  }
</style>
