<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';

  type Props = {
    /** The name the file will be saved as: the dialog's title. */
    name: string;
    /** The built file, shown in the browser's own PDF viewer. */
    bytes: Uint8Array;
    /** Download was pressed: called from that click, so the file picker and permission prompts still have the gesture. */
    ondownload: () => void;
    /** Cancel or Escape: nothing is saved. */
    oncancel: () => void;
  };

  let { name, bytes, ondownload, oncancel }: Props = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let downloadButton = $state<HTMLButtonElement | null>(null);
  let url = $state<string | null>(null);
  /** The component is going away and closes the dialog itself: that close is nobody's cancel. */
  let leaving = false;

  // The frame's file: made when the dialog shows, revoked whenever it goes (Cancel, Escape, Download, leaving).
  $effect(() => {
    const made = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
    url = made;
    return () => {
      URL.revokeObjectURL(made);
      url = null;
    };
  });

  $effect(() => {
    const d = dialog;
    if (!d) return;
    leaving = false;
    if (!d.open) d.showModal();
    downloadButton?.focus();
    return () => {
      leaving = true;
      if (d.open) d.close();
    };
  });

  function cancel(event: Event) {
    // Escape: close through the app, rather than leave a closed dialog behind.
    event.preventDefault();
    oncancel();
  }

  // Chrome's close watcher can close the dialog (Escape, a back gesture) without a `cancel` event first.
  // A dialog that closes while it is still wanted is a cancel, the same as Escape.
  function closed() {
    if (!leaving) oncancel();
  }

  function keydown(event: KeyboardEvent) {
    // Nothing typed here reaches the page's shortcuts (Delete, R, T, undo).
    event.stopPropagation();
    // Some browsers take Backspace for Back, which would leave the document behind the dialog.
    if (event.key === 'Backspace') event.preventDefault();
    if (event.key !== 'Tab' || !dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>('iframe, button')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      // Firefox won't hand focus to a PDF frame from inside the key's own event.
      setTimeout(() => first.focus(), 0);
    }
  }
</script>

<dialog bind:this={dialog} class="save-preview" aria-labelledby="save-preview-title" oncancel={cancel} onclose={closed} onkeydown={keydown}>
  <h2 id="save-preview-title">{name}</h2>
  {#if url}<iframe title={copy.savePreviewFrame(name)} src={url}></iframe>{/if}
  <div class="buttons">
    <button type="button" onclick={() => oncancel()}>{copy.savePreviewCancel}</button>
    <button type="button" class="primary" bind:this={downloadButton} onclick={() => ondownload()}>{copy.savePreviewDownload}</button>
  </div>
</dialog>

<style>
  dialog {
    width: calc(100vw - 2rem);
    max-width: none;
    height: calc(100dvh - 2rem);
    max-height: none;
    box-sizing: border-box;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    overscroll-behavior: contain;
  }

  dialog[open] {
    display: flex;
    flex-direction: column;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.4);
  }

  h2 {
    font-size: 1.25rem;
    margin: 0 0 0.75rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  iframe {
    flex: 1;
    min-height: 0;
    width: 100%;
    border: 0;
    border-radius: 8px;
    background: var(--bg-deep);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.75rem;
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
