<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick } from 'svelte';
  import copy from '../app/copy';
  import type { RedactKind } from '../engine/types';
  import { anchorPopup } from './typing';

  type Props = {
    /** Another tab edits the document: the button is aria-disabled and opens nothing. */
    readOnly?: boolean;
    /** The Redact tool is armed: the button is pressed. */
    armed?: boolean;
    /** The user picked a look; `keep` when the button was double-clicked, so the tool stays on after each box. */
    onpick: (kind: RedactKind, keep: boolean) => void;
  };

  let { readOnly = false, armed = false, onpick }: Props = $props();

  let button = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLDivElement | null>(null);
  let open = $state(false);
  /** The button was double-clicked: the next pick keeps the tool armed. */
  let keepNext = false;
  /** Where the button was when the menu was placed: a scroll that leaves it there (the tool row scrolling it into view as it took focus) keeps the menu open. */
  let anchoredAt: { left: number; top: number } | null = null;

  /** The menu's entries, in order, each with its icon (20 px, 1.75 stroke, as the bar's). */
  const entries: { kind: RedactKind; label: string; icon: string; dashed?: boolean }[] = [
    { kind: 'redact', label: copy.redactRedact, icon: 'M4.5 5.5h15v13h-15ZM7.5 12h9' },
    { kind: 'whiteout', label: copy.redactWhiteout, icon: 'M4.5 5.5h15v13h-15Z', dashed: true },
  ];

  const menuItems = (): HTMLElement[] => (menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')] : []);

  async function show(focusFirst: boolean) {
    open = true;
    await tick();
    if (!menu || !button) return;
    anchorPopup(menu, button);
    const { left, top } = button.getBoundingClientRect();
    anchoredAt = { left, top };
    if (focusFirst) menuItems()[0]?.focus({ preventScroll: true });
  }

  /** Closes the menu; `refocus` hands focus back to the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    keepNext = false;
    if (refocus) button?.focus({ preventScroll: true });
  }

  function buttonClick(e: MouseEvent) {
    if (readOnly) return;
    if (open) hide(false);
    // From the keyboard (detail 0) the menu takes focus for the arrow keys.
    else void show(e.detail === 0);
  }

  // A double click: the two clicks opened and closed the menu; it opens again, and the pick keeps the tool.
  function buttonDblClick() {
    if (readOnly) return;
    keepNext = true;
    if (!open) void show(false);
  }

  function buttonKey(e: KeyboardEvent) {
    if (readOnly || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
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

  function choose(kind: RedactKind) {
    const keep = keepNext;
    hide(true);
    onpick(kind, keep);
  }

  /**
   * Moves the menu to the page's body while it is open: the tool bar is its own stacking context, which on
   * phones sits under the format bar docked just above it, where the menu opens.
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
  class="icon"
  aria-haspopup="menu"
  aria-expanded={open}
  aria-pressed={armed}
  aria-disabled={readOnly}
  aria-label={copy.toolRedact}
  title={copy.toolRedact}
  onclick={buttonClick}
  ondblclick={buttonDblClick}
  onkeydown={buttonKey}
>
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
    <path d="M4.5 5.5h15v13h-15Z" />
    <path d="M7.5 12h9" />
  </svg>
</button>

{#if open}
  <!-- Its own keys (arrows, Home, End); Enter and Space press the focused item; Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={menu} {@attach toBody} class="menu" role="menu" aria-label={copy.redactMenu} onkeydown={menuKey}>
    {#each entries as entry (entry.kind)}
      <button type="button" class="item" role="menuitem" tabindex="-1" onclick={() => choose(entry.kind)}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d={entry.icon} stroke-dasharray={entry.dashed ? '2.5 2.5' : undefined} />
        </svg>
        {entry.label}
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

  /* The top bar's icon button. */
  .icon {
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .icon svg {
    display: block;
  }

  .icon:hover:not([aria-disabled='true']),
  .icon[aria-expanded='true'] {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .icon:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  /* Armed: the tool is on, as for Text. */
  .icon[aria-pressed='true'] {
    background: var(--ink);
    color: var(--on-ink);
  }

  .icon[aria-pressed='true']:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 86%, var(--surface));
  }

  .icon[aria-pressed='true']:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 78%, var(--surface));
  }

  .icon[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  .icon :global(path),
  .icon :global(rect),
  .icon :global(circle),
  .item :global(path) {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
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
    gap: 0.75rem;
    padding: 0 0.75rem;
    border: none;
    border-radius: 8px;
    background: transparent;
    font-size: 1rem;
    line-height: 1.2;
    text-align: left;
    white-space: nowrap;
  }

  .item svg {
    flex: none;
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
