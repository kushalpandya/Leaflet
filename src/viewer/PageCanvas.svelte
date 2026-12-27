<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { PageBox } from './layout';

  type Props = {
    box: PageBox;
    /** The page image to show, or null to show only the sized placeholder. Owned by the Viewer's cache. */
    bitmap: ImageBitmap | null;
    /** Drawn over the page (the objects added to it). */
    children?: Snippet;
  };

  let { box, bitmap, children }: Props = $props();

  let canvas = $state<HTMLCanvasElement | null>(null);
  let painted = $state(false);

  $effect(() => {
    const c = canvas;
    const b = bitmap;
    painted = false;
    if (!c || !b) return;
    // Size the backing store to the rendered pixels; CSS stretches it to the page box.
    c.width = b.width;
    c.height = b.height;
    try {
      c.getContext('2d')?.drawImage(b, 0, 0);
      painted = true;
    } catch {
      // The bitmap was closed by an eviction that hasn't reached this component yet.
    }
    return () => {
      // Release the pixels now rather than waiting for garbage collection (iOS caps total canvas memory).
      c.width = 0;
      c.height = 0;
    };
  });
</script>

<div
  class="page"
  data-page={box.index}
  data-rendered={painted ? 'true' : undefined}
  style:top="{box.top}px"
  style:left="{box.left}px"
  style:width="{box.width}px"
  style:height="{box.height}px"
>
  {#if bitmap}
    <canvas bind:this={canvas}></canvas>
  {/if}
  {@render children?.()}
</div>

<style>
  .page {
    position: absolute;
    background: #ffffff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
