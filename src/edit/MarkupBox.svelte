<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { outlinePath } from '../engine/ink';
  import { markupPolygons } from '../engine/markup';
  import type { MarkupObject } from '../engine/types';
  import { select } from './actions';
  import { editor } from './editor.svelte';
  import { focusOnRemoval } from './removal';

  type Props = {
    /** A text mark: one quad per marked line, in view space. It never moves, resizes or rotates. */
    obj: MarkupObject;
    /** CSS pixels per point. */
    scale: number;
    /** The mark's element, for the format bar that floats beside it. */
    box?: HTMLDivElement | null;
  };

  let { obj, scale, box = $bindable() }: Props = $props();

  const selected = $derived(editor.selected === obj.id);
  /** A tool is armed: presses go to the page, so the quads take none. */
  const armed = $derived(editor.tool !== 'select');
  const label = $derived(obj.kind === 'highlight' ? copy.markupHighlight : obj.kind === 'underline' ? copy.markupUnderline : copy.markupStrikeout);

  /** The bounds of the quads, in points: the element's box and the SVG's view box. */
  const bounds = $derived.by(() => {
    const xs = obj.quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
    const ys = obj.quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    // At least a point each way, so the element is never flat.
    return { x, y, width: Math.max(1, Math.max(...xs) - x), height: Math.max(1, Math.max(...ys) - y) };
  });
  /** What the mark fills: the same polygons the PDF is drawn from. */
  const fill = $derived(outlinePath(markupPolygons(obj)));
  /** Its quads whole, which take the presses (an underline's band alone is too thin to hit). */
  const hit = $derived(outlinePath(markupPolygons({ kind: 'highlight', quads: obj.quads })));

  // A newly selected mark stays in view (on phones the format bar takes room from the pages).
  $effect(() => {
    if (!selected || !box) return;
    const el = box;
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  });

  function onpointerdown(e: PointerEvent) {
    // With a tool armed a press goes to the page under the mark; a touch on a mark may be a scroll: its click selects.
    if (e.button !== 0 || editor.tool !== 'select' || e.pointerType !== 'mouse') return;
    // The page under the mark mustn't deselect, and no text selection starts.
    e.stopPropagation();
    e.preventDefault();
    select(obj.id);
    box?.focus({ preventScroll: true });
  }

  function onclick(e: MouseEvent) {
    if (editor.tool !== 'select') return;
    e.stopPropagation();
    select(obj.id);
  }

  // Enter or Space on the focused mark selects it (focusing already did): nothing more happens, and
  // Space doesn't scroll the page. Arrow keys and R do nothing to a mark.
  function onkeydown(e: KeyboardEvent) {
    if (e.target === box && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      select(obj.id);
    }
  }

  // When the mark goes away with focus on it (Delete), focus goes to the viewer, never to another object.
  const { onfocusin, onfocusout, watchRemoval } = focusOnRemoval(() => box);
</script>

<!-- A button (pressed when selected): Tab reaches it, Delete removes it. Its element takes no presses, its quads do. -->
<div
  class={['mark', { selected }]}
  data-object-id={obj.id}
  data-item-type="markup"
  role="button"
  aria-pressed={selected}
  aria-label={label}
  tabindex="0"
  style:left="{bounds.x * scale}px"
  style:top="{bounds.y * scale}px"
  style:width="{bounds.width * scale}px"
  style:height="{bounds.height * scale}px"
  bind:this={box}
  {@attach watchRemoval}
  {onpointerdown}
  {onclick}
  {onkeydown}
  {onfocusin}
  {onfocusout}
  onfocus={(e) => e.target === box && !selected && !armed && select(obj.id)}
>
  <!-- Drawn in points, so it scales with the zoom. A highlight blends with the page like the PDF's Multiply: the svg
       is the blended element (the box has no isolating style, so nothing sits between it and the page's canvas). -->
  <svg
    class={{ blend: obj.kind === 'highlight' }}
    viewBox="{bounds.x} {bounds.y} {bounds.width} {bounds.height}"
    preserveAspectRatio="none"
    aria-hidden="true"
    focusable="false"
  >
    <path d={fill} fill={obj.color} fill-rule="nonzero" />
    <path class="hit" d={hit} fill="transparent" fill-rule="nonzero" style:pointer-events={armed ? 'none' : undefined} />
  </svg>
</div>

<style>
  .mark {
    position: absolute;
    box-sizing: border-box;
    pointer-events: none;
    -webkit-tap-highlight-color: transparent;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }

  .mark:focus {
    outline: none;
  }

  /* Selected: a dashed outline of its bounds, outside the quads. */
  .mark.selected {
    outline: 1.5px dashed var(--accent);
    outline-offset: 3px;
  }

  .mark.selected:focus-visible {
    outline-width: 2.5px;
  }

  svg {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
    -webkit-user-drag: none;
  }

  svg.blend {
    mix-blend-mode: multiply;
  }

  .hit {
    pointer-events: fill;
  }
</style>
