<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { ZOOM_MAX, ZOOM_MIN, zoomInStep, zoomOutStep } from '../viewer/layout';

  type Props = {
    onopen?: () => void;
    onsave?: () => void;
    /** Save is available whenever a document is ready, even with no edits. */
    canSave?: boolean;
    /** A save is in progress; Save stays disabled so it can't run twice. */
    saving?: boolean;
    /** Zoom controls show only while a document is open. */
    canZoom?: boolean;
    zoom?: number;
    onfit?: () => void;
  };

  let { onopen, onsave, canSave = false, saving = false, canZoom = false, zoom = $bindable(1), onfit }: Props = $props();

  const SOURCE_URL = 'https://github.com/kushalpandya/Leaflet';

  // Gestures can leave the zoom between steps, so round for display.
  const percent = $derived(`${Math.round(zoom * 100)}%`);
</script>

<nav class="toolbar" aria-label={copy.toolbarLabel}>
  <div class="actions">
    <button type="button" class="primary" onclick={() => onopen?.()}>{copy.openButton}</button>
    <button type="button" disabled={!canSave || saving} aria-busy={saving} onclick={() => onsave?.()}>
      {copy.saveButton}
    </button>
  </div>
  {#if canZoom}
    <div class="zoom" role="group" aria-label={copy.zoomLevel}>
      <button
        type="button"
        class="icon"
        aria-label={copy.zoomOut}
        title={copy.zoomOut}
        disabled={zoom <= ZOOM_MIN + 1e-6}
        onclick={() => (zoom = zoomOutStep(zoom))}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M3 8h10" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        </svg>
      </button>
      <output class="percent" aria-live="polite">{percent}</output>
      <button
        type="button"
        class="icon"
        aria-label={copy.zoomIn}
        title={copy.zoomIn}
        disabled={zoom >= ZOOM_MAX - 1e-6}
        onclick={() => (zoom = zoomInStep(zoom))}
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M3 8h10M8 3v10" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        </svg>
      </button>
      <button type="button" class="icon" aria-label={copy.zoomFit} title={copy.zoomFit} onclick={() => onfit?.()}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path
            d="M1.5 8h13M1.5 8l3-3M1.5 8l3 3M14.5 8l-3-3M14.5 8l-3 3"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            fill="none"
          />
        </svg>
      </button>
    </div>
  {/if}
  <a class="source" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{copy.sourceLink}</a>
</nav>

<style>
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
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

  .zoom {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }

  button.icon {
    padding: 0;
  }

  .percent {
    min-width: 3.5rem;
    text-align: center;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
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
