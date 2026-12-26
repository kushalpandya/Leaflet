<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from './app/copy';
  import { onMount, tick } from 'svelte';
  import { startRouter } from './app/router';
  import { session } from './app/session.svelte';
  import { onDropFile, onLaunchFile, pickFile, PDF_ACCEPT } from './files/open';
  import Landing from './landing/Landing.svelte';
  import { isOpenShortcut } from './landing/shortcut';
  import EditorBar from './ui/EditorBar.svelte';
  import Notice from './ui/Notice.svelte';
  import PasswordDialog from './ui/PasswordDialog.svelte';
  import PwaStatus from './ui/PwaStatus.svelte';
  import Viewer from './viewer/Viewer.svelte';

  let root = $state<HTMLDivElement | null>(null);
  let viewer = $state<ReturnType<typeof Viewer> | null>(null);
  let zoom = $state(1);
  let dragging = $state(false);
  /** Height of the floating PWA messages on the landing page; 0 when there are none. */
  let floatHeight = $state(0);

  const current = $derived(session.state);
  const viewing = $derived(current.kind === 'ready' && session.engine !== null);
  const notices = $derived(session.notices());

  let fileInput = $state<HTMLInputElement | null>(null);

  async function open() {
    let picked;
    try {
      picked = await pickFile();
    } catch {
      // The system picker failed for a reason other than cancelling (blocked, or not allowed here).
      fileInput?.click();
      return;
    }
    if (picked) await session.openFile(picked.file, picked.handle);
  }

  // The always-present file input: the fallback picker writes here too, and it is what automation uses.
  function inputChanged(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (file) void session.openFile(file);
  }

  // Cmd+O or Ctrl+O opens Leaflet's picker instead of the browser's own Open dialog.
  function keydown(event: KeyboardEvent) {
    if (!isOpenShortcut(event, navigator.platform)) return;
    event.preventDefault();
    // The password dialog is modal, so finish or cancel it first; and let an opening file finish.
    if (current.kind !== 'password' && current.kind !== 'loading' && !event.repeat) void open();
  }

  // Back to the landing page, with focus on the way to open another file. The document stays
  // remembered, and the engine frees it in the background.
  async function leave() {
    session.leave();
    await tick();
    document.querySelector<HTMLElement>('.landing .drop button')?.focus();
  }

  // The address names the document to show: on load, and on Back and Forward.
  onMount(() => startRouter());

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

<svelte:window onkeydown={keydown} />

<div class={['app', { viewing }]} style:--float-space="{viewing ? 0 : floatHeight}px" bind:this={root}>
  {#if current.kind === 'ready' && session.engine}
    <EditorBar
      name={current.name}
      saving={session.saving}
      bind:zoom
      onsave={() => void session.save()}
      onfit={() => viewer?.fitWidth()}
      onclose={() => void leave()}
    />
    <main class="content">
      {#if notices.length > 0}
        <div class="notices">
          {#each notices as notice (notice)}
            <Notice message={notice} ondismiss={() => session.dismissNotice(notice)} />
          {/each}
        </div>
      {/if}
      <div class="workspace">
        <div class="viewer">
          <Viewer
            bind:this={viewer}
            bind:zoom
            engine={session.engine}
            pages={current.info.pages}
            docId={current.docId}
            initialPage={current.initialPage}
            initialZoom={current.initialZoom}
            onpagechange={(index) => session.pageChanged(index)}
            onzoomchange={(z) => session.zoomChanged(z)}
          />
        </div>
        <!-- Stage 2: the properties panel for the selection goes here, as an <aside> right of the viewer. -->
      </div>
    </main>
    {#if dragging}
      <div class="drop-overlay" aria-hidden="true"><span class="drop-label">{copy.dropActive}</span></div>
    {/if}
  {:else}
    <!-- No document: the landing page. A file waiting for its password keeps it behind the dialog. -->
    <Landing
      error={current.kind === 'error' ? current.message : undefined}
      {dragging}
      busy={current.kind === 'loading'}
      onopen={open}
      onopenrecent={(id, page) => void session.openFromList(id, page)}
    />
  {/if}
  <div class={['pwa-slot', { floating: !viewing }]} bind:clientHeight={floatHeight}><PwaStatus /></div>
  <input class="file-input" type="file" accept={PDF_ACCEPT} hidden onchange={inputChanged} bind:this={fileInput} />
  {#if current.kind === 'password'}
    <PasswordDialog
      wrong={current.wrong}
      onsubmit={(password) => session.submitPassword(password)}
      oncancel={() => session.cancelPassword()}
    />
  {/if}
</div>

<style>
  /* An open document fills the window: pages scroll inside the viewer, the bars stay put. */
  .app.viewing {
    --editor-bottom-bar: 3.5rem;
    display: flex;
    flex-direction: column;
    height: 100dvh;
    box-sizing: border-box;
    /* Narrow screens: room for the editor's tool bar, fixed to the bottom of the window. */
    padding-bottom: calc(var(--editor-bottom-bar) + env(safe-area-inset-bottom));
  }

  .content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* The landing page scrolls as a whole, so PWA messages float over its bottom edge. */
  .pwa-slot.floating {
    position: fixed;
    left: 0;
    right: 0;
    bottom: env(safe-area-inset-bottom);
    z-index: 5;
    max-width: 32rem;
    margin: 0 auto;
  }

  .notices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.5rem + env(safe-area-inset-right));
  }

  .workspace {
    flex: 1;
    min-height: 0;
    display: flex;
  }

  .viewer {
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  /* A file dragged over an open document replaces it on drop. */
  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    background: rgb(var(--shadow) / 0.12);
  }

  .drop-overlay::before {
    content: '';
    position: absolute;
    inset: calc(0.75rem + env(safe-area-inset-top)) calc(0.75rem + env(safe-area-inset-right))
      calc(0.75rem + env(safe-area-inset-bottom)) calc(0.75rem + env(safe-area-inset-left));
    border: 3px dashed var(--accent);
    border-radius: 18px;
  }

  .drop-label {
    padding: 0.75rem 1.5rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    font-size: 1.125rem;
    box-shadow: 0 8px 24px rgb(var(--shadow) / 0.2);
  }

  @media (prefers-reduced-motion: no-preference) {
    .drop-overlay {
      animation: fade-in 120ms ease-out;
    }
  }

  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }

  /* Wide screens: one bar across the top and nothing at the bottom. */
  @media (min-width: 768px) {
    .app.viewing {
      padding-bottom: env(safe-area-inset-bottom);
    }
  }
</style>
