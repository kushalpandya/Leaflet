<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { REDACT_MIN, dragBox } from '../engine/geometry';
  import type { RedactKind } from '../engine/types';
  import { redactLook } from './redactLook';

  type Props = {
    kind: RedactKind;
    /** The fill of a Redact (a Whiteout is white). */
    fill: string;
    /** Where the drag began and where the pointer is now, in the page's points. */
    from: { x: number; y: number };
    to: { x: number; y: number };
    pageWidth: number;
    pageHeight: number;
  };

  let { kind, fill, from, to, pageWidth, pageHeight }: Props = $props();

  /** The box `drawRedaction` would add as the drag stands (nothing while it is under the minimum). */
  const box = $derived(dragBox(from.x, from.y, to.x, to.y, false, { width: pageWidth, height: pageHeight }, REDACT_MIN));
  const look = $derived(redactLook(kind, fill));
</script>

{#if box}
  <!-- Percentages of the page, so the preview follows the zoom; the borders stay the same width on screen, as the box's do. -->
  <div
    class="preview"
    aria-hidden="true"
    style:left="{(box.x / pageWidth) * 100}%"
    style:top="{(box.y / pageHeight) * 100}%"
    style:width="{(box.width / pageWidth) * 100}%"
    style:height="{(box.height / pageHeight) * 100}%"
    style:background={look.background}
    style:border={look.border}
    style:box-shadow={look['box-shadow']}
  ></div>
{/if}

<style>
  .preview {
    position: absolute;
    box-sizing: border-box;
    pointer-events: none;
  }
</style>
