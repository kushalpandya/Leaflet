<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick } from 'svelte';
  import copy from '../app/copy';
  import { ensureFont } from '../text/fontface';
  import { FONT_MENU, fontInfo, fontKey, type FontFamilyId } from '../text/fonts';
  import { layoutText } from '../text/layout';
  import { anchorPopup, backToTyping, keepTyping, popupToBody } from './typing';

  type Props = {
    value: FontFamilyId;
    /** The format row's roving tab stop. */
    tabindex: number;
    onpick: (id: FontFamilyId) => void;
  };

  let { value, tabindex, onpick }: Props = $props();

  const REGULAR = { bold: false, italic: false };
  const family = (id: FontFamilyId) => `leaflet-${fontKey(id, REGULAR)}`;

  /** The label's size in px; the button is as wide as the widest family name set in its own face at it. */
  const LABEL_PX = 15;
  const LABEL_WIDTH = Math.ceil(
    Math.max(
      ...FONT_MENU.map(
        (f) => layoutText(f.name, { font: f.id, ...REGULAR, size: LABEL_PX, align: 'left', underline: false }, null).width,
      ),
    ),
  );

  let open = $state(false);
  let active = $state(0);
  let button = $state<HTMLButtonElement | null>(null);
  let list = $state<HTMLDivElement | null>(null);
  const options: HTMLElement[] = [];

  const name = $derived(fontInfo(value).name);

  // The label is set in the current family.
  $effect(() => {
    void ensureFont(value, REGULAR).catch(() => {});
  });

  async function show(focusList: boolean) {
    active = Math.max(0, FONT_MENU.findIndex((f) => f.id === value));
    open = true;
    // Every option is set in its own face; the files are bundled and precached.
    for (const f of FONT_MENU) void ensureFont(f.id, REGULAR).catch(() => {});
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

  function pick(id: FontFamilyId) {
    onpick(id);
    hide(true);
  }

  function move(to: number) {
    active = (to + FONT_MENU.length) % FONT_MENU.length;
    options[active]?.focus();
  }

  function buttonClick(e: MouseEvent) {
    if (open) hide(false);
    // From the keyboard (detail 0), or nothing being typed: the list takes focus for the arrow keys.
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
      End: () => move(FONT_MENU.length - 1),
      Enter: () => pick(FONT_MENU[active].id),
      ' ': () => pick(FONT_MENU[active].id),
    };
    const run = keys[e.key];
    if (run) {
      e.preventDefault();
      run();
    } else if (e.key === 'Tab') {
      hide(false);
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type to jump: the next family starting with that letter.
      e.preventDefault();
      const letter = e.key.toLowerCase();
      for (let i = 1; i <= FONT_MENU.length; i++) {
        const at = (active + i) % FONT_MENU.length;
        if (FONT_MENU[at].name.toLowerCase().startsWith(letter)) return move(at);
      }
    }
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
  class="font"
  data-item="font"
  {tabindex}
  aria-haspopup="listbox"
  aria-expanded={open}
  aria-label={copy.propFontValue(name)}
  title={copy.propFont}
  style:--label-width="{LABEL_WIDTH}px"
  style:--label-px="{LABEL_PX}px"
  onpointerdown={keepTyping}
  onclick={buttonClick}
  onkeydown={buttonKey}
>
  <span class="value" style:font-family="{family(value)}, system-ui, sans-serif">{name}</span>
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" /></svg>
</button>

{#if open}
  <!-- Its own keys (arrows, Home, End, Enter, letters); Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={list} {@attach popupToBody(() => button)} class="list" role="listbox" aria-label={copy.propFont} onkeydown={listKey}>
    {#each FONT_MENU as font, i (font.id)}
      <div
        bind:this={options[i]}
        class="option"
        role="option"
        tabindex="-1"
        aria-selected={font.id === value}
        style:font-family="{family(font.id)}, system-ui, sans-serif"
        onpointerdown={keepTyping}
        onpointermove={() => (active = i)}
        onclick={() => pick(font.id)}
        onkeydown={() => {}}
      >
        {font.name}
        {#if font.id === value}
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7" /></svg>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .font {
    flex: none;
    box-sizing: border-box;
    height: var(--control);
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0 0.5rem 0 0.75rem;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .font:hover {
    border-color: color-mix(in srgb, var(--text) 30%, var(--border));
  }

  .font:active,
  .font[aria-expanded='true'] {
    background: color-mix(in srgb, var(--text) 6%, var(--bg));
  }

  .font:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* As wide as the widest family name in its own face (measured from the bundled metrics), so no name is cut. */
  .value {
    width: var(--label-width);
    font-size: var(--label-px);
    line-height: 1;
    text-align: left;
    white-space: nowrap;
    font-kerning: none;
    font-variant-ligatures: none;
  }

  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .font svg {
    flex: none;
    color: var(--muted);
  }

  .list {
    position: fixed;
    z-index: 8;
    box-sizing: border-box;
    min-width: 13rem;
    max-height: min(24rem, 60dvh);
    overflow-y: auto;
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
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0 0.625rem;
    border-radius: 8px;
    font-size: 1rem;
    line-height: 1.2;
    white-space: nowrap;
    cursor: pointer;
    font-kerning: none;
    font-variant-ligatures: none;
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

  .option svg {
    flex: none;
    color: var(--accent);
  }

  @media (max-width: 767px) {
    .option {
      min-height: 44px;
    }
  }
</style>
