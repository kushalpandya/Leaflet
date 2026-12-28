<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick } from 'svelte';
  import copy from '../app/copy';
  import { anchorPopup } from '../edit/typing';

  type Props = {
    /** A save is in progress: the button is aria-disabled and opens nothing. */
    saving?: boolean;
    /** The user picked Save and flatten form. Called from the item's own click, so the picker keeps its gesture. */
    onsaveflattened: () => void;
  };

  let { saving = false, onsaveflattened }: Props = $props();

  let button = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLDivElement | null>(null);
  let open = $state(false);

  const menuItems = (): HTMLElement[] => (menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')] : []);

  async function show(focusFirst: boolean) {
    open = true;
    await tick();
    if (!menu || !button) return;
    anchorPopup(menu, button);
    if (focusFirst) menuItems()[0]?.focus({ preventScroll: true });
  }

  /** Closes the menu; `refocus` hands focus back to the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    if (refocus) button?.focus({ preventScroll: true });
  }

  function buttonClick(e: MouseEvent) {
    if (saving) return;
    if (open) hide(false);
    // From the keyboard (detail 0) the menu takes focus for the arrow keys.
    else void show(e.detail === 0);
  }

  function buttonKey(e: KeyboardEvent) {
    if (saving || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    void show(true);
  }

  function move(to: number) {
    const items = menuItems();
    items[(to + items.length) % items.length]?.focus();
  }

  function menuKey(e: KeyboardEvent) {
    // Nothing typed in the menu reaches the shortcuts (Delete, R, T and the rest act on the page).
    e.stopPropagation();
    // Some browsers take Backspace on a button for Back, which would leave the document.
    if (e.key === 'Backspace') e.preventDefault();
    const at = menuItems().indexOf(document.activeElement as HTMLElement);
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(at + 1),
      ArrowUp: () => move(at - 1),
      Home: () => move(0),
      End: () => move(menuItems().length - 1),
    };
    const run = keys[e.key];
    if (run) {
      e.preventDefault();
      run();
    } else if (e.key === 'Tab') {
      hide(false);
    }
  }

  function choose() {
    hide(true);
    onsaveflattened();
  }

  /**
   * Moves the menu to the page's body while it is open: the bar is its own stacking context, which on
   * phones sits under the format bar docked just above the tool row.
   */
  function toBody(el: HTMLElement) {
    document.body.append(el);
    return () => el.remove();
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
      if (e.target instanceof Node && e.target.contains(button) && !menu?.contains(e.target)) hide(false);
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
  class="options"
  aria-haspopup="menu"
  aria-expanded={open}
  aria-disabled={saving}
  aria-label={copy.saveOptions}
  title={copy.saveOptions}
  onclick={buttonClick}
  onkeydown={buttonKey}
>
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="m6 9.5 6 6 6-6" /></svg>
</button>

{#if open}
  <!-- Its own keys (arrows, Home, End); Enter and Space press the focused item; Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={menu} {@attach toBody} class="menu" role="menu" aria-label={copy.saveOptions} onkeydown={menuKey}>
    <button type="button" class="item" role="menuitem" tabindex="-1" onclick={choose}>{copy.saveFlattened}</button>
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

  /* Joined to Save: no gap, the outer corners round, a hairline between the two. */
  .options {
    flex: none;
    box-sizing: border-box;
    width: 44px;
    height: 44px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-left: 1px solid color-mix(in srgb, var(--on-accent) 35%, transparent);
    border-radius: 0 999px 999px 0;
    background: var(--accent);
    color: var(--on-accent);
  }

  .options svg {
    display: block;
  }

  .options path {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .options:hover:not([aria-disabled='true']),
  .options[aria-expanded='true'] {
    background: color-mix(in srgb, var(--accent) 90%, var(--text));
  }

  .options:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--accent) 82%, var(--text));
  }

  .options[aria-disabled='true'] {
    opacity: 0.6;
  }

  .menu {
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

  .item {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    padding: 0 0.75rem;
    border: none;
    border-radius: 8px;
    background: transparent;
    font-size: 1rem;
    line-height: 1.2;
    text-align: left;
    white-space: nowrap;
  }

  .item:hover,
  .item:focus {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    outline: none;
  }

  .item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
</style>
