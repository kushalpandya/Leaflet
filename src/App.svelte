<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { session } from './app/session.svelte';
  import { onDropFile, onLaunchFile, pickFile, PDF_ACCEPT } from './files/open';
  import Landing from './landing/Landing.svelte';
  import { isOpenShortcut } from './landing/shortcut';
  import Notice from './ui/Notice.svelte';
  import PasswordDialog from './ui/PasswordDialog.svelte';
  import PwaStatus from './ui/PwaStatus.svelte';
  import Toolbar from './ui/Toolbar.svelte';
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
    <main class="content">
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
    </main>
    <div class="bar">
      <Toolbar
        onopen={open}
        onsave={() => void session.save()}
        canSave
        saving={session.saving}
        canZoom
        bind:zoom
        onfit={() => viewer?.fitWidth()}
      />
    </div>
  {:else}
    <!-- No document: the landing page. A file waiting for its password keeps it behind the dialog. -->
    <Landing
      error={current.kind === 'error' ? current.message : undefined}
      {dragging}
      busy={current.kind === 'loading'}
      onopen={open}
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
  /* An open document fills the window: pages scroll inside the viewer, the toolbar stays put. */
  .app.viewing {
    display: flex;
    flex-direction: column;
    height: 100dvh;
  }

  /* Small screens: content first, toolbar as a bottom bar. */
  .content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding-top: env(safe-area-inset-top);
  }

  .pwa-slot {
    order: 1;
  }

  .bar {
    order: 2;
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

  .viewer {
    flex: 1;
    min-height: 0;
  }

  /* Wide screens: toolbar on top, which clears the status bar itself. */
  @media (min-width: 768px) {
    .bar {
      order: -1;
    }

    .content {
      padding-top: 0;
    }
  }
</style>
