<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';

  type Props = {
    message: string;
    ondismiss: () => void;
  };

  let { message, ondismiss }: Props = $props();
</script>

<div class="notice" role="status">
  <p>{message}</p>
  <button type="button" aria-label={copy.dismiss} title={copy.dismiss} onclick={() => ondismiss()}>
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
    </svg>
  </button>
</div>

<style>
  .notice {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 0 0 1rem;
    border: 1px solid var(--border);
    border-left: 4px solid var(--accent);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
  }

  p {
    flex: 1;
    margin: 0.5rem 0;
  }

  button {
    flex: none;
    width: 44px;
    height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
</style>
