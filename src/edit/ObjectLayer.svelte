<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { flushSync } from 'svelte';
  import { session } from '../app/session.svelte';
  import { isItem, type PageSize } from '../engine/types';
  import { deselect, placeText } from './actions';
  import { editor } from './editor.svelte';
  import FormatBar from './FormatBar.svelte';
  import ItemBox from './ItemBox.svelte';
  import TextBox from './TextBox.svelte';

  type Props = {
    /** The page, 0-based. */
    index: number;
    page: PageSize;
    /** CSS pixels per point. */
    scale: number;
  };

  let { index, page, scale }: Props = $props();

  const objects = $derived(session.edits.objects.filter((o) => o.page === index));
  /** Each box's element: the format bar is placed from its selected box's. */
  const elements = $state<Record<string, HTMLDivElement | null>>({});

  // A click (or tap) on the page itself: with the Text tool, a new box there; otherwise it clears
  // the selection. A click, not a press, so a touch that scrolls places nothing.
  function onclick(e: MouseEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (editor.tool !== 'text') {
      deselect();
      return;
    }
    const x = (e.clientX - rect.left) / scale;
    const y = (e.clientY - rect.top) / scale;
    const id = placeText(index, x, y);
    // Focus within the click itself: iOS opens the keyboard only then.
    flushSync();
    document.querySelector<HTMLElement>(`[data-object-id="${id}"] [data-text-editor]`)?.focus({ preventScroll: true });
  }
</script>

<!-- Pointer only: keyboard users place nothing here, they select boxes with Tab. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<!-- Inert while another tab edits the document: the boxes show, but can't be selected or changed. -->
<div class={['layer', { placing: editor.tool === 'text' }]} data-scale={scale} inert={session.readOnly} {onclick}>
  {#each objects as obj (obj.id)}
    {#if obj.type === 'text'}
      <TextBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
      <!-- Right after its box, so Tab goes from the box to its bar. It floats (fixed), so the layer never clips it. -->
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {:else if isItem(obj)}
      <ItemBox {obj} {scale} pageWidth={page.width} pageHeight={page.height} bind:box={elements[obj.id]} />
      {#if editor.selected === obj.id && !session.readOnly}
        <FormatBar {obj} {scale} anchor={elements[obj.id] ?? null} />
      {/if}
    {/if}
  {/each}
</div>

<style>
  .layer {
    position: absolute;
    inset: 0;
  }

  .placing {
    cursor: text;
  }
</style>
