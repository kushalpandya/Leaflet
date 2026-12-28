<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import type { TextSource } from '../engine/types';

  type Props = {
    /** What the edited line replaces: its box and the paper colour under it. */
    source: TextSource;
    /** CSS pixels per point. */
    scale: number;
  };

  let { source, scale }: Props = $props();

  /** Past the original glyphs' box on every side, in points, so antialiased edges don't show. */
  const PAD = 0.75;
</script>

<!-- Hides the page's own text an edited line replaces. It stays where the original was, however the line moves or what it says. -->
<div
  class="mask"
  aria-hidden="true"
  data-edit-mask
  style:left="{(source.box[0] - PAD) * scale}px"
  style:top="{(source.box[1] - PAD) * scale}px"
  style:width="{(source.box[2] - source.box[0] + 2 * PAD) * scale}px"
  style:height="{(source.box[3] - source.box[1] + 2 * PAD) * scale}px"
  style:background={source.mask}
></div>

<style>
  .mask {
    position: absolute;
    pointer-events: none;
  }
</style>
