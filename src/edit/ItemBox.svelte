<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts" module>
  /** Gesture serials, unique for the tab: drag merge keys (and the resize start cache kept under them) must never repeat across mounts. */
  let serial = 0;
</script>

<script lang="ts">
  import copy from '../app/copy';
  import { snapRotation, type Corner } from '../engine/geometry';
  import { inkOutlines, outlinePath, penOutlines } from '../engine/ink';
  import { MITER_LIMIT, segmentsToSvg, shapeSegments } from '../engine/shapes';
  import type { ItemObject } from '../engine/types';
  import { images } from '../images/cache.svelte';
  import { endGesture, moveTo, resizeItem, rotateTo, select } from './actions';
  import { editor } from './editor.svelte';
  import { CORNERS, DRAG_SLOP, activateKey, handleSpread, rotateHandleBelow } from './gesture';
  import { focusOnRemoval } from './removal';

  type Props = {
    /** An image, a signature photo, drawn ink, a shape or a pen drawing: placed, moved, resized and rotated as a whole. */
    obj: ItemObject;
    /** CSS pixels per point. */
    scale: number;
    /** The page's shown size in points: nothing is drawn outside it. */
    pageWidth: number;
    pageHeight: number;
    /** CSS pixels of scroll content above the page (the first page's gap; Infinity for any other): a rotate handle that wouldn't fit goes below. */
    roomAbove?: number;
    /** The item's element, for the format bar that floats beside it. */
    box?: HTMLDivElement | null;
  };

  let { obj, scale, pageWidth, pageHeight, roomAbove = Infinity, box = $bindable() }: Props = $props();

  const selected = $derived(editor.selected === obj.id);
  /** A drawing, shape or text tool is armed: presses go to the page, so the handles take none. */
  const armed = $derived(editor.tool !== 'select');
  const signature = $derived(obj.type === 'ink' || (obj.type === 'image' && obj.signature));
  const label = $derived(
    obj.type === 'shape'
      ? copy.itemLabelShape
      : obj.type === 'pen'
        ? obj.highlighter
          ? copy.itemLabelHighlighter
          : copy.itemLabelPen
        : signature
          ? copy.itemLabelSignature
          : copy.itemLabelImage,
  );
  const url = $derived(obj.type === 'image' ? images.url(obj.image) : undefined);
  const missing = $derived(obj.type === 'image' && !url && images.missing(obj.image));
  // The ink's strokes as one path in the item's own points. The outline depends on the strokes and
  // the size only: a drag or a turn replaces the object but not these, so deriving through them
  // keeps it from being recomputed on every move.
  const strokes = $derived(obj.type === 'ink' ? obj.strokes : null);
  const inkWidth = $derived(obj.width);
  const inkHeight = $derived(obj.height);
  const path = $derived(strokes ? outlinePath(inkOutlines({ strokes, width: inkWidth, height: inkHeight })) : '');
  // A drawing's strokes as one path, derived the same way: from the strokes, the size and the weight only, so a drag
  // or a turn (which replace the object but not these) doesn't recompute it.
  const penStrokes = $derived(obj.type === 'pen' ? obj.strokes : null);
  const penThickness = $derived(obj.type === 'pen' ? obj.thickness : 0);
  const penHighlighter = $derived(obj.type === 'pen' && obj.highlighter);
  const penPath = $derived(
    penStrokes ? outlinePath(penOutlines({ strokes: penStrokes, width: inkWidth, height: inkHeight, thickness: penThickness, highlighter: penHighlighter })) : '',
  );
  // A shape's outline in its own points: the same segments the PDF is drawn from.
  const shapePath = $derived(obj.type === 'shape' ? segmentsToSvg(shapeSegments(obj)) : '');
  /** The outline takes presses over at least 12 CSS pixels, so a thin or unfilled shape stays easy to hit. */
  const hitWidth = $derived(obj.type === 'shape' ? Math.max(obj.thickness, 12 / scale) : 0);
  /** A drawing takes presses on its ink and within 12 CSS pixels of it, never on the empty space in its box. */
  const penHitWidth = $derived(12 / scale);

  /** On a box under two targets across, the targets of a side move out so they never overlap (see `handleSpread`). */
  const spreadX = $derived(handleSpread(obj.width * scale));
  const spreadY = $derived(handleSpread(obj.height * scale));
  /** The rotate handle goes below the item where it would be cut off above the first page; held while it is being dragged, so it never jumps from under the pointer. */
  let flipHeld = $state<boolean | null>(null);
  const flipped = $derived(flipHeld ?? rotateHandleBelow(obj, scale, roomAbove));

  /**
   * The page's corners in the item's own (unrotated) frame, as a clip: the PDF clips anything past the
   * page, so the screen does too. The item is kept on its page, so this only matters for one too big for it.
   */
  const pageClip = $derived.by(() => {
    const rad = (obj.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = obj.x + obj.width / 2;
    const cy = obj.y + obj.height / 2;
    const points = [
      [0, 0],
      [pageWidth, 0],
      [pageWidth, pageHeight],
      [0, pageHeight],
    ].map(([px, py]) => {
      const rx = px - cx;
      const ry = py - cy;
      const lx = rx * cos + ry * sin + obj.width / 2;
      const ly = -rx * sin + ry * cos + obj.height / 2;
      return `${lx * scale}px ${ly * scale}px`;
    });
    return `polygon(${points.join(', ')})`;
  });

  // A newly selected item stays in view (on phones the format bar takes room from the pages).
  $effect(() => {
    if (!selected || !box) return;
    const el = box;
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  });

  // Selecting, dragging, resizing and rotating: one gesture, one merge key, one step to undo.
  type Drag = {
    pointer: number;
    startX: number;
    startY: number;
    moved: boolean;
    key: string;
    mode: 'move' | Corner | 'rotate';
    /** Where the item was when a move began (points). */
    x: number;
    y: number;
    /** For a rotation: the item's centre on screen when the press began (the live one moves when the item is kept on its page). */
    centreX: number;
    centreY: number;
    /** For a rotation: the pointer's angle about that centre and the item's rotation when it began (degrees). */
    angle: number;
    rotation: number;
  };
  let drag: Drag | null = null;
  /** A drag just ended on this item: the click that follows isn't a tap. */
  let dragged = false;

  /** The pointer's angle about (`cx`, `cy`), in degrees. */
  function angleOf(e: PointerEvent, cx: number, cy: number): number {
    return (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
  }

  function begin(e: PointerEvent, mode: Drag['mode']) {
    // The centre of the item's bounding rectangle, taken once: a rotation near the page's edge shifts the
    // item back onto the page, and a centre that moved with it would make the angle drift.
    const r = box!.getBoundingClientRect();
    const centreX = r.left + r.width / 2;
    const centreY = r.top + r.height / 2;
    if (mode === 'rotate') flipHeld = flipped;
    drag = {
      pointer: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      key: `${mode === 'move' ? 'move' : mode === 'rotate' ? 'rotate' : 'corner'}:${obj.id}:${++serial}`,
      mode,
      x: obj.x,
      y: obj.y,
      centreX,
      centreY,
      angle: mode === 'rotate' ? angleOf(e, centreX, centreY) : 0,
      rotation: obj.rotation,
    };
    // The captured element is the one pressed: a shape's own box takes no presses, its outline does.
    (e.target as Element).setPointerCapture?.(e.pointerId);
  }

  function onpointerdown(e: PointerEvent) {
    dragged = false;
    // With the Text or a shape tool a click on an item places there: the page under it takes the press.
    if (e.button !== 0 || editor.tool !== 'select') return;
    // The page under the item mustn't deselect.
    e.stopPropagation();
    if (e.pointerType === 'mouse') {
      // Select now, so one press selects and drags; no focus change from the press itself.
      e.preventDefault();
      select(obj.id);
      box?.focus({ preventScroll: true });
    } else if (!selected) {
      // A touch on an item that isn't selected may be the start of a scroll: a tap selects it.
      return;
    }
    begin(e, 'move');
  }

  // Moves, releases and cancels of a handle's gesture bubble up to the item's own handlers (the handle
  // is captured, so they still arrive at it); only the press is handled here, to start the right one.
  function onhandledown(e: PointerEvent, mode: Corner | 'rotate') {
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
    if (d.mode === 'move') {
      moveTo(obj.id, d.x + dxPx / scale, d.y + dyPx / scale, d.key);
    } else if (d.mode === 'rotate') {
      const turned = d.rotation + angleOf(e, d.centreX, d.centreY) - d.angle;
      rotateTo(obj.id, e.shiftKey ? snapRotation(turned) : turned, d.key);
    } else {
      // A shape resizes freely, keeping its proportions while Shift is held; a picture always keeps them.
      resizeItem(obj.id, d.mode, dxPx / scale, dyPx / scale, d.key, obj.type === 'shape' ? e.shiftKey : true);
    }
  }

  // An item that goes away mid-drag (undo) must not leave the format bar hidden.
  $effect(() => () => {
    if (drag) editor.dragging = false;
  });

  function onpointerup(e: PointerEvent) {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    drag = null;
    flipHeld = null;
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

  // Enter or Space on the focused item selects it (focusing already did): nothing more happens, and
  // Space doesn't scroll the page.
  function onkeydown(e: KeyboardEvent) {
    activateKey(e, box, () => select(obj.id));
  }

  // When the item goes away with focus on it (Delete), focus goes to the viewer, never to another object.
  const { onfocusin, onfocusout, watchRemoval } = focusOnRemoval(() => box);
</script>

<!-- A button (pressed when selected): Tab reaches it, arrow keys move it, Delete removes it. -->
<div
  class={['item', { selected, moving: selected, shape: obj.type === 'shape' || obj.type === 'pen' }]}
  data-object-id={obj.id}
  data-item-type={obj.type}
  role="button"
  aria-pressed={selected}
  aria-label={label}
  tabindex="0"
  style:left="{obj.x * scale}px"
  style:top="{obj.y * scale}px"
  style:width="{obj.width * scale}px"
  style:height="{obj.height * scale}px"
  style:transform="rotate({obj.rotation}deg)"
  style:--spread-x="{spreadX}px"
  style:--spread-y="{spreadY}px"
  style:mix-blend-mode={penHighlighter ? 'multiply' : undefined}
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
  <div class="content" style:clip-path={pageClip}>
    {#if obj.type === 'shape'}
      <!-- Drawn in points (the viewBox), so the weight scales with the zoom as the box does. -->
      <svg
        class="shape"
        viewBox="0 0 {obj.width} {obj.height}"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d={shapePath}
          fill={obj.fill ?? 'none'}
          stroke={obj.stroke}
          stroke-width={obj.thickness}
          stroke-linejoin="miter"
          stroke-miterlimit={String(MITER_LIMIT)}
          style:pointer-events={obj.fill ? 'visiblePainted' : 'none'}
        />
        <path
          class="hit"
          d={shapePath}
          fill="none"
          stroke="transparent"
          stroke-width={hitWidth}
          stroke-linejoin="round"
        />
      </svg>
    {:else if obj.type === 'pen'}
      <!-- The ink, and a transparent copy of it stroked wider that takes the presses (the box itself takes none). -->
      <svg class="shape" viewBox="0 0 {obj.width} {obj.height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path d={penPath} fill={obj.color} style:pointer-events="visiblePainted" />
        <path class="hit" d={penPath} fill="none" stroke="transparent" stroke-width={penHitWidth} stroke-linejoin="round" />
      </svg>
    {:else if obj.type === 'ink'}
      <svg viewBox="0 0 {obj.width} {obj.height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path d={path} fill={obj.color} />
      </svg>
    {:else if url}
      <img src={url} alt="" draggable="false" />
    {:else if missing}
      <div class="missing">{copy.imageMissing}</div>
    {/if}
  </div>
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
    <span class={['stem', { below: flipped }]} aria-hidden="true"></span>
    <div
      class={['handle', 'rotate', { below: flipped }]}
      data-handle="rotate"
      style:pointer-events={armed ? 'none' : undefined}
      aria-hidden="true"
      title={copy.rotateHandle}
      onpointerdown={(e) => onhandledown(e, 'rotate')}
    ></div>
  {/if}
</div>

<style>
  .item {
    position: absolute;
    box-sizing: border-box;
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }

  .item:focus {
    outline: none;
  }

  .item.selected {
    outline: 1.5px solid var(--accent);
    outline-offset: 3px;
  }

  .item.selected:focus-visible {
    outline-width: 2.5px;
  }

  /* A selected item drags under a finger instead of scrolling the page. */
  .item.moving {
    cursor: move;
    touch-action: none;
  }

  .content {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /* A shape's (or a drawing's) box takes no presses (a click inside an unfilled one reaches what is under it): its outline
     does, through the paths below, and its handles. */
  .item.shape {
    pointer-events: none;
  }

  svg.shape {
    overflow: visible;
  }

  .hit {
    pointer-events: stroke;
  }

  img,
  svg {
    display: block;
    width: 100%;
    height: 100%;
    -webkit-user-drag: none;
  }

  /* The picture isn't on this device (storage was cleared): where it was, so it can still be moved or deleted. */
  .missing {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px;
    border: 1.5px dashed var(--on-page-muted);
    background: color-mix(in srgb, var(--on-page-muted) 8%, transparent);
    color: var(--on-page-muted);
    font-size: 0.75rem;
    line-height: 1.25;
    text-align: center;
    overflow: hidden;
  }

  /* 44 px targets centred on the corners (and the rotate handle's circle); the grip is drawn inside. The 22 px
     offsets are HANDLE_HALF in gesture.ts (change them together). */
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
    background: var(--surface);
    border: 1.5px solid var(--accent);
  }

  .handle.nw {
    left: calc(-22px - var(--spread-x));
    top: calc(-22px - var(--spread-y));
    cursor: nwse-resize;
  }

  .handle.se {
    right: calc(-22px - var(--spread-x));
    bottom: calc(-22px - var(--spread-y));
    cursor: nwse-resize;
  }

  .handle.ne {
    right: calc(-22px - var(--spread-x));
    top: calc(-22px - var(--spread-y));
    cursor: nesw-resize;
  }

  .handle.sw {
    left: calc(-22px - var(--spread-x));
    bottom: calc(-22px - var(--spread-y));
    cursor: nesw-resize;
  }

  .handle.nw::after,
  .handle.ne::after,
  .handle.sw::after,
  .handle.se::after {
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    border-radius: 3px;
  }

  /* A round grip 32 px above the top edge's centre (24 px of circle, 20 px of stem to the edge). The -54px is
     ROTATE_STEM + HANDLE_HALF from gesture.ts. */
  .handle.rotate {
    left: 50%;
    top: -54px;
    margin-left: -22px;
    cursor: grab;
  }

  /* Below the item instead, where the first page leaves no room above it (the item's own rotated frame). */
  .handle.rotate.below {
    top: auto;
    bottom: -54px;
  }

  .handle.rotate::after {
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    border-radius: 50%;
  }

  .stem {
    position: absolute;
    left: 50%;
    top: -20px;
    width: 1.5px;
    height: 20px;
    margin-left: -0.75px;
    background: var(--accent);
    pointer-events: none;
  }

  .stem.below {
    top: auto;
    bottom: -20px;
  }
</style>
