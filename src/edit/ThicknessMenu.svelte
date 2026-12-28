<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick } from 'svelte';
  import copy from '../app/copy';
  import { THICKNESSES } from '../engine/shapes';
  import { anchorPopup, backToTyping, keepTyping, popupToBody } from './typing';

  type Props = {
    /** The current weight in points (any value a file may carry, not only a preset). */
    value: number;
    /** The format row's roving tab stop. */
    tabindex: number;
    onpick: (thickness: number) => void;
    /** The weights offered, in points, ascending (the shapes' by default). */
    weights?: readonly number[];
    /** What the button's pop-up is called, and how the button names the current weight (the shapes' by default). */
    label?: string;
    valueLabel?: (pt: number) => string;
  };

  let { value, tabindex, onpick, weights = THICKNESSES, label = copy.lineThickness, valueLabel = copy.lineThicknessValue }: Props = $props();

  let open = $state(false);
  let active = $state(0);
  let button = $state<HTMLButtonElement | null>(null);
  let list = $state<HTMLDivElement | null>(null);
  const options: HTMLElement[] = [];

  async function show(focusList: boolean) {
    // The chosen weight, else the closest preset.
    active = weights.reduce((best, t, i) => (Math.abs(t - value) < Math.abs(weights[best] - value) ? i : best), 0);
    open = true;
    await tick();
    if (!list || !button) return;
    anchorPopup(list, button);
    options[active]?.scrollIntoView({ block: 'nearest' });
    if (focusList) options[active]?.focus({ preventScroll: true });
  }

  /** Closes the list. `refocus` hands focus back: to the box being typed in, else the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    if (refocus && !backToTyping()) button?.focus();
  }

  function pick(thickness: number) {
    onpick(thickness);
    hide(true);
  }

  function move(to: number) {
    active = (to + weights.length) % weights.length;
    options[active]?.focus();
  }

  function buttonClick(e: MouseEvent) {
    if (open) hide(false);
    else void show(e.detail === 0 || !backToTyping());
  }

  function buttonKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    void show(true);
  }

  function listKey(e: KeyboardEvent) {
    // Nothing typed in the list reaches the shortcuts (Delete, R, T and the rest act on the page), except Tab.
    if (e.key !== 'Tab') e.stopPropagation();
    // Some browsers take Backspace on a button for Back, which would leave the document.
    if (e.key === 'Backspace') e.preventDefault();
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(active + 1),
      ArrowUp: () => move(active - 1),
      Home: () => move(0),
      End: () => move(weights.length - 1),
      Enter: () => pick(weights[active]),
      ' ': () => pick(weights[active]),
    };
    const run = keys[e.key];
    if (run) {
      e.preventDefault();
      run();
    } else if (e.key === 'Tab') {
      hide(false);
    }
  }

  // While open: Escape closes (wherever focus is), and so does a press outside, scrolling the row, or resizing.
  $effect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      hide(list?.contains(document.activeElement) ?? false);
    };
    const press = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!list?.contains(t) && !button?.contains(t)) hide(false);
    };
    const scroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(button) && !list?.contains(e.target)) hide(false);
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
  class="thickness"
  data-item="thickness"
  {tabindex}
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-label={valueLabel(value)}
  title={label}
  onpointerdown={keepTyping}
  onclick={buttonClick}
  onkeydown={buttonKey}
>
  <svg class="sample" viewBox="0 0 32 12" width="32" height="12" aria-hidden="true" focusable="false">
    <line x1="1" y1="6" x2="31" y2="6" stroke-width={Math.min(value, 10)} />
  </svg>
  <span class="value" aria-hidden="true">{copy.thicknessOption(value)}</span>
  <svg class="caret" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" /></svg>
</button>

{#if open}
  <!-- Its own keys (arrows, Home, End, Enter); Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={list} {@attach popupToBody(() => button)} class="list" role="listbox" aria-label={label} onkeydown={listKey}>
    {#each weights as thickness, i (thickness)}
      <div
        bind:this={options[i]}
        class="option"
        role="option"
        tabindex="-1"
        aria-selected={thickness === value}
        onpointerdown={keepTyping}
        onpointermove={() => (active = i)}
        onclick={() => pick(thickness)}
        onkeydown={() => {}}
      >
        <svg class="sample" viewBox="0 0 32 12" width="32" height="12" aria-hidden="true" focusable="false">
          <line x1="1" y1="6" x2="31" y2="6" stroke-width={thickness} />
        </svg>
        <span>{copy.thicknessOption(thickness)}</span>
        {#if thickness === value}
          <svg class="tick" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7" /></svg>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .thickness {
    flex: none;
    box-sizing: border-box;
    height: var(--control);
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0.5rem 0 0.75rem;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .thickness:hover {
    border-color: color-mix(in srgb, var(--text) 30%, var(--border));
  }

  .thickness:active,
  .thickness[aria-expanded='true'] {
    background: color-mix(in srgb, var(--text) 6%, var(--bg));
  }

  .thickness:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .value {
    min-width: 2.75rem;
    text-align: left;
    font-variant-numeric: tabular-nums;
  }

  .sample {
    flex: none;
    display: block;
  }

  .sample line {
    stroke: currentColor;
    stroke-linecap: butt;
  }

  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .caret {
    flex: none;
    color: var(--muted);
  }

  .list {
    position: fixed;
    z-index: 8;
    box-sizing: border-box;
    min-width: 9rem;
    padding: 0.25rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 10px 28px rgb(var(--shadow) / 0.18);
    overscroll-behavior: contain;
  }

  .option {
    box-sizing: border-box;
    min-height: 36px;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0 0.625rem;
    border-radius: 8px;
    font-size: 1rem;
    white-space: nowrap;
    cursor: pointer;
  }

  .option span {
    flex: 1;
  }

  .option:hover,
  .option:focus {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    outline: none;
  }

  .option:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .tick {
    flex: none;
    color: var(--accent);
  }

  @media (max-width: 767px) {
    .option {
      min-height: 44px;
    }
  }
</style>
