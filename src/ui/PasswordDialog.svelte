<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import Notice from './Notice.svelte';

  type Props = {
    /** The last password tried was wrong. */
    wrong: boolean;
    /** The engine checking the password has stopped answering: say so, and offer a restart (the page behind is inert). */
    stalled?: boolean;
    onrestart?: () => void;
    onsubmit: (password: string) => Promise<void>;
    oncancel: () => void;
  };

  let { wrong, stalled = false, onrestart, onsubmit, oncancel }: Props = $props();

  let dialog = $state<HTMLDialogElement | null>(null);
  let input = $state<HTMLInputElement | null>(null);
  let password = $state('');
  let busy = $state(false);
  /** Bumped per attempt, so a repeated wrong password still re-announces the message. The message hides while checking. */
  let attempt = $state(0);

  /** The component is going away and closes the dialog itself: that close is nobody's cancel. */
  let leaving = false;

  $effect(() => {
    const d = dialog;
    if (!d) return;
    leaving = false;
    if (!d.open) d.showModal();
    input?.focus();
    return () => {
      leaving = true;
      if (d.open) d.close();
    };
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    const tried = password;
    try {
      await onsubmit(tried);
    } finally {
      busy = false;
      attempt++;
      input?.focus();
      // Select the rejected password so typing replaces it, unless the user already changed it.
      if (password === tried) input?.select();
    }
  }

  function cancel(event: Event) {
    // Escape: leave the file rather than leave a closed dialog behind.
    event.preventDefault();
    oncancel();
  }

  // Chrome's close watcher can close the dialog (Escape, a back gesture) without a `cancel` event first.
  // A dialog that closes while it is still wanted is a cancel, the same as Escape.
  function closed() {
    if (!leaving) oncancel();
  }

  // showModal makes the rest of the page inert; this also keeps Tab cycling inside the dialog.
  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Tab' || !dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>('input, button:not([disabled])')];
    if (focusable.length === 0) return;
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
  aria-labelledby="password-title"
  aria-describedby="password-body"
  oncancel={cancel}
  onclose={closed}
  onkeydown={keydown}
>
  <form onsubmit={submit}>
    <h2 id="password-title">{copy.passwordTitle}</h2>
    <p id="password-body">{copy.passwordBody}</p>
    <label for="password-input">{copy.passwordLabel}</label>
    <input
      id="password-input"
      bind:this={input}
      bind:value={password}
      type="password"
      autocomplete="off"
      aria-invalid={wrong && !busy ? 'true' : undefined}
      aria-describedby={wrong && !busy ? 'password-wrong' : undefined}
    />
    {#if wrong && !busy}
      {#key attempt}
        <p id="password-wrong" class="wrong" role="alert">{copy.passwordWrong}</p>
      {/key}
    {/if}
    {#if stalled}
      <div class="stalled">
        <Notice urgent message={copy.engineStalled} action={{ label: copy.engineRestart, onclick: () => onrestart?.() }} />
      </div>
    {/if}
    <div class="buttons">
      <button type="button" onclick={() => oncancel()}>{copy.passwordCancel}</button>
      <button type="submit" class="primary" disabled={busy}>{copy.passwordSubmit}</button>
    </div>
  </form>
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
  }

  dialog::backdrop {
    background: rgba(0, 0, 0, 0.4);
  }

  .stalled {
    margin: 0 0 1rem;
  }

  h2 {
    font-size: 1.25rem;
    margin: 0 0 0.5rem;
  }

  p {
    margin: 0 0 1rem;
    color: var(--muted);
  }

  label {
    display: block;
    font-weight: 600;
    margin-bottom: 0.25rem;
  }

  input {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    padding: 0 0.75rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    /* 16px stops iOS zooming in on focus. */
    font: inherit;
    font-size: 16px;
  }

  .wrong {
    margin: 0.5rem 0 0;
    color: var(--danger);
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
  }

  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
