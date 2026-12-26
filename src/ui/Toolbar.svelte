<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';

  const SOURCE_URL = 'https://github.com/kushalpandya/Leaflet';
</script>

<nav class="toolbar" aria-label="Toolbar">
  <div class="actions">
    <button type="button" class="primary">{copy.openButton}</button>
    <button type="button" disabled>{copy.saveButton}</button>
  </div>
  <a class="source" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{copy.sourceLink}</a>
</nav>

<style>
  .toolbar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    /* viewport-fit=cover: keep controls clear of the notch, corners and home indicator. */
    padding-top: 0.25rem;
    padding-bottom: calc(0.25rem + env(safe-area-inset-bottom));
    padding-left: calc(0.75rem + env(safe-area-inset-left));
    padding-right: calc(0.75rem + env(safe-area-inset-right));
    background: var(--surface);
    border-top: 1px solid var(--border);
  }

  .actions {
    display: flex;
    gap: 0.5rem;
    flex: 1;
  }

  button,
  .source {
    min-width: 44px;
    min-height: 44px;
    padding: 0 1rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    font: inherit;
  }

  button {
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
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

  .source {
    color: var(--accent-text);
  }

  @media (min-width: 768px) {
    .toolbar {
      /* Top bar: clear the status bar when installed standalone. */
      padding-top: calc(0.25rem + env(safe-area-inset-top));
      padding-bottom: 0.25rem;
      padding-left: calc(1rem + env(safe-area-inset-left));
      padding-right: calc(1rem + env(safe-area-inset-right));
      border-top: none;
      border-bottom: 1px solid var(--border);
    }
  }
</style>
