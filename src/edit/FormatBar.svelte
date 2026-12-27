<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import type { TextObject } from '../engine/types';
  import { fontInfo } from '../text/fonts';
  import type { TextStyle } from '../text/layout';
  import { nudge, removeSelected, setColor, setStyle, SIZE_MAX, SIZE_MIN } from './actions';
  import ColourPicker from './ColourPicker.svelte';
  import { editor } from './editor.svelte';
  import FontMenu from './FontMenu.svelte';
  import { keepTyping } from './typing';

  /**
   * The selected box; without one the row shows and sets the style for the next box. `disabled`
   * while another tab edits the document: the row stays in place, but can't be used.
   */
  type Props = { obj: TextObject | undefined; disabled?: boolean };

  let { obj, disabled = false }: Props = $props();

  const ALIGNS: { value: TextStyle['align']; label: string }[] = [
    { value: 'left', label: copy.propAlignLeft },
    { value: 'center', label: copy.propAlignCentre },
    { value: 'right', label: copy.propAlignRight },
  ];

  const NUDGES = [
    { key: 'up', label: copy.nudgeUp, dx: 0, dy: -1, path: 'M12 18V6M7 11l5-5 5 5' },
    { key: 'down', label: copy.nudgeDown, dx: 0, dy: 1, path: 'M12 6v12M7 13l5 5 5-5' },
    { key: 'left', label: copy.nudgeLeft, dx: -1, dy: 0, path: 'M18 12H6M11 7l-5 5 5 5' },
    { key: 'right', label: copy.nudgeRight, dx: 1, dy: 0, path: 'M6 12h12M13 7l5 5-5 5' },
  ];

  const current = $derived(obj ? { style: obj.style, color: obj.color } : editor.nextStyle);
  const style = $derived(current.style);
  const italicAvailable = $derived(fontInfo(style.font).hasItalic);

  // Roving tab stop: one control in the Tab order, the last one focused; arrow keys move between them.
  // The size field is not one of them: its arrows edit the number, so it is a Tab stop of its own.
  let row = $state<HTMLDivElement | null>(null);
  let stop = $state('font');
  const tab = (key: string) => (stop === key ? 0 : -1);

  /** The row's controls as shown (the Move buttons only exist on phones), in order. */
  function items(): HTMLElement[] {
    return [...row!.querySelectorAll<HTMLElement>('[data-item]')].filter((el) => el.getClientRects().length > 0);
  }

  // A stop that is no longer shown (Move, after widening the window) would leave the row out of the
  // Tab order: it goes back to the font menu.
  $effect(() => {
    if (!row) return;
    const check = () => {
      if (row && !items().some((el) => el.dataset.item === stop)) stop = 'font';
    };
    const observer = new ResizeObserver(check);
    observer.observe(row);
    return () => observer.disconnect();
  });

  function focusin(e: FocusEvent) {
    const item = (e.target as Element).closest<HTMLElement>('[data-item]');
    if (item && row?.contains(item)) stop = item.dataset.item!;
  }

  function keydown(e: KeyboardEvent) {
    // The size field has no data-item: its keys are its own.
    const item = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
    if (!item || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = items();
    const at = all.indexOf(item);
    let to: number;
    if (e.key === 'ArrowRight') to = at + 1;
    else if (e.key === 'ArrowLeft') to = at - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = all.length - 1;
    else {
      // Up and Down on a button belong to the row, not to nudging the selected box.
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault();
      return;
    }
    e.preventDefault();
    const next = all[(to + all.length) % all.length];
    next.focus();
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function sizeInput(e: Event & { currentTarget: HTMLInputElement }) {
    const size = Number(e.currentTarget.value);
    if (e.currentTarget.value !== '' && size >= SIZE_MIN && size <= SIZE_MAX) setStyle({ size }, 'size');
  }

  // Leaving the field: an out of range size becomes the nearest allowed one, anything else what it was.
  function sizeChange(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget;
    const size = Number(input.value);
    if (input.value !== '' && Number.isFinite(size)) setStyle({ size: Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(size * 10) / 10)) }, 'size');
    input.value = String(style.size);
  }

  function step(by: number) {
    setStyle({ size: Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(style.size) + by)) }, 'size');
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  bind:this={row}
  class={['format-bar', { disabled }]}
  inert={disabled}
  role="toolbar"
  aria-label={copy.formatBarLabel}
  data-keeps-editing
  onfocusin={focusin}
  onkeydown={keydown}
