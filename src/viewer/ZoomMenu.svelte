<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import copy from '../app/copy';
  import { anchorPopup, menuNavigate, toBody } from '../edit/typing';
  import { ZOOM_MAX, ZOOM_MIN, ZOOM_PRESETS, zoomInStep, zoomOutStep } from './layout';

  type Props = {
    zoom: number;
    /** Fit width was picked. */
    onfit: () => void;
  };

  let { zoom = $bindable(1), onfit }: Props = $props();

  let button = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLDivElement | null>(null);
  let open = $state(false);
  /** Where the button was when the menu was placed: a scroll that leaves it there (the tool row scrolling it into view) keeps the menu open. */
  let anchoredAt: { left: number; top: number } | null = null;

  // Gestures can leave the zoom between steps, so round for display.
  const percent = $derived(Math.round(zoom * 100));
  // aria-disabled rather than disabled, so an item reaching its limit keeps keyboard focus.
  const atMin = $derived(zoom <= ZOOM_MIN + 1e-6);
  const atMax = $derived(zoom >= ZOOM_MAX - 1e-6);

  /** The preset the zoom is at (to within rounding). */
  const isCurrent = (preset: number) => Math.abs(zoom - preset) < 1e-6;

  const menuItems = (): HTMLElement[] =>
    menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')] : [];

  /** Places the menu under (or over) the button and remembers where the button was. */
  function place() {
    if (!menu || !button) return;
    anchorPopup(menu, button);
    const { left, top } = button.getBoundingClientRect();
    anchoredAt = { left, top };
  }

  async function show(focusFirst: boolean) {
    open = true;
    await tick();
    place();
    if (focusFirst) menuItems()[0]?.focus({ preventScroll: true });
  }

  /** Closes the menu; `refocus` hands focus back to the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    if (refocus) button?.focus({ preventScroll: true });
  }

  function buttonClick(e: MouseEvent) {
    if (open) hide(false);
    // From the keyboard (detail 0) the menu takes focus for the arrow keys.
    else void show(e.detail === 0);
  }

  function buttonKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    void show(true);
  }

  function menuKey(e: KeyboardEvent) {
    // Nothing typed in the menu reaches the shortcuts (Delete, R, T and the rest act on the page).
    e.stopPropagation();
    // Some browsers take Backspace on a button for Back, which would leave the document.
    if (e.key === 'Backspace') e.preventDefault();
    const items = menuItems();
    if (!menuNavigate(e, items, items.indexOf(document.activeElement as HTMLElement)) && e.key === 'Tab') hide(false);
  }

  // The button's width follows the percentage (a step, a pinch or a trackpad zoom while the menu is open), so
  // the open menu is placed again each time it changes. Effects run after the DOM is updated.
  $effect(() => {
    void percent;
    untrack(() => {
      if (open) place();
    });
  });

  /** A step keeps the menu open, so it can be pressed again. */
  function zoomIn() {
    if (!atMax) zoom = zoomInStep(zoom);
  }

  function zoomOut() {
    if (!atMin) zoom = zoomOutStep(zoom);
  }

  function fit() {
    hide(true);
    onfit();
  }

  function preset(value: number) {
    hide(true);
    zoom = value;
  }

  // While open: Escape closes (wherever focus is), and so does a press outside, scrolling or resizing.
  $effect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      hide(true);
    };
    const press = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu?.contains(t) && !button?.contains(t)) hide(false);
    };
    const scroll = (e: Event) => {
      if (!(e.target instanceof Node) || !e.target.contains(button) || menu?.contains(e.target)) return;
      const now = button?.getBoundingClientRect();
      if (anchoredAt && now && now.left === anchoredAt.left && now.top === anchoredAt.top) return;
      hide(false);
    };
    const resize = () => hide(false);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  });
</script>

<button
  bind:this={button}
  type="button"
  class="zoom"
  aria-haspopup="menu"
  aria-expanded={open}
  aria-label={copy.zoomMenu(percent)}
  title={copy.zoomMenuLabel}
  onclick={buttonClick}
  onkeydown={buttonKey}
>
  <span class="percent" aria-hidden="true">{percent}%</span>
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="m6 9.5 6 6 6-6" /></svg>
</button>

<!-- The button's name is read once, as focus arrives: a change made while focus is in the menu (a step) or by a pinch is announced here. -->
<span class="visually-hidden zoom-status" role="status" aria-live="polite">{percent}%</span>

{#if open}
  <!-- Its own keys (arrows, Home, End); Enter and Space press the focused item; Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={menu} {@attach toBody} class="menu" role="menu" aria-label={copy.zoomMenuLabel} onkeydown={menuKey}>
    <button type="button" class="item" role="menuitem" tabindex="-1" aria-disabled={atMax} onclick={zoomIn}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 12h14M12 5v14" /></svg>
      {copy.zoomIn}
    </button>
    <button type="button" class="item" role="menuitem" tabindex="-1" aria-disabled={atMin} onclick={zoomOut}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 12h14" /></svg>
      {copy.zoomOut}
    </button>
    <button type="button" class="item" role="menuitem" tabindex="-1" onclick={fit}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path d="M3 12h18M3 12l4-4M3 12l4 4M21 12l-4-4M21 12l-4 4" />
      </svg>
      {copy.zoomFit}
    </button>
    <div class="separator" role="separator"></div>
    {#each ZOOM_PRESETS as value (value)}
      <button
        type="button"
        class="item"
        role="menuitemradio"
        tabindex="-1"
        aria-checked={isCurrent(value)}
        onclick={() => preset(value)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          {#if isCurrent(value)}<path d="m5 12.5 4.5 4.5L19 7.5" />{/if}
        </svg>
        {Math.round(value * 100)}%
      </button>
    {/each}
  </div>
{/if}

<style>
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  button[aria-disabled='true'] {
    cursor: not-allowed;
  }

  /* The bar's zoom button: the percentage and a chevron, shaped like the tools (44 px tall, 10 px corners). */
  .zoom {
    flex: none;
    box-sizing: border-box;
    min-width: 44px;
    height: 44px;
    padding: 0 0.5rem 0 0.75rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.125rem;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .percent {
    font-size: 0.875rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }

  .zoom svg {
    display: block;
    flex: none;
  }

  .zoom:hover,
  .zoom[aria-expanded='true'] {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .zoom:active {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  .zoom path,
  .item :global(path) {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* Wide screens: the zoom menu pushes itself and Save to the right of the row. */
  @media (min-width: 768px) {
    .zoom {
      margin-left: auto;
    }
  }

  .menu {
    position: fixed;
    z-index: 8;
    box-sizing: border-box;
    min-width: 12rem;
    max-height: min(26rem, 70dvh);
    overflow-y: auto;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 10px 28px rgb(var(--shadow) / 0.18);
    overscroll-behavior: contain;
  }

  .item {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0 0.75rem;
    border: none;
    border-radius: 8px;
    background: transparent;
    font-size: 1rem;
    line-height: 1.2;
    text-align: left;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  .item svg {
    flex: none;
  }

  .item[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  .item:hover:not([aria-disabled='true']),
  .item:focus {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    outline: none;
  }

  .item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .separator {
    height: 1px;
    margin: 0.25rem 0.5rem;
    background: var(--border);
  }
</style>
