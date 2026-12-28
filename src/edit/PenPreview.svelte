<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { outlinePath, penOutlines } from '../engine/ink';
  import { penGeometry, thinStroke, type ViewStroke } from '../engine/pen';
  import type { PenStyle } from './editor.svelte';

  type Props = {
    /** The stroke being drawn so far, in the page's points. */
    points: ViewStroke;
    highlighter: boolean;
    style: PenStyle;
    pageWidth: number;
    pageHeight: number;
  };

  let { points, highlighter, style, pageWidth, pageHeight }: Props = $props();

  /** The stroke as it will be drawn: the outline of the geometry `addStroke` would make from it. */
  const outline = $derived.by(() => {
    if (points.length === 0) return null;
    const kind = { thickness: style.thickness, highlighter };
    const geometry = penGeometry([thinStroke(points)], kind);
    return { x: geometry.x, y: geometry.y, d: outlinePath(penOutlines({ ...geometry, ...kind })) };
  });
</script>

{#if outline}
  <!-- Drawn in points over the whole page, like the object it becomes; a highlighter blends with the page as it will. -->
  <svg
    class={['preview', { highlighter }]}
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 {pageWidth} {pageHeight}"
    preserveAspectRatio="none"
  >
    <path transform="translate({outline.x} {outline.y})" d={outline.d} fill={style.color} />
  </svg>
{/if}

<style>
  .preview {
    position: absolute;
    left: 0;
    top: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
  }

  .preview.highlighter {
    mix-blend-mode: multiply;
  }
</style>
