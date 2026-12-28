<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { registerSW } from 'virtual:pwa-register';
  import copy from '../app/copy';
  import { INSTALL_HINT_KEY, shouldShowInstallHint } from '../app/install';
  import { session } from '../app/session.svelte';
  import { isTouchApple } from '../files/save';

  /** How long the offline-ready message stays up. */
  const OFFLINE_READY_MS = 4000;

  let offlineReady = $state(false);
  let updateWaiting = $state(false);
  let installHint = $state(false);
  /** A new version took over (another tab chose Reload) while this tab had unsaved edits. */
  let reloadPending = $state(false);
  let updateSW: ((reload?: boolean) => Promise<void>) | null = null;

  function readDismissed(): boolean {
    try {
      return localStorage.getItem(INSTALL_HINT_KEY) === 'true';
    } catch {
      return false; // Storage can be blocked; the hint then shows each visit.
    }
  }

  function dismissInstallHint() {
    installHint = false;
    try {
      localStorage.setItem(INSTALL_HINT_KEY, 'true');
    } catch {
      // Not remembered, but dismissed for this visit.
    }
  }

  /** Reload was pressed and the edits are being stored. */
  let reloading = $state(false);
  /** This tab's Reload asked the waiting version to take over: when it does, reload. */
  let requested = false;

  /** Reloads once the edits are stored; false (and no reload) when they can't be kept. */
  async function reloadKeepingEdits(): Promise<boolean> {
    if (!(await session.prepareForUpdate())) return false;
    location.reload();
    return true;
  }

  async function reload() {
    // Unsaved edits come back after a reload once they are stored, so Reload stores them first. Edits
    // that can't be stored (a password document, storage full or failing) would be lost: the button is
    // disabled then, and saving the document enables it.
    if (reloading || session.unsafeToLeave) return;
    reloading = true;
    try {
      if (reloadPending) {
        if (await reloadKeepingEdits()) return;
      } else if (await session.prepareForUpdate()) {
        // This only hands control to the waiting version; onNeedReload then reloads, since this tab
        // asked. Pressing again meanwhile just asks again.
        requested = true;
        await updateSW?.(true);
      }
    } catch {
      // Storing or the hand-over failed: Reload can be pressed again.
    }
    reloading = false;
  }

  $effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    updateSW = registerSW({
      onOfflineReady() {
        offlineReady = true;
        clearTimeout(timer);
        timer = setTimeout(() => (offlineReady = false), OFFLINE_READY_MS);
      },
      onNeedRefresh() {
        updateWaiting = true;
      },
      // The new version is in control. When this tab's Reload asked for it, reload (storing the edits
      // again, as typing may have gone on). Otherwise another tab chose Reload: a tab with unsaved
      // edits doesn't reload under the user, it waits for them, as an update does.
      onNeedReload() {
        if (requested) {
          requested = false;
          void reloadKeepingEdits()
            .catch(() => false)
            .then((done) => {
              // The edits can't be kept now: the prompt stays, with Reload reloading the page.
              if (!done) reloadPending = true;
            });
          return;
        }
        if (session.dirty) {
          reloadPending = true;
          updateWaiting = true;
        } else {
          location.reload();
        }
      },
    });
    installHint = shouldShowInstallHint({
      isTouchApple: isTouchApple(),
      standalone: (navigator as Navigator & { standalone?: boolean }).standalone,
      userAgent: navigator.userAgent,
      dismissed: readDismissed(),
    });
    return () => clearTimeout(timer);
  });
</script>

{#if offlineReady || updateWaiting || installHint || session.needsReload}
  <div class="pwa">
    {#if session.needsReload}
      <!-- Storage moved on to a newer version: this tab can't store edits until it reloads. -->
      <div class="message" role="alert">
        <p>{copy.reloadToKeepSaving}</p>
        <button type="button" class="action" onclick={() => session.reloadForUpdate()}>{copy.reload}</button>
      </div>
    {:else if updateWaiting}
      <div class="message" role="status">
        <p>{session.unsafeToLeave ? copy.updateSaveFirst : copy.updateAvailable}</p>
        <button type="button" class="action" disabled={session.unsafeToLeave || reloading} onclick={reload}>{copy.updateReload}</button>
      </div>
    {:else if offlineReady}
      <div class="message" role="status">
        <p>{copy.offlineReady}</p>
      </div>
    {/if}
    {#if installHint}
      <div class="message" role="note">
        <p>{copy.installHintIos}</p>
        <button
          type="button"
          class="icon"
          aria-label={copy.dismiss}
          title={copy.dismiss}
          onclick={dismissInstallHint}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
          </svg>
        </button>
      </div>
    {/if}
  </div>
{/if}

<style>
  .pwa {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.5rem + env(safe-area-inset-right));
  }

  .message {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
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
    min-width: 44px;
    min-height: 44px;
    border: none;
    background: transparent;
    cursor: pointer;
    font: inherit;
  }

  .action {
    padding: 0 1rem;
    color: var(--text);
    font-weight: 600;
  }

  .action:disabled {
    color: var(--muted);
    cursor: not-allowed;
  }

  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--muted);
  }
</style>
