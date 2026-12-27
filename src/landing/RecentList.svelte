<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import copy from '../app/copy';
  import { session } from '../app/session.svelte';
  import { getThumbnail, listRecents, type RecentListing } from '../recents/store';
  import { relativeTime } from '../recents/time';

  type Props = {
    /** Opens a remembered document at its 1-based `page`. */
    onopen: (id: string, page: number) => void;
    /** The list went away because the last entry was removed: focus belongs somewhere else now. */
    onempty?: () => void;
    /** A file is opening: nothing in the list can be chosen or removed until it is done. */
    disabled?: boolean;
  };

  let { onopen, onempty, disabled = false }: Props = $props();

  let entries = $state<RecentListing[]>([]);
  /** Object URLs of the loaded thumbnails, by document id. */
  let thumbnails = $state<Record<string, string>>({});
  /** Ticks every minute so "Opened 5 minutes ago" stays true while the page is open. */
  let now = $state(Date.now());
  let list = $state<HTMLUListElement | null>(null);
  let loads = 0;
  let destroyed = false;

  async function refresh(): Promise<void> {
    const load = ++loads;
    const recents = await listRecents();
    if (destroyed || load !== loads) return;
    now = Date.now();
    entries = recents;
    const ids = new Set(recents.map((r) => r.id));
    for (const [id, url] of Object.entries(thumbnails)) {
      if (!ids.has(id)) forget(id, url);
    }
    for (const recent of recents) {
      if (!recent.hasThumbnail || thumbnails[recent.id]) continue;
      const blob = await getThumbnail(recent.id);
      if (!blob || destroyed || thumbnails[recent.id]) continue;
      thumbnails[recent.id] = URL.createObjectURL(blob);
    }
  }

  function forget(id: string, url: string): void {
    URL.revokeObjectURL(url);
    delete thumbnails[id];
  }

  async function remove(id: string): Promise<void> {
    const index = entries.findIndex((r) => r.id === id);
    if (entries[index]?.unsaved && !confirm(copy.confirmRemoveUnsaved)) return;
    entries = entries.filter((r) => r.id !== id);
    if (thumbnails[id]) forget(id, thumbnails[id]);
    await focusAfterRemoving(index);
    await session.removeRecent(id);
    await refresh();
  }

  async function clearAll(): Promise<void> {
    if (entries.some((r) => r.unsaved) && !confirm(copy.confirmClearUnsaved)) return;
    entries = [];
    for (const [id, url] of Object.entries(thumbnails)) forget(id, url);
    await focusAfterRemoving(0);
    await session.clearRecents();
    await refresh();
  }

  /** Focus moves to the entry that took the removed one's place, or the one before, or out of the list. */
  async function focusAfterRemoving(index: number): Promise<void> {
    await tick();
    if (entries.length === 0) {
      onempty?.();
      return;
    }
    const buttons = list?.querySelectorAll<HTMLButtonElement>('.open');
    buttons?.[Math.min(index, entries.length - 1)]?.focus();
  }

  onMount(() => {
    void (async () => {
      await refresh();
      // A document just left may still be writing its page or thumbnail: show those too.
      await session.settled();
      if (!destroyed) await refresh();
    })();
    const timer = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(timer);
  });

  onDestroy(() => {
    destroyed = true;
    for (const url of Object.values(thumbnails)) URL.revokeObjectURL(url);
  });
</script>

