<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick } from 'svelte';
  import copy from '../app/copy';
  import { inkOutlines, outlinePath, INK_COLOURS } from '../engine/ink';
  import PhotoPreview from '../images/PhotoPreview.svelte';
  import type { PreparedImage } from '../images/prepare';
  import SignaturePad from '../images/SignaturePad.svelte';
  import { forgetSignature, getImage, listSignatures, type RememberedSignature } from '../recents/store';
  import type { Stroke } from '../engine/types';
  import {
    placeDrawnSignature,
    placePhotoSignature,
    placeRememberedSignature,
    prepareSignatureFile,
    watchDocument,
  } from './actions';
  import { anchorPopup } from './typing';

  type Props = {
    /** Another tab edits the document: the button is aria-disabled and opens nothing. */
    readOnly?: boolean;
    /** The user picked an image file. */
    onpick: (file: File) => void;
  };

  let { readOnly = false, onpick }: Props = $props();

  /** What the browser may offer in the picker; HEIC and HEIF are converted by iOS Safari on picking. */
  const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

  /** A remembered signature and what shows it in the menu: its picture's object URL, for a photographed one. */
  type Thumb = { sig: RememberedSignature; url: string | null };

  let fileInput = $state<HTMLInputElement | null>(null);
  let photoInput = $state<HTMLInputElement | null>(null);
  let button = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLDivElement | null>(null);
  let open = $state(false);
  let signatures = $state.raw<Thumb[]>([]);
  /** The signature pad is open; `padStale` tells whether the document changed since it opened. */
  let padOpen = $state(false);
  let padStale: () => boolean = () => false;
  /** A cleaned signature photo being previewed, with the document check from when it was picked. */
  let preview = $state<{ image: PreparedImage; stale: () => boolean } | null>(null);

  /** The menu's entries after the remembered signatures, in order. */
  const entries = [
    {
      key: 'draw',
      label: copy.drawSignature,
      run: () => {
        padStale = watchDocument();
        padOpen = true;
      },
    },
    { key: 'photo', label: copy.signatureFromPhoto, run: () => photoInput?.click() },
    { key: 'file', label: copy.imageFromFile, run: () => fileInput?.click() },
  ];

  /** The menu's items: the signatures to use, then the entries. */
  const menuItems = (): HTMLElement[] => (menu ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')] : []);

  function revoke(list: Thumb[]) {
    for (const t of list) if (t.url) URL.revokeObjectURL(t.url);
  }

  /** Bumped whenever the menu closes: a read that began before is dropped (and its pictures released). */
  let generation = 0;
  /** Bumped by every refresh: a read that began for an earlier list is dropped, so its picture can't land on (or leak into) the newer one. */
  let listing = 0;

  /**
   * Fills in the remembered signatures (newest first) once storage answers, then the pictures of the
   * photographed ones as theirs arrive. Never awaited by the menu, so storage that is slow or stuck
   * leaves the other entries usable. Resolves true when the list changed what the menu shows.
   */
  async function refresh(): Promise<boolean> {
    const mine = generation;
    const list = ++listing;
    const sigs = await listSignatures();
    if (mine !== generation || list !== listing) return false;
    revoke(signatures);
    signatures = sigs.map((sig) => ({ sig, url: null }));
    for (const sig of sigs) {
      if (sig.kind !== 'image') continue;
      void getImage(sig.image).then((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        // The menu closed or the list changed meanwhile: nobody will show it.
        if (mine !== generation || list !== listing || !signatures.some((t) => t.sig.id === sig.id)) {
          URL.revokeObjectURL(url);
          return;
        }
        signatures = signatures.map((t) => (t.sig.id === sig.id ? { ...t, url } : t));
      });
    }
    return true;
  }

  /** An ink signature as one path in a box 100 units tall, for its thumbnail. */
  const thumbPath = (sig: Extract<RememberedSignature, { kind: 'ink' }>) =>
    outlinePath(inkOutlines({ strokes: sig.strokes, width: 100 * sig.aspect, height: 100 }));

  async function show(focusFirst: boolean) {
    open = true;
    await tick();
    if (!menu || !button) return;
    anchorPopup(menu, button);
    const first = menuItems()[0];
    if (focusFirst) first?.focus({ preventScroll: true });
    const mine = generation;
    if (!(await refresh()) || mine !== generation || !open) return;
    // The rows arrived above the entries: keep the keyboard on the menu's first item, and the menu on screen.
    await tick();
    if (!menu || !button) return;
    anchorPopup(menu, button);
    if (focusFirst && document.activeElement === first) menuItems()[0]?.focus({ preventScroll: true });
  }

  /** Closes the menu; `refocus` hands focus back to the button. */
  function hide(refocus: boolean) {
    if (!open) return;
    open = false;
    generation++;
    revoke(signatures);
    signatures = [];
    if (refocus) button?.focus({ preventScroll: true });
  }

  function buttonClick(e: MouseEvent) {
    if (readOnly) return;
    if (open) hide(false);
    // From the keyboard (detail 0) the menu takes focus for the arrow keys.
    else void show(e.detail === 0);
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
    // From a remove button the arrows move relative to its row's item.
    const here = document.activeElement as HTMLElement | null;
    const row = here?.closest('.row');
    const at = menuItems().indexOf((row?.querySelector<HTMLElement>('[role="menuitem"]') ?? here) as HTMLElement);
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
      // A signature and its remove button are one stop apart (the button isn't an item for the arrows);
      // Tab anywhere else leaves the menu.
      const from = e.target as HTMLElement;
      const row = from.closest('.row');
      const to = !row
        ? null
        : !e.shiftKey && from.matches('[role="menuitem"]')
          ? row.querySelector<HTMLElement>('.forget')
          : e.shiftKey && from.matches('.forget')
            ? row.querySelector<HTMLElement>('[role="menuitem"]')
            : null;
      if (to) {
        e.preventDefault();
        to.focus();
      } else {
        hide(false);
      }
    }
  }

  async function forget(id: string) {
    await forgetSignature(id);
    // The menu may have closed while storage worked.
    if (!open || !(await refresh())) return;
    await tick();
    if (!open || !menu || !button) return;
    anchorPopup(menu, button);
    menuItems()[0]?.focus({ preventScroll: true });
  }

  /** The pad or the preview closes: focus goes back to the Image button. */
  function closeDialogs() {
    padOpen = false;
    preview = null;
    void tick().then(() => button?.focus({ preventScroll: true }));
  }

  function padDone(strokes: Stroke[], aspect: number) {
    const stale = padStale;
    closeDialogs();
    placeDrawnSignature(strokes, aspect, stale);
  }

  function previewUse() {
    const shown = preview;
    closeDialogs();
    if (shown) void placePhotoSignature(shown.image, shown.stale);
  }

  async function photoChanged(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || readOnly) return;
    const stale = watchDocument();
    const image = await prepareSignatureFile(file, stale);
    if (image) preview = { image, stale };
  }

  function choose(run: () => void) {
    // The picker opens from this very click (iOS only allows it then).
    run();
    hide(true);
  }

  function inputChanged(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (file && !readOnly) onpick(file);
  }

  // Pictures of remembered signatures are object URLs: release them when the component goes away.
  $effect(() => () => {
    generation++;
    revoke(signatures);
  });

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
  class="icon"
  aria-haspopup="menu"
  aria-expanded={open}
  aria-disabled={readOnly}
  aria-label={copy.toolImage}
  title={copy.toolImage}
  onclick={buttonClick}
  onkeydown={buttonKey}
