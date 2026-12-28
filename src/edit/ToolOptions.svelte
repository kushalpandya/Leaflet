<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { HIGHLIGHTER_THICKNESSES, PEN_THICKNESSES } from '../engine/markup';
  import { markupColorOf, setToolStyle } from './actions';
  import ColourPicker, { HIGHLIGHT_SWATCHES, TEXT_SWATCHES } from './ColourPicker.svelte';
  import { editor } from './editor.svelte';
  import { rovingKeydown, useWide } from './roving.svelte';
  import ThicknessMenu from './ThicknessMenu.svelte';

  // The options bar of an armed drawing or markup tool: its colour (and, for the pens, weight) for the next
  // stroke or mark. Shown by App while the Pen, the Highlighter or the Markup tool is armed and the document
  // can be edited; arming ends typing and clears the selection, so this and a box's own bar never show together.

  /** Gap between the bar and the top of the viewer, in px. */
  const GAP = 8;

  const markup = $derived(editor.tool === 'markup');
  const highlighter = $derived(editor.tool === 'highlighter');
  /** Highlights and the highlighter share a palette; the pen, underlines and strike-outs the text swatches. */
  const light = $derived(highlighter || (markup && editor.markupKind === 'highlight'));
  const style = $derived(highlighter ? editor.lastHighlighterStyle : editor.lastPenStyle);
  const color = $derived(markup ? markupColorOf(editor.markupKind) : style.color);
  const label = $derived(markup ? copy.markupOptions : highlighter ? copy.highlighterOptions : copy.penOptions);

  let row = $state<HTMLDivElement | null>(null);
  /** The roving tab stop: the control last focused. */
  let stop = $state('');
  const first = 'colour';
  const tab = (key: string) => ((stop || first) === key ? 0 : -1);

  /** 768 px and wider: the bar floats at the top of the viewer; below, it is docked above the bottom tools. */
  const screen = useWide();
  const wide = $derived(screen.wide);

  /** Wide: fixed, centred on the viewer, 8 px below its top. Docked: CSS places it (as it does the format bar). */
  function place() {
    const el = row;
    if (!el) return;
    const view = document.querySelector<HTMLElement>('[data-doc-id]');
    if (!wide || !view) {
      el.style.left = '';
      el.style.top = '';
      el.style.visibility = '';
      return;
    }
    const area = view.getBoundingClientRect();
    el.style.left = `${area.left + (view.clientWidth - el.offsetWidth) / 2}px`;
    el.style.top = `${area.top + GAP}px`;
    el.style.visibility = 'visible';
  }

  // Follows the viewer's place and size (resizing the window, a notice appearing above it) and the bar's own width.
  $effect(() => {
    void wide;
    void highlighter;
    void markup;
    const el = row;
    const view = document.querySelector<HTMLElement>('[data-doc-id]');
    if (!el) return;
    place();
    const update = () => place();
    window.addEventListener('resize', update);
    const resizes = new ResizeObserver(update);
    resizes.observe(el);
    if (view) resizes.observe(view);
    return () => {
      window.removeEventListener('resize', update);
      resizes.disconnect();
    };
  });

  function focusin(e: FocusEvent) {
    const item = (e.target as Element).closest<HTMLElement>('[data-item]');
    if (item && row?.contains(item)) stop = item.dataset.item!;
  }

  function keydown(e: KeyboardEvent) {
    rovingKeydown(e, row!);
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  bind:this={row}
  class="tool-options"
  role="toolbar"
  aria-label={label}
  onfocusin={focusin}
  onkeydown={keydown}
>
  <div class="group">
    <ColourPicker
      {color}
      tabindex={tab('colour')}
      label={copy.colour}
      swatches={light ? HIGHLIGHT_SWATCHES : TEXT_SWATCHES}
      onpick={(picked) => picked && setToolStyle({ color: picked })}
    />
    {#if !markup}
      <ThicknessMenu
        value={style.thickness}
        tabindex={tab('thickness')}
        weights={highlighter ? HIGHLIGHTER_THICKNESSES : PEN_THICKNESSES}
        label={copy.thickness}
        valueLabel={copy.thicknessValue}
        onpick={(thickness) => setToolStyle({ thickness })}
      />
    {/if}
  </div>
</div>

<style>
  /*
   * The format bar's look and, on phones, its place: docked over the bottom tool bar (above any PWA
   * message), full width, 44 px controls, scrolling sideways. Wide screens: a card centred at the top
   * of the page view, placed by script (hidden until it is).
   */
  .tool-options {
    --control: 44px;
    position: fixed;
    z-index: 5;
    left: 0;
    right: 0;
    bottom: calc(var(--editor-bottom-bar) + var(--pwa-space, 0px) + env(safe-area-inset-bottom));
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem calc(0.5rem + env(safe-area-inset-right)) 0.25rem calc(0.5rem + env(safe-area-inset-left));
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    background: var(--surface);
    border-top: 1px solid var(--border);
    color: var(--text);
    font-size: 0.9375rem;
    cursor: default;
  }

  .tool-options::-webkit-scrollbar {
    display: none;
  }

  .group {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }

  @media (min-width: 768px) {
    .tool-options {
      --control: 36px;
      visibility: hidden;
      left: auto;
      right: auto;
      bottom: auto;
      width: max-content;
      max-width: calc(100vw - 1rem);
      gap: 0.625rem;
      padding: 0.375rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: 0 10px 28px rgb(var(--shadow) / 0.18);
    }
  }
</style>
