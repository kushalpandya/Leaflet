<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import type { PreparedImage } from './prepare';

  type Props = {
    /** The cleaned signature photo (a PNG with the paper transparent). */
    image: Pick<PreparedImage, 'bytes' | 'type'>;
    onuse: () => void;
    oncancel: () => void;
  };

  let { image, onuse, oncancel }: Props = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let url = $state('');

  $effect(() => {
    const d = dialog;
    if (!d) return;
    if (!d.open) d.showModal();
    return () => {
      if (d.open) d.close();
    };
  });

  // The picture's object URL lives as long as the dialog shows this image.
  $effect(() => {
    const u = URL.createObjectURL(new Blob([image.bytes.slice()], { type: image.type }));
    url = u;
    return () => URL.revokeObjectURL(u);
  });

  function cancel(event: Event) {
    event.preventDefault();
    oncancel();
  }

  function keydown(event: KeyboardEvent) {
    // Nothing typed here reaches the page's shortcuts (Delete, R, T, undo).
    event.stopPropagation();
    if (event.key !== 'Tab' || !dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
</script>

<dialog bind:this={dialog} aria-labelledby="preview-title" aria-modal="true" oncancel={cancel} onkeydown={keydown}>
  <h2 id="preview-title">{copy.previewTitle}</h2>
  <!-- On a checkerboard, so the clear paper shows as clear. -->
  <div class="checker">{#if url}<img src={url} alt={copy.previewTitle} />{/if}</div>
  <div class="buttons">
    <button type="button" onclick={() => oncancel()}>{copy.previewCancel}</button>
    <button type="button" class="primary" onclick={() => onuse()}>{copy.previewUse}</button>
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(28rem, calc(100vw - 2rem));
    padding: 1.25rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    overscroll-behavior: contain;
    touch-action: none;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.4);
  }

  h2 {
    margin: 0 0 0.75rem;
    font-size: 1.25rem;
  }

  .checker {
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-height: 8rem;
    padding: 0.75rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    /* Paper, like the page the signature goes on, in both schemes. */
    --tile: color-mix(in srgb, var(--on-page-muted) 22%, var(--page));
    background-color: var(--page);
    background-image:
      linear-gradient(45deg, var(--tile) 25%, transparent 25%, transparent 75%, var(--tile) 75%),
      linear-gradient(45deg, var(--tile) 25%, transparent 25%, transparent 75%, var(--tile) 75%);
    background-size: 16px 16px;
    background-position:
      0 0,
      8px 8px;
  }

  img {
    display: block;
    max-width: 100%;
    max-height: 40dvh;
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 1.25rem;
  }

  button {
    min-width: 44px;
    min-height: 44px;
    padding: 0 1rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
