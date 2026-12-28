<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts" module>
  import copy from '../app/copy';
  import { HIGHLIGHT_COLOURS } from '../engine/markup';
  import { BUBBLE_FILL } from '../engine/shapes';

  /** The highlighter's and a highlight's swatches, in the palette's order (yellow, green, pink, blue, orange). */
  export const HIGHLIGHT_SWATCHES = HIGHLIGHT_COLOURS.map((color, i) => ({
    color,
    name: [copy.swatches.yellow, copy.swatches.green, copy.swatches.pink, copy.swatches.lightBlue, copy.swatches.orange][i],
  }));

  /** The text swatches: the palette's roast, caramel and sage, black and white, and three ink colours. */
  export const TEXT_SWATCHES = [
    { color: '#2A1E17', name: copy.swatches.roast },
    { color: '#000000', name: copy.swatches.black },
    { color: '#FFFFFF', name: copy.swatches.white },
    { color: '#9A5A26', name: copy.swatches.caramel },
    { color: '#7E9A62', name: copy.swatches.sage },
    { color: '#B3261E', name: copy.swatches.red },
    { color: '#1F4E8C', name: copy.swatches.blue },
    { color: '#C9B9A6', name: copy.swatches.sand },
  ] as const;

  /** A comment's bubble swatches: pale yellow, the default, then the text swatches. */
  export const BUBBLE_SWATCHES = [{ color: BUBBLE_FILL, name: copy.swatches.paleYellow }, ...TEXT_SWATCHES] as const;
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { anchorPopup, backToTyping, keepTyping, popupToBody } from './typing';

  type Props = {
    /** The current colour, `#RRGGBB`; null (only with `allowNone`) for none. */
    color: string | null;
    /** The format row's roving tab stop. */
    tabindex: number;
    /** `mergeKey` (the picker's `item`) groups a run of changes (dragging in the custom colour picker). Null: No fill was picked. */
    onpick: (color: string | null, mergeKey?: string) => void;
    /** What the button and its pop-up are called (the text colour's, by default). */
    label?: string;
    /** The format row's `data-item`, which tells this picker from another in the same row. */
    item?: string;
    /** Offer a No fill entry first, for a colour that may be absent. */
    allowNone?: boolean;
    /** The pop-up closed after the custom colour changed something: end that run of changes. */
    onsettle?: () => void;
    /** The swatches to offer, in order, each with its name (the text colours' by default). */
    swatches?: readonly { color: string; name: string }[];
  };

  let { color, tabindex, onpick, label = copy.propColourMenu, item = 'colour', allowNone = false, onsettle, swatches = TEXT_SWATCHES }: Props = $props();

  /** The custom colour input changed something since the pop-up opened. */
  let dirty = false;

  function settle() {
    if (!dirty) return;
    dirty = false;
    onsettle?.();
  }

  // Taken away with the pop-up open (the bar goes with its selection): the run still ends.
  $effect(() => settle);

  let open = $state(false);
  let button = $state<HTMLButtonElement | null>(null);
  let popup = $state<HTMLDivElement | null>(null);

  const upper = $derived(color?.toUpperCase() ?? null);

  async function show(focusInside: boolean) {
    open = true;
    await tick();
    if (!popup || !button) return;
    anchorPopup(popup, button);
    if (focusInside) (popup.querySelector<HTMLElement>('[aria-pressed="true"]') ?? popup.querySelector<HTMLElement>('button'))?.focus();
  }

  /** Closes the pop-up. `refocus` hands focus back: to the box being typed in, else the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    settle();
    if (refocus && !backToTyping()) button?.focus();
  }

  function buttonClick(e: MouseEvent) {
    if (open) hide(false);
    else void show(e.detail === 0 || !backToTyping());
  }

  function choose(value: string | null) {
    onpick(value);
    hide(true);
  }

  // Arrow keys move between the swatches (four to a row); No fill, when offered, comes before the first.
  function swatchKey(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const all = [...popup!.querySelectorAll<HTMLElement>('.none, .swatch')];
    const at = all.indexOf(e.currentTarget as HTMLElement);
    // Down from No fill, and Up from the first row to it, are one step; the rest wrap round.
    const to = allowNone && at === 0 && step === 4 ? 1 : allowNone && at >= 1 && at <= 4 && step === -4 ? 0 : at + step;
    all[(to + all.length) % all.length]?.focus();
  }

  // The pop-up sits at the end of the page's body, so Tab past either end of it would leave the row:
  // it closes and focus goes back to the colour button (the box being typed in, when one is).
  function popupKey(e: KeyboardEvent) {
    if (e.key !== 'Tab' || !popup) return;
    const stops = [...popup.querySelectorAll<HTMLElement>('button, input')];
    const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement !== edge) return;
    e.preventDefault();
    hide(true);
  }

  // Focus leaving the pop-up for somewhere else closes it.
  function focusout(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && !popup?.contains(to) && !button?.contains(to)) hide(false);
  }

  // While open: Escape closes (wherever focus is, even in the box being typed in), and so does a press
  // outside, scrolling the row, or resizing.
  $effect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      // Escape during an input method's composition cancels the composition, nothing else.
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      hide(popup?.contains(document.activeElement) ?? false);
    };
    const press = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!popup?.contains(t) && !button?.contains(t)) hide(false);
    };
    const scroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(button)) hide(false);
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
  class="colour"
  data-item={item}
  {tabindex}
  aria-haspopup="dialog"
  aria-expanded={open}
  aria-label={label}
  title={label}
  onpointerdown={keepTyping}
  onclick={buttonClick}
>
  <span class={['chip', { empty: color === null }]} style:background-color={color}></span>
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" /></svg>
</button>

{#if open}
  <!-- Its keys are Tab at either end (popupKey); focus is always on one of its controls, never the dialog. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={popup} {@attach popupToBody(() => button)} class="popup" role="dialog" aria-label={label} onfocusout={focusout} onkeydown={popupKey}>
    {#if allowNone}
      <button
        type="button"
        class="none"
        aria-pressed={color === null}
        onpointerdown={keepTyping}
        onclick={() => choose(null)}
        onkeydown={swatchKey}
      >
        <span class="chip empty" aria-hidden="true"></span>
        {copy.noFill}
      </button>
    {/if}
    <div class="swatches">
      {#each swatches as swatch (swatch.color)}
        <button
          type="button"
          class="swatch"
          style:--swatch={swatch.color}
          aria-pressed={upper === swatch.color}
          aria-label={swatch.name}
          title={swatch.name}
          onpointerdown={keepTyping}
          onclick={() => choose(swatch.color)}
          onkeydown={swatchKey}
        ></button>
      {/each}
    </div>
    <label class="custom">
      <span class={['ring', { chosen: upper !== null && !swatches.some((s) => s.color === upper) }]}>
        <input type="color" value={color?.toLowerCase() ?? '#000000'} oninput={(e) => {
          dirty = true;
          onpick(e.currentTarget.value.toUpperCase(), item);
        }} />
      </span>
      <span>{copy.propCustomColour}</span>
    </label>
  </div>
{/if}

<style>
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible,
  .custom:focus-within .ring {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .colour {
    flex: none;
    height: var(--control);
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0.375rem 0 0.5rem;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--text);
  }

  .colour:hover {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .colour:active,
  .colour[aria-expanded='true'] {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  /* The current colour, ringed so white and the bar's own colour still show. */
  .chip {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px rgb(var(--shadow) / 0.35), 0 0 0 1px var(--border);
  }

  /* No colour: an empty chip struck through. */
  .chip.empty {
    background: transparent;
    background-image: linear-gradient(to top right, transparent calc(50% - 1px), var(--danger) calc(50% - 1px), var(--danger) calc(50% + 1px), transparent calc(50% + 1px));
  }

  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .colour svg {
    color: var(--muted);
  }

  .popup {
    position: fixed;
    z-index: 8;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 10px 28px rgb(var(--shadow) / 0.18);
    font-size: 0.875rem;
  }

  .swatches {
    display: grid;
    grid-template-columns: repeat(4, var(--control));
    gap: 0.25rem;
  }

  /* A round chip inside a square target; the chosen one gets a caramel ring. */
  .swatch {
    position: relative;
    width: var(--control);
    height: var(--control);
    padding: 0;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .swatch:hover {
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }

  .swatch::before {
    content: '';
    position: absolute;
    inset: calc(50% - 11px);
    border-radius: 50%;
    background: var(--swatch);
    box-shadow: inset 0 0 0 1px rgb(var(--shadow) / 0.35);
  }

  .swatch[aria-pressed='true']::after,
  .ring.chosen::after {
    content: '';
    position: absolute;
    inset: calc(50% - 15px);
    border-radius: 50%;
    border: 2px solid var(--accent);
  }

  .none {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: var(--control);
    padding: 0 0.5rem 0 0.375rem;
    border: none;
    border-radius: 10px;
    background: transparent;
    text-align: left;
  }

  .none:hover {
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }

  .none[aria-pressed='true'] {
    box-shadow: inset 0 0 0 2px var(--accent);
  }

  .custom {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: var(--control);
    padding: 0 0.25rem;
    border-radius: 10px;
    cursor: pointer;
  }

  .custom:hover {
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }

  .ring {
    position: relative;
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: conic-gradient(#b3261e, #d4955a, #7e9a62, #1f4e8c, #6b3fa0, #b3261e);
    box-shadow: inset 0 0 0 1px rgb(var(--shadow) / 0.35);
  }

  .ring.chosen::after {
    inset: -4px;
  }

  .ring input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: none;
    opacity: 0;
    cursor: pointer;
  }
</style>
