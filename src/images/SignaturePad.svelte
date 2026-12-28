<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { INK_COLOURS, inkOutlines, outlinePath } from '../engine/ink';
  import type { Stroke } from '../engine/types';
  import { normalizeStrokes } from './strokes';

  type Props = {
    /** Done with at least one stroke: the strokes in the item's unit square and the item's aspect. */
    ondone: (strokes: Stroke[], aspect: number) => void;
    oncancel: () => void;
  };

  let { ondone, oncancel }: Props = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);
  /** The strokes drawn so far, in the canvas's CSS pixels. */
  let strokes = $state.raw<Stroke[]>([]);
  /** The pointer drawing the current stroke. */
  let active: number | null = null;

  const inked = $derived(strokes.length > 0);

  $effect(() => {
    const d = dialog;
    if (!d) return;
    if (!d.open) d.showModal();
    return () => {
      if (d.open) d.close();
    };
  });

  /**
   * Paints the strokes exactly as they will be placed: cropped to the ink's padded bounds, in that
   * box's unit square, through the same outline function the page and the PDF use, so the pen is as
   * wide here as on the page (a fraction of the signature's own longer side, which grows with the ink).
   */
  function paint() {
    const c = canvas;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const rect = c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (c.width !== width || c.height !== height) {
      c.width = width;
      c.height = height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const fit = normalizeStrokes(strokes);
    if (!fit) return;
    const { box } = fit;
    ctx.setTransform(dpr, 0, 0, dpr, box.x * dpr, box.y * dpr);
    ctx.fillStyle = INK_COLOURS[0];
    ctx.fill(new Path2D(outlinePath(inkOutlines({ strokes: fit.strokes, width: box.width, height: box.height }))));
  }

  // Sized by CSS (a card, or the whole screen on phones): repaint whenever that changes.
  $effect(() => {
    const c = canvas;
    if (!c) return;
    const observer = new ResizeObserver(paint);
    observer.observe(c);
    return () => observer.disconnect();
  });

  // iPadOS Scribble takes Apple Pencil strokes for handwriting and cancels their pointer events after
  // a point or two; touch-action: none doesn't stop it, cancelling the touch events does. Svelte's
  // touch handlers are passive, so these are added by hand. Pointer events still arrive.
  $effect(() => {
    const c = canvas;
    if (!c) return;
    const stop = (e: Event) => {
      if (e.cancelable) e.preventDefault();
    };
    c.addEventListener('touchstart', stop, { passive: false });
    c.addEventListener('touchmove', stop, { passive: false });
    return () => {
      c.removeEventListener('touchstart', stop);
      c.removeEventListener('touchmove', stop);
    };
  });

  /** A point of the stroke: pad pixels and pressure, which only a pen reports (0.5 otherwise). */
  function point(e: PointerEvent, rect: DOMRect): [number, number, number] {
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return [e.clientX - rect.left, e.clientY - rect.top, pressure];
  }

  function down(e: PointerEvent) {
    if (active !== null || !canvas || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    active = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser doesn't know (synthesised events): the stroke still follows the canvas's own events.
    }
    strokes = [...strokes, { points: [point(e, canvas.getBoundingClientRect())] }];
    paint();
  }

  function move(e: PointerEvent) {
    if (e.pointerId !== active || !canvas) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    // A fast pen reports several points per event.
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    const added = (events.length > 0 ? events : [e]).map((ev) => point(ev, rect));
    const last = strokes[strokes.length - 1];
    strokes = [...strokes.slice(0, -1), { points: [...last.points, ...added] }];
    paint();
  }

  function up(e: PointerEvent) {
    if (e.pointerId !== active) return;
    active = null;
    if (canvas?.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  }

  /** The browser took the pointer back (a cancelled gesture, a vanished element): the stroke is over. */
  function lost(e: PointerEvent) {
    if (e.pointerId === active) active = null;
  }

  function clear() {
    strokes = [];
    active = null;
    paint();
  }

  function done() {
    if (!inked) return;
    const result = normalizeStrokes(strokes);
    if (result) ondone(result.strokes, result.aspect);
  }

  function cancel(event: Event) {
    // Escape: close through the owner, so focus goes back to the Image button.
    event.preventDefault();
    oncancel();
  }

  function keydown(event: KeyboardEvent) {
    // Nothing typed here reaches the page's shortcuts (Delete, R, T, undo).
    event.stopPropagation();
    if (event.key !== 'Tab' || !dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
</script>

<dialog bind:this={dialog} aria-labelledby="pad-title" aria-modal="true" oncancel={cancel} onkeydown={keydown}>
  <h2 id="pad-title">{copy.padTitle}</h2>
  <div class="surface">
    <canvas
      bind:this={canvas}
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
      onlostpointercapture={lost}
      oncontextmenu={(e) => e.preventDefault()}
    ></canvas>
    <div class="line" aria-hidden="true"></div>
    <p class="hint">{copy.padHint}</p>
  </div>
  <div class="buttons">
    <button type="button" onclick={clear}>{copy.padClear}</button>
    <span class="spacer"></span>
    <button type="button" onclick={() => oncancel()}>{copy.padCancel}</button>
    <button type="button" class="primary" aria-disabled={!inked} onclick={done}>{copy.padDone}</button>
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    /* Nothing behind the pad scrolls or pinches (iOS) while it is open; buttons still tap. */
    overscroll-behavior: contain;
    touch-action: none;
  }

  dialog[open] {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.4);
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
  }

  .surface {
    position: relative;
    flex: 1;
    min-height: 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--page);
    overflow: hidden;
  }

  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: crosshair;
  }

  /* The signing line, two thirds down. */
  .line {
    position: absolute;
    left: 1rem;
    right: 1rem;
    top: 66.667%;
    border-top: 1px solid var(--on-page-muted);
    opacity: 0.45;
    pointer-events: none;
  }

  .hint {
    position: absolute;
    left: 1rem;
    top: calc(66.667% + 0.25rem);
    margin: 0;
    font-size: 0.8125rem;
    color: var(--on-page-muted);
    pointer-events: none;
    user-select: none;
  }

  .buttons {
    display: flex;
    gap: 0.5rem;
  }

  .spacer {
    flex: 1;
  }

  button {
    min-width: 44px;
    min-height: 44px;
    padding: 0 1rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  button[aria-disabled='true'] {
    opacity: 0.5;
    cursor: not-allowed;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* A phone, in either orientation (a landscape phone is wide but short): the whole screen. */
  @media (max-width: 767.98px), (max-height: 500px) {
    dialog {
      width: 100vw;
      max-width: none;
      height: 100vh;
      height: 100dvh;
      max-height: none;
      margin: 0;
      border: none;
      border-radius: 0;
      padding: max(1rem, env(safe-area-inset-top)) max(1rem, env(safe-area-inset-right)) max(1rem, env(safe-area-inset-bottom))
        max(1rem, env(safe-area-inset-left));
    }

    .surface {
      height: auto;
    }
  }

  /* A card around a 560 by 240 pad. */
  @media (min-width: 768px) and (min-height: 501px) {
    .surface {
      flex: none;
      width: 560px;
      height: 240px;
    }
  }
</style>