>
  <div class="group">
    <FontMenu value={style.font} tabindex={tab('font')} onpick={(font) => setStyle({ font })} />
    <div class="size">
      <button
        type="button"
        class="icon"
        data-item="smaller"
        tabindex={tab('smaller')}
        aria-label={copy.propSizeDown}
        title={copy.propSizeDown}
        onpointerdown={keepTyping}
        onclick={() => step(-1)}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 8h10" /></svg>
      </button>
      <input
        tabindex="0"
        type="number"
        inputmode="decimal"
        aria-label={copy.propSize}
        min={SIZE_MIN}
        max={SIZE_MAX}
        step="1"
        value={style.size}
        oninput={sizeInput}
        onchange={sizeChange}
      />
      <span class="unit" aria-hidden="true">{copy.propPoints}</span>
      <button
        type="button"
        class="icon"
        data-item="larger"
        tabindex={tab('larger')}
        aria-label={copy.propSizeUp}
        title={copy.propSizeUp}
        onpointerdown={keepTyping}
        onclick={() => step(1)}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 8h10M8 3v10" /></svg>
      </button>
    </div>
  </div>

  <span class="sep" aria-hidden="true"></span>

  <div class="group" role="group" aria-label={copy.propStyle}>
    <button
      type="button"
      class="icon toggle letter"
      data-item="bold"
      tabindex={tab('bold')}
      aria-pressed={style.bold}
      aria-label={copy.propBold}
      title={copy.propBold}
      onpointerdown={keepTyping}
      onclick={() => setStyle({ bold: !style.bold })}
    >
      <span class="b" aria-hidden="true">B</span>
    </button>
    <button
      type="button"
      class="icon toggle letter"
      data-item="italic"
      tabindex={tab('italic')}
      aria-pressed={italicAvailable && style.italic}
      aria-disabled={!italicAvailable}
      aria-label={copy.propItalic}
      title={italicAvailable ? copy.propItalic : copy.propNoItalic}
      onpointerdown={keepTyping}
      onclick={() => italicAvailable && setStyle({ italic: !style.italic })}
    >
      <span class="i" aria-hidden="true">I</span>
    </button>
    <button
      type="button"
      class="icon toggle letter"
      data-item="underline"
      tabindex={tab('underline')}
      aria-pressed={style.underline}
      aria-label={copy.propUnderline}
      title={copy.propUnderline}
      onpointerdown={keepTyping}
      onclick={() => setStyle({ underline: !style.underline })}
    >
      <span class="u" aria-hidden="true">U</span>
    </button>
  </div>

  <span class="sep" aria-hidden="true"></span>

  <div class="group" role="group" aria-label={copy.propAlignment}>
    {#each ALIGNS as align (align.value)}
      <button
        type="button"
        class="icon toggle"
        data-item="align-{align.value}"
        tabindex={tab(`align-${align.value}`)}
        aria-pressed={style.align === align.value}
        aria-label={align.label}
        title={align.label}
        onpointerdown={keepTyping}
        onclick={() => setStyle({ align: align.value })}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          {#each [14, 9, 14, 9] as width, i (i)}
            <path d="M{align.value === 'left' ? 5 : align.value === 'right' ? 19 - width : 12 - width / 2} {6 + i * 4}h{width}" />
          {/each}
        </svg>
      </button>
    {/each}
  </div>

  <span class="sep" aria-hidden="true"></span>

  <div class="group">
    <ColourPicker color={current.color} tabindex={tab('colour')} onpick={setColor} />
  </div>

  <span class="sep" aria-hidden="true"></span>

  <div class="group">
    <button
      type="button"
      class="delete"
      data-item="delete"
      tabindex={tab('delete')}
      aria-disabled={!obj}
      aria-label={copy.deleteText}
      title={copy.deleteText}
      onpointerdown={keepTyping}
      onclick={() => obj && removeSelected()}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 10.5v5M13.5 10.5v5" />
      </svg>
      <span class="delete-label" aria-hidden="true">{copy.deleteText}</span>
    </button>
  </div>

  <span class="sep nudge-sep" aria-hidden="true"></span>

  <!-- Phones: buttons to move the box a point at a time (arrow keys do that elsewhere). -->
  <div class="group nudges" role="group" aria-label={copy.nudgeLabel}>
    {#each NUDGES as n (n.key)}
      <button
        type="button"
        class="icon"
        data-item="move-{n.key}"
        tabindex={tab(`move-${n.key}`)}
        aria-disabled={!obj}
        aria-label={n.label}
        title={n.label}
        onpointerdown={keepTyping}
        onclick={() => obj && nudge(n.dx, n.dy)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d={n.path} /></svg>
      </button>
    {/each}
  </div>
</div>

<style>
  /*
   * One line of controls, one height (--control: 36 px here, 44 px on phones), the top bar's radius,
   * tints and separators. Phones first: the row sits over the bottom tool bar and scrolls sideways.
   */
  .format-bar.disabled {
    opacity: 0.5;
  }

  .format-bar {
    --control: 44px;
    flex: none;
    order: 1;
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
  }

  .format-bar::-webkit-scrollbar {
    display: none;
  }

  .group {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }

  .sep {
    flex: none;
    width: 1px;
    height: 1.5rem;
    background: var(--border);
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  button[aria-disabled='true'] {
    cursor: not-allowed;
  }

  .icon {
    flex: none;
    width: var(--control);
    height: var(--control);
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .icon svg,
  .delete svg {
    display: block;
  }

  .icon:hover:not([aria-disabled='true']),
  .delete:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .icon:active:not([aria-disabled='true']),
  .delete:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  .icon[aria-disabled='true'],
  .delete[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* Pressed stays ink in every state, as the top bar's tools. */
  .toggle[aria-pressed='true'] {
    background: var(--ink);
    color: var(--on-ink);
  }

  .toggle[aria-pressed='true']:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 86%, var(--surface));
  }

  .toggle[aria-pressed='true']:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 78%, var(--surface));
  }

  /* B, I and U set in type, in the interface font. */
  .letter span {
    font-size: 18px;
    line-height: 1;
  }

  .b {
    font-weight: 700;
  }

  .i {
    font-style: italic;
    font-weight: 500;
  }

  .u {
    font-weight: 500;
    text-decoration: underline;
    text-decoration-thickness: 1.5px;
    text-underline-offset: 3px;
  }

  /* Smaller, the size and Larger as one field; on phones its border sits outside the 44 px buttons. */
  .size {
    flex: none;
    box-sizing: border-box;
    height: calc(var(--control) + 2px);
    display: flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
  }

  .size:hover {
    border-color: color-mix(in srgb, var(--text) 30%, var(--border));
  }

  .size .icon {
    border-radius: 9px;
  }

  .size input {
    box-sizing: border-box;
    width: 2.25rem;
    height: calc(var(--control) - 10px);
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    /* 16 px, so iOS doesn't zoom the page when the field takes focus. */
    font: inherit;
    font-size: 1rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .size input::-webkit-inner-spin-button,
  .size input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .size input:focus-visible {
    outline-offset: 1px;
  }

  .unit {
    padding: 0 0.125rem 0 0.1875rem;
    color: var(--muted);
    font-size: 0.8125rem;
  }

  .delete {
    flex: none;
    height: var(--control);
    min-width: var(--control);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    padding: 0 0.625rem;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--danger);
    font-weight: 600;
  }

  /* Phones: an icon, the row is tight; its name is still its label. */
  .delete-label {
    display: none;
  }

  /* Wide screens: under the top bar, 36 px controls, no Move buttons (the arrow keys move a box). */
  @media (min-width: 768px) {
    .format-bar {
      --control: 36px;
      order: 0;
      gap: 0.625rem;
      padding: 0.375rem calc(1rem + env(safe-area-inset-right)) 0.375rem calc(0.75rem + env(safe-area-inset-left));
      border-top: none;
      border-bottom: 1px solid var(--border);
    }

    .delete-label {
      display: inline;
    }

    /* The field is one control tall, its buttons inside the border. */
    .size {
      height: var(--control);
    }

    .size .icon {
      width: calc(var(--control) - 2px);
      height: calc(var(--control) - 2px);
    }

    .delete {
      padding: 0 0.75rem 0 0.5rem;
    }

    .nudges,
    .nudge-sep {
      display: none;
    }
  }
</style>
