<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { outlinePath } from '../engine/ink';
  import { markupPolygons } from '../engine/markup';
  import type { MarkupKind, Quad } from '../engine/types';

  type Props = {
    /** What a drag would mark so far (`selectQuads`), in the page's points. */
    quads: Quad[];
    kind: MarkupKind;
    color: string;
    pageWidth: number;
    pageHeight: number;
  };

  let { quads, kind, color, pageWidth, pageHeight }: Props = $props();

  /** The polygons the mark will be drawn from. */
  const path = $derived(outlinePath(markupPolygons({ kind, quads })));
</script>

{#if quads.length > 0}
  <!-- Drawn in points over the whole page, like the object it becomes; a highlight blends with the page as it will. -->
  <svg
    class={['preview', { highlight: kind === 'highlight' }]}
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 {pageWidth} {pageHeight}"
    preserveAspectRatio="none"
  >
    <path d={path} fill={color} />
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

  .preview.highlight {
    mix-blend-mode: multiply;
  }
</style>
