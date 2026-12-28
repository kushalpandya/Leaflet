<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';

  type Props = {
    message: string;
    /** Without it the notice can't be dismissed (it stays while what it says is so). */
    ondismiss?: () => void;
    /** A button that does something about the notice. `busy` while it is doing it. */
    action?: { label: string; onclick: () => void; busy?: boolean };
    /** Announced at once (`role="alert"`) instead of politely (`role="status"`): something is stuck. */
    urgent?: boolean;
  };

  let { message, ondismiss, action, urgent = false }: Props = $props();
</script>

<div class="notice" role={urgent ? 'alert' : 'status'}>
  <p>{message}</p>
  {#if action}
    <button
      type="button"
      class="action"
      aria-disabled={action.busy === true}
      aria-busy={action.busy === true}
      onclick={() => !action.busy && action.onclick()}
    >
      {action.label}
    </button>
  {/if}
  {#if ondismiss}
    <button type="button" class="dismiss" aria-label={copy.dismiss} title={copy.dismiss} onclick={() => ondismiss()}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
      </svg>
    </button>
  {/if}
</div>

<style>
  .notice {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 0.5rem;
    padding: 0 0 0 1rem;
    border: 1px solid var(--border);
    border-left: 4px solid var(--accent);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
  }

  p {
    flex: 1 1 12rem;
    margin: 0.5rem 0;
  }

  button {
    flex: none;
    min-height: 44px;
    border: none;
    background: transparent;
    cursor: pointer;
    font: inherit;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }

  .action {
    padding: 0 1rem;
    color: var(--text);
    font-weight: 600;
  }

  .action[aria-disabled='true'] {
    color: var(--muted);
    cursor: progress;
  }

  .dismiss {
    width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--muted);
  }
</style>
