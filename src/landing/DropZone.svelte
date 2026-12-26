<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import PageIllustration from './PageIllustration.svelte';
  import { isApple, shortcutLabel } from './shortcut';

  type Props = {
    /** A file is being dragged over the window. */
    active: boolean;
    /** A file is opening. */
    busy?: boolean;
    onopen: () => void;
  };

  let { active, busy = false, onopen }: Props = $props();

  const uid = $props.id();
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform;
  const shortcut = shortcutLabel(platform);
  const keys = isApple(platform) ? 'Meta+O' : 'Control+O';
  const title = $derived(busy ? copy.opening : active ? copy.dropActive : copy.dropTitle);
</script>

<!-- The whole illustrated page is one button: click, tap, Enter or Space opens the picker. -->
<button
  type="button"
  class={['zone', { active, busy }]}
  aria-label={copy.openButton}
  aria-describedby="{uid}-title"
  aria-keyshortcuts={keys}
  aria-busy={busy}
  aria-disabled={busy}
  onclick={() => {
    // Opening already; a second picker would race the file on its way in.
    if (!busy) onopen();
  }}
>
  <PageIllustration {active} />
  <span class="over">
    <span class={['title', { 'touch-hidden': !busy }]} id="{uid}-title">{title}</span>
    <span class="pill" aria-hidden="true">
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
        <path
          d="M5 3.5h6.5L15 7v9.5H5Z M11.5 3.5V7H15 M10 9.5v5 M7.75 12.25 10 14.5l2.25-2.25"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      {copy.openButton}
    </span>
    <span class="shortcut" aria-hidden="true">{shortcut}</span>
  </span>
</button>

<style>
  .zone {
    position: relative;
    display: block;
    width: 100%;
    max-width: 420px;
    margin: 0 auto;
    padding: 0;
    border: 0;
    border-radius: 20px;
    background: none;
    color: var(--on-page);
    font: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .zone:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }

  /* Matches the page's box in the 300x200 illustration, so the text sits on the paper. */
  .over {
    position: absolute;
    top: 6%;
    right: 12.67%;
    bottom: 5%;
    left: 10.67%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    padding: 1.25rem 1rem 0.5rem;
    transition: transform 180ms ease-out;
  }

  .active .over {
    transform: translateY(-6px);
  }

  .title {
    font-size: 1.0625rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--on-page);
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 44px;
    padding: 0 1.375rem;
    border-radius: 999px;
    background: var(--on-page);
    color: var(--page);
    font-weight: 600;
    white-space: nowrap;
    box-shadow: 0 6px 14px rgb(var(--shadow) / 0.18);
    transition:
      background-color 150ms ease-out,
      transform 150ms ease-out;
  }

  .zone:hover .pill,
  .active .pill {
    background: var(--accent);
    color: var(--on-accent);
  }

  .zone:active .pill {
    transform: scale(0.98);
  }

  .shortcut {
    font-size: 0.8125rem;
    color: var(--on-page-muted);
  }

  .busy {
    cursor: progress;
  }

  .busy .pill {
    opacity: 0.6;
  }

  /* Small touch screens: no drag and drop and no keyboard shortcut there, so Open PDF is the whole message. */
  @media (max-width: 767.98px) {
    .shortcut {
      display: none;
    }

    .pill {
      min-height: 48px;
      padding: 0 1.75rem;
      font-size: 1.0625rem;
    }
  }

  @media (hover: none) {
    .touch-hidden {
      display: none;
    }

    .shortcut {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .over,
    .pill {
      transition: none;
    }

    .active .over,
    .zone:active .pill {
      transform: none;
    }
  }
</style>
