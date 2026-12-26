<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from './app/copy';
  import Toolbar from './ui/Toolbar.svelte';
</script>

<div class="app">
  <main class="content">
    <section class="empty">
      <h1>{copy.emptyTitle}</h1>
      <p>{copy.emptyBody}</p>
    </section>
  </main>
  <div class="bar">
    <Toolbar />
  </div>
</div>

<style>
  :global(:root) {
    --bg: #f6f6f4;
    --surface: #ffffff;
    --border: #d9d9d4;
    --text: #1d1d1b;
    --muted: #5c5c57;
    --accent: #2f6b3a;
    --accent-text: #2f6b3a;
    --on-accent: #ffffff;
    color-scheme: light dark;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root) {
      --bg: #161615;
      --surface: #222220;
      --border: #3a3a37;
      --text: #ececea;
      --muted: #a8a8a3;
      --accent: #4c9a5a;
      --accent-text: #8fd19b;
      --on-accent: #0d1a0f;
    }
  }

  :global(html, body) {
    margin: 0;
    height: 100%;
  }

  :global(body) {
    background: var(--bg);
    color: var(--text);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    -webkit-text-size-adjust: 100%;
  }

  :global(#app) {
    height: 100%;
  }

  /* Small screens: content first, toolbar as a bottom bar. */
  .app {
    display: flex;
    flex-direction: column;
    height: 100dvh;
  }

  .content {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1.5rem;
    padding-left: calc(1.5rem + env(safe-area-inset-left));
    padding-right: calc(1.5rem + env(safe-area-inset-right));
  }

  /* Small screens: content is on top, so clear the status bar. */
  @media (max-width: 767.98px) {
    .content {
      padding-top: calc(1.5rem + env(safe-area-inset-top));
    }
  }

  .empty {
    max-width: 32rem;
    text-align: center;
  }

  .empty h1 {
    font-size: 1.5rem;
    margin: 0 0 0.5rem;
  }

  .empty p {
    margin: 0;
    color: var(--muted);
  }

  /* Wide screens: toolbar on top. */
  @media (min-width: 768px) {
    .bar {
      order: -1;
    }
  }
</style>