>
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
    <rect x="4" y="5" width="16" height="14" rx="2.5" />
    <circle cx="9" cy="10" r="1.5" />
    <path d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4" />
  </svg>
</button>

<input type="file" accept={ACCEPT} hidden bind:this={fileInput} onchange={inputChanged} />
<!-- Any image: iPhone and iPad offer the camera or the library. -->
<input type="file" accept="image/*" hidden bind:this={photoInput} onchange={photoChanged} />

{#if padOpen}
  <SignaturePad ondone={padDone} oncancel={closeDialogs} />
{/if}
{#if preview}
  <PhotoPreview image={preview.image} onuse={previewUse} oncancel={closeDialogs} />
{/if}

{#if open}
  <!-- Its own keys (arrows, Home, End); Enter and Space press the focused item; Escape is handled while open, above. -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div bind:this={menu} {@attach toBody} class="menu" role="menu" aria-label={copy.imageMenuLabel} onkeydown={menuKey}>
    {#each signatures as thumb, i (thumb.sig.id)}
      <div class="row" role="none">
        <button
          type="button"
          class="item signature"
          role="menuitem"
          tabindex="-1"
          aria-label={copy.useSignature(i + 1)}
          onclick={() => {
            const stale = watchDocument();
            choose(() => void placeRememberedSignature(thumb.sig, stale));
          }}
        >
          <span class="thumb" aria-hidden="true">
            {#if thumb.sig.kind === 'ink'}
              <svg viewBox="0 0 {100 * thumb.sig.aspect} 100" style:aspect-ratio={thumb.sig.aspect}>
                <path d={thumbPath(thumb.sig)} fill={INK_COLOURS[0]} />
              </svg>
            {:else if thumb.url}
              <img src={thumb.url} alt="" style:aspect-ratio={thumb.sig.aspect} />
            {/if}
          </span>
        </button>
        <button
          type="button"
          class="forget"
          tabindex="-1"
          aria-label={copy.forgetSignature(i + 1)}
          title={copy.forgetSignature(i + 1)}
          onclick={() => void forget(thumb.sig.id)}
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
            <path d="M7 7l10 10M17 7 7 17" />
          </svg>
        </button>
      </div>
    {/each}
    {#each entries as entry (entry.key)}
      <button type="button" class="item" role="menuitem" tabindex="-1" onclick={() => choose(entry.run)}>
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

  .icon[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  .icon :global(path),
  .icon :global(rect),
  .icon :global(circle) {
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
    padding: 0 0.75rem;
    border: none;
    border-radius: 8px;
    background: transparent;
    font-size: 1rem;
    line-height: 1.2;
    text-align: left;
    white-space: nowrap;
  }

  .row {
    display: flex;
    align-items: stretch;
    gap: 0.25rem;
  }

  .row .item {
    flex: 1;
    min-width: 0;
  }

  /* A signature's thumbnail: on paper, as it will be placed. */
  .thumb {
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    height: 32px;
    padding: 2px 8px;
    border-radius: 6px;
    background: var(--page);
    border: 1px solid var(--border);
  }

  .thumb svg,
  .thumb img {
    display: block;
    height: 100%;
    width: auto;
    max-width: 140px;
    object-fit: contain;
  }

  .forget {
    flex: none;
    width: 44px;
    min-height: 44px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
  }

  .forget :global(path) {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
  }

  .forget:hover,
  .forget:focus {
    background: color-mix(in srgb, var(--text) 8%, transparent);
    color: var(--text);
    outline: none;
  }

  .forget:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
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