{#if entries.length > 0}
  <section class={['recent', { disabled }]} aria-labelledby="recent-title">
    <div class="head">
      <h2 id="recent-title">{copy.recentTitle}</h2>
      <button type="button" class="clear" {disabled} onclick={() => void clearAll()}>{copy.recentClear}</button>
    </div>
    <ul class={['list', `count-${Math.min(entries.length, 5)}`]} bind:this={list}>
      {#each entries as recent (recent.id)}
        <li class="entry">
          <button type="button" class="open" {disabled} onclick={() => onopen(recent.id, recent.page)}>
            <span class="tray">
              {#if thumbnails[recent.id]}
                <img class="sheet" src={thumbnails[recent.id]} alt="" />
              {:else}
                <span class={['sheet', 'blank', { locked: recent.locked }]} aria-hidden="true">
                  {#if recent.locked}
                    <svg viewBox="0 0 24 24" width="22" height="22" focusable="false">
                      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
                      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
                      <path d="M12 14.5v2" />
                    </svg>
                  {:else}
                    <span class="lines"></span>
                  {/if}
                </span>
              {/if}
            </span>
            <span class="text">
              <span class="name" title={recent.name}>{recent.name}</span>
              <span class="meta">{copy.recentOpened(relativeTime(recent.openedAt, now))}</span>
              {#if recent.locked}
                <span class="meta">{copy.recentLocked}</span>
              {:else if recent.pageCount !== null}
                <span class="meta">{copy.recentPages(recent.pageCount)}</span>
              {/if}
            </span>
          </button>
          <button type="button" class="remove" {disabled} aria-label={copy.recentRemove(recent.name)} onclick={() => void remove(recent.id)}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="M7 7l10 10M17 7 7 17" />
            </svg>
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .recent {
    max-width: 58.5rem;
    margin: 2.25rem auto 0;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.5rem;
  }

  h2 {
    margin: 0;
    font-size: 1.0625rem;
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  button {
    font: inherit;
    color: inherit;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .clear {
    min-height: 44px;
    margin-right: -0.75rem;
    padding: 0 0.75rem;
    border: 0;
    border-radius: 10px;
    background: none;
    font-size: 0.9375rem;
    color: var(--muted);
    cursor: pointer;
  }

  .clear:hover:not(:disabled) {
    color: var(--text);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }

  /* Phones: one quiet card holding a row per document. */
  .list {
    margin: 0;
    padding: 0;
    list-style: none;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
    overflow: hidden;
  }

  .entry {
    position: relative;
  }

  .entry + .entry {
    border-top: 1px solid var(--border);
  }

  .open {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    width: 100%;
    min-height: 44px;
    margin: 0;
    /* Room on the right for the remove button. */
    padding: 0.75rem 3.25rem 0.75rem 0.875rem;
    border: 0;
    border-radius: 0;
    background: none;
    text-align: left;
    cursor: pointer;
  }

  .open:focus-visible {
    outline-offset: -2px;
  }

  .open:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }

  .tray {
    display: grid;
    place-items: center;
    flex: none;
    width: 3rem;
    height: 3.5rem;
  }

  .sheet {
    display: block;
    max-width: 100%;
    max-height: 100%;
    border-radius: 2px;
    background: var(--page);
    box-shadow:
      0 1px 2px rgb(var(--shadow) / 0.14),
      0 4px 10px rgb(var(--shadow) / 0.12);
  }

  .blank {
    display: grid;
    place-items: center;
    box-sizing: border-box;
    width: 2.5rem;
    height: 3.25rem;
    background: var(--page);
  }

  .lines {
    width: 60%;
    height: 40%;
    background: repeating-linear-gradient(
      to bottom,
      color-mix(in srgb, var(--on-page-muted) 28%, transparent) 0 2px,
      transparent 2px 7px
    );
  }

  .locked svg {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* On paper the light accent is too faint; the roast ink stays readable in both schemes. */
  @media (prefers-color-scheme: dark) {
    .locked svg {
      stroke: var(--on-page-muted);
    }
  }

  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.35;
  }

  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }

  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.8125rem;
    color: var(--muted);
  }

  .remove {
    position: absolute;
    top: 50%;
    right: 0.375rem;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-top: -22px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }

  .remove svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }

  .remove:hover:not(:disabled) {
    color: var(--text);
    background: color-mix(in srgb, var(--text) 8%, transparent);
  }

  /*
   * Wider screens: paper cards in a grid of fixed columns, as many as fit (up to five), never more
   * than there are documents. The section is as wide as the grid, so the heading row lines up with
   * the cards. The breakpoints leave room for the landing page's gutters and a scrollbar.
   */
  @media (min-width: 640px) {
    .recent {
      width: fit-content;
    }

    .list {
      display: grid;
      grid-template-columns: repeat(3, 11rem);
      gap: 0.875rem;
      border: 0;
      border-radius: 0;
      background: none;
      overflow: visible;
    }

    .list.count-1 {
      grid-template-columns: 11rem;
    }

    .list.count-2 {
      grid-template-columns: repeat(2, 11rem);
    }

    .entry + .entry {
      border-top: 0;
    }

    .open {
      flex-direction: column;
      align-items: stretch;
      gap: 0;
      height: 100%;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
      overflow: hidden;
      transition:
        transform 150ms ease-out,
        box-shadow 150ms ease-out,
        border-color 150ms ease-out;
    }

    .open:focus-visible {
      outline-offset: 2px;
    }

    .open:hover:not(:disabled) {
      background: var(--surface);
      border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
      box-shadow: 0 8px 20px rgb(var(--shadow) / 0.1);
      transform: translateY(-2px);
    }

    .tray {
      width: auto;
      height: 8rem;
      padding: 0.875rem 0.875rem 0;
      background: color-mix(in srgb, var(--bg-deep) 55%, var(--surface));
      border-bottom: 1px solid var(--border);
      align-items: end;
      overflow: hidden;
    }

    /* The page stands in its tray, its foot tucked under the edge like a sheet in a folder. */
    .sheet {
      max-height: calc(100% + 0.5rem);
      margin-bottom: -0.5rem;
      border-radius: 3px 3px 0 0;
    }

    .blank {
      width: 5.25rem;
      height: 7rem;
      padding-bottom: 0.5rem;
    }

    .text {
      padding: 0.625rem 0.875rem 0.75rem;
    }

    .remove {
      top: 0.25rem;
      right: 0.25rem;
      margin-top: 0;
      background: color-mix(in srgb, var(--surface) 80%, transparent);
      backdrop-filter: blur(4px);
      -webkit-backdrop-filter: blur(4px);
    }

    .remove:hover:not(:disabled) {
      background: var(--surface);
    }

    /*
     * Mouse and trackpad screens show the remove button on the card that is pointed at or focused.
     * While hidden it can't be clicked by accident.
     */
    @media (hover: hover) and (pointer: fine) {
      .remove {
        opacity: 0;
        pointer-events: none;
        transition: opacity 120ms ease-out;
      }

      .entry:hover .remove,
      .entry:focus-within .remove {
        opacity: 1;
        pointer-events: auto;
      }
    }
  }

  @media (min-width: 830px) {
    .list.count-4,
    .list.count-5 {
      grid-template-columns: repeat(4, 11rem);
    }
  }

  @media (min-width: 1024px) {
    .list.count-5 {
      grid-template-columns: repeat(5, 11rem);
    }
  }

  /* While a file opens, the list waits. */
  .recent.disabled .list {
    opacity: 0.6;
  }

  .recent.disabled button {
    cursor: progress;
  }

  @media (prefers-reduced-motion: reduce) {
    .open,
    .remove {
      transition: none;
    }

    .open:hover {
      transform: none;
    }
  }
</style>
