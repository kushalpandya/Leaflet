<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from './app/copy';
  import { session } from './app/session.svelte';
  import { onDropFile, onLaunchFile, pickFile, PDF_ACCEPT } from './files/open';
  import Notice from './ui/Notice.svelte';
  import PasswordDialog from './ui/PasswordDialog.svelte';
  import PwaStatus from './ui/PwaStatus.svelte';
  import Toolbar from './ui/Toolbar.svelte';
  import Viewer from './viewer/Viewer.svelte';

  let root = $state<HTMLDivElement | null>(null);
  let viewer = $state<ReturnType<typeof Viewer> | null>(null);
  let zoom = $state(1);
  let dragging = $state(false);

  const current = $derived(session.state);
  const notices = $derived(session.notices());

  async function open() {
    const picked = await pickFile();
    if (picked) await session.openFile(picked.file, picked.handle);
  }

  // The always-present file input: the fallback picker writes here too, and it is what automation uses.
  function inputChanged(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (file) void session.openFile(file);
  }

  // A PDF opened with the installed app from the operating system.
  onLaunchFile((picked) => void session.openFile(picked.file, picked.handle));

  $effect(() => {
    if (!root) return;
    return onDropFile(
      root,
      (file) => void session.openFile(file),
      (over) => (dragging = over),
    );
  });
</script>

<div class="app" bind:this={root}>
  <main class={['content', { viewing: current.kind === 'ready' }]}>
    {#if current.kind === 'ready' && session.engine}
      {#if notices.length > 0}
        <div class="notices">
          {#each notices as notice (notice)}
            <Notice message={notice} ondismiss={() => session.dismissNotice(notice)} />
          {/each}
        </div>
      {/if}
      <div class="viewer">
        <Viewer bind:this={viewer} bind:zoom engine={session.engine} pages={current.info.pages} docId={current.docId} />
      </div>
    {:else if current.kind === 'loading'}
      <p class="status" role="status">{copy.opening}</p>
    {:else}
      <section class="empty">
        {#if current.kind === 'error'}
          <p class="error" role="alert">{current.message}</p>
        {/if}
        <h1>{copy.emptyTitle}</h1>
        <p>{copy.emptyBody}</p>
      </section>
    {/if}
  </main>
  <PwaStatus />
  <div class="bar">
    <Toolbar
      onopen={open}
      onsave={() => void session.save()}
      canSave={current.kind === 'ready'}
      saving={session.saving}
      canZoom={current.kind === 'ready'}
      bind:zoom
      onfit={() => viewer?.fitWidth()}
    />
  </div>
  <input class="file-input" type="file" accept={PDF_ACCEPT} hidden onchange={inputChanged} />
  {#if current.kind === 'password'}
    <PasswordDialog
      wrong={current.wrong}
      onsubmit={(password) => session.submitPassword(password)}
      oncancel={() => session.cancelPassword()}
    />
  {/if}
  {#if dragging}
    <div class="drop" aria-hidden="true"><p>{copy.dropHint}</p></div>
  {/if}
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

  .content.viewing {
    flex-direction: column;
    align-items: stretch;
    justify-content: flex-start;
    padding: 0;
  }

  .notices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.5rem + env(safe-area-inset-right));
  }

  .viewer {
    flex: 1;
    min-height: 0;
  }

  @media (max-width: 767.98px) {
    .content.viewing {
      padding-top: env(safe-area-inset-top);
    }
  }

  .status {
    color: var(--muted);
  }

  .empty .error {
    margin: 0 0 1.5rem;
    padding: 0.75rem 1rem;
    border: 1px solid var(--border);
    border-left: 4px solid #b3261e;
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    text-align: start;
  }

  .drop {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.45);
    pointer-events: none;
    z-index: 10;
  }

  .drop p {
    margin: 0;
    padding: 1.5rem 2rem;
    border: 2px dashed var(--accent);
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    font-size: 1.25rem;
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
