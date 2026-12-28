<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { dragBox, dragLine } from '../engine/geometry';
  import { arrowHeadSegments, lineSegments, MITER_LIMIT, segmentsToSvg, shapeSegments } from '../engine/shapes';
  import type { LineObject } from '../engine/types';
  import type { ShapeStyle, ShapeTool } from './editor.svelte';

  type Props = {
    kind: ShapeTool;
    /** Where the drag began and where the pointer is now, in the page's points. */
    from: { x: number; y: number };
    to: { x: number; y: number };
    /** Shift is held: a square (or circle), or a line snapped to 45 degrees. */
    shift: boolean;
    style: ShapeStyle;
    pageWidth: number;
    pageHeight: number;
  };

  let { kind, from, to, shift, style, pageWidth, pageHeight }: Props = $props();

  const page = $derived({ width: pageWidth, height: pageHeight });
  /** The shape the drag draws as it stands: the one `drawShape` would add (nothing while it is under the minimum). */
  const preview = $derived.by(() => {
    if (kind === 'line' || kind === 'arrow') {
      const ends = dragLine(from.x, from.y, to.x, to.y, shift, page);
      if (!ends) return null;
      const line: LineObject = { type: 'line', id: '', page: 0, arrow: kind === 'arrow', ...ends, stroke: style.stroke, thickness: style.thickness };
      return {
        shaft: segmentsToSvg(lineSegments(line)),
        head: kind === 'arrow' ? segmentsToSvg(arrowHeadSegments(line)) : '',
        outline: '',
        box: null,
      };
    }
    const box = dragBox(from.x, from.y, to.x, to.y, shift, page);
    if (!box) return null;
    return { shaft: '', head: '', outline: segmentsToSvg(shapeSegments({ kind, ...box })), box };
  });
</script>

{#if preview}
  <!-- Drawn in points, like the shape it becomes, over the whole page so a line needs no box of its own. -->
  <svg class="preview" aria-hidden="true" focusable="false" viewBox="0 0 {pageWidth} {pageHeight}" preserveAspectRatio="none">
    {#if preview.box}
      <path
        transform="translate({preview.box.x} {preview.box.y})"
        d={preview.outline}
        fill={style.fill ?? 'none'}
        stroke={style.stroke}
        stroke-width={style.thickness}
        stroke-linejoin="miter"
        stroke-miterlimit={String(MITER_LIMIT)}
      />
    {:else}
      <path d={preview.shaft} fill="none" stroke={style.stroke} stroke-width={style.thickness} stroke-linecap="butt" />
      {#if preview.head}
        <path d={preview.head} fill={style.stroke} stroke="none" />
      {/if}
    {/if}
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
</style>
