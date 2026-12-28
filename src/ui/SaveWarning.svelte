<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';

  type Props = {
    /** How many items you added the boxes cut (0: the sentence about them is left out). */
    cut: number;
    /** Save was pressed: called from that click, so the save starts within the gesture. */
    onconfirm: () => void;
    /** Cancel, Escape or a press outside the dialog: nothing is saved. */
    oncancel: () => void;
  };

  let { cut, onconfirm, oncancel }: Props = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let cancelButton = $state<HTMLButtonElement | null>(null);

  $effect(() => {
    const d = dialog;
    if (!d) return;
    if (!d.open) d.showModal();
    // The safe choice has focus first.
    cancelButton?.focus();
    return () => {
      if (d.open) d.close();
    };
  });

  function cancel(event: Event) {
    // Escape: close through the app, rather than leave a closed dialog behind.
    event.preventDefault();
    oncancel();
  }

  // The dialog fills its own box; a press that lands on the dialog element outside that box is the backdrop's.
  function backdrop(event: MouseEvent) {
    if (!dialog || event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
    if (!inside) oncancel();
  }

  function keydown(event: KeyboardEvent) {
    // Nothing typed here reaches the page's shortcuts (Delete, R, T, undo).
    event.stopPropagation();
    // Some browsers take Backspace for Back, which would leave the document behind the dialog.
    if (event.key === 'Backspace') event.preventDefault();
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

<dialog
  bind:this={dialog}
  aria-labelledby="save-warning-title"
  aria-describedby="save-warning-text"
  oncancel={cancel}
  onclick={backdrop}
  onkeydown={keydown}
>
  <h2 id="save-warning-title">{copy.saveWarningTitle}</h2>
  <div id="save-warning-text">
    <p>{copy.saveWarningBody}</p>
    {#if cut > 0}<p>{copy.saveWarningCut(cut)}</p>{/if}
  </div>
  <div class="buttons">
    <button type="button" bind:this={cancelButton} onclick={() => oncancel()}>{copy.saveWarningCancel}</button>
    <button type="button" class="primary" onclick={() => onconfirm()}>{copy.saveWarningSave}</button>
  </div>
</dialog>

<style>
  dialog {
    width: min(28rem, calc(100vw - 2rem));
    box-sizing: border-box;
    padding: 1.5rem;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    overscroll-behavior: contain;
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.4);
  }

  h2 {
    font-size: 1.25rem;
    margin: 0 0 0.5rem;
  }

  p {
    margin: 0 0 0.75rem;
    color: var(--muted);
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
