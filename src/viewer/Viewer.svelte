<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import copy from '../app/copy';
  import type { EngineClient } from '../engine/client';
  import type { PageSize } from '../engine/types';
  import { isTouchApple } from '../files/save';
  import {
    CACHE_BYTES,
    anchorAt,
    anchorPoint,
    clampZoom,
    estimateBytes,
    fitBudget,
    fitWidthZoom,
    layoutPages,
    PAGE_GAP,
    nextRequests,
    pageScrollTop,
    placementPoint,
    renderLimits,
    topPage,
    visiblePages,
    type Anchor,
  } from './layout';
  import { Lru } from './lru';
  import PageCanvas from './PageCanvas.svelte';
  import { watchPixelRatio } from './pixelratio';

  type Props = {
    engine: EngineClient;
    pages: PageSize[];
    /** Changes whenever a different document is opened. Results for an older id are dropped. */
    docId: number;
    /** Current zoom (1 = 100%). Bindable so the toolbar can step it. */
    zoom?: number;
    /** The 0-based page to scroll to when a document is shown. */
    initialPage?: number;
    /** The zoom to show a document at, or null to fit its first page to the width. */
    initialZoom?: number | null;
    /** Called with the topmost page on screen (0-based) whenever it changes, once the document is placed. */
    onpagechange?: (index: number) => void;
    /** Called with the zoom once the document is placed and whenever it changes; null while it is the automatic fit. */
    onzoomchange?: (zoom: number | null) => void;
    /**
     * Called with where a new item belongs, whenever it changes: the centre, in page points, of the visible
     * part of the page most on screen (see placementPoint); null with no page on screen, and when the viewer goes.
     */
    onviewcentre?: (centre: { page: number; x: number; y: number } | null) => void;
    /** Drawn over each page: its 0-based index and CSS pixels per point. */
    overlay?: Snippet<[number, number]>;
  };

  let { engine, pages, docId, zoom = $bindable(1), initialPage = 0, initialZoom = null, onpagechange, onzoomchange, onviewcentre, overlay }: Props = $props();

  /** Rendered pages kept at once; also the most pages ever painted. CACHE_BYTES bounds them too. */
  const CACHE_SIZE = 8;
  /** Render requests outstanding at once, so fast scrolling can't build a backlog in the engine. */
  const MAX_IN_FLIGHT = 2;
  /** Default zoom never goes above this, so small pages don't open huge. */
  const DEFAULT_ZOOM_CAP = 1.5;
  /** Re-render this long after the last zoom gesture event. */
  const GESTURE_SETTLE_MS = 150;
  const GAP = PAGE_GAP;

  let scroller = $state<HTMLDivElement | null>(null);
  let containerWidth = $state(0);
  let viewportHeight = $state(0);
  let scrollTop = $state(0);
  let scrollLeft = $state(0);

  // Cache of rendered pages, keyed `${docId}:${index}:${scale}`. Not reactive itself; `cacheVersion` is.
  let cacheVersion = $state(0);
  /** Latest cached key per page index, so a page can show an older-scale image while re-rendering. */
  const latestKey = new Map<number, string>();
  const cache = new Lru<string, ImageBitmap>(
    CACHE_SIZE,
    (bitmap) => {
      bitmap.close();
      cacheVersion++;
    },
    { measure: (b) => b.width * b.height * 4, max: CACHE_BYTES },
  );
  /** The window's device pixel ratio, read again when it changes (another screen, browser zoom). */
  let devicePixelRatio = $state(typeof window === 'undefined' ? 1 : window.devicePixelRatio);
  /** Pixel ratio and per-page pixel cap for this device (lower on iPhone and iPad). */
  const limits = $derived(renderLimits(typeof navigator !== 'undefined' && isTouchApple(), devicePixelRatio));

  // Pages are rendered at zoom times the ratio, so a new ratio is a new render scale: the cache keys carry
  // it, and the page shows its older image until the new one arrives.
  $effect(() => watchPixelRatio(window, (ratio) => (devicePixelRatio = ratio)));
  /** Requests sent to the current engine and not yet settled, including ones for an older document. */
  let inFlight = new Set<string>();
  /** Bumped when a request settles, so the render effect can send the next one. */
  let requestVersion = $state(0);
  /** Keys whose render failed. Not retried while the page stays wanted, so a broken page can't loop. */
  const failed = new Set<string>();
  let destroyed = false;

  const effectiveZoom = $derived(clampZoom(zoom));
  const boxes = $derived(layoutPages(pages, effectiveZoom, containerWidth, GAP));
  const contentHeight = $derived(boxes.length ? boxes[boxes.length - 1].top + boxes[boxes.length - 1].height + GAP : 0);
  const contentWidth = $derived(Math.max(containerWidth, ...boxes.map((b) => b.left + b.width + GAP)));
  const renderScale = $derived(effectiveZoom * limits.pixelRatio);

  /**
   * Pages to render, on-screen ones first, never more than the cache holds by count or bytes
   * (so pages can't evict each other in a loop).
   */
  const wanted = $derived.by(() => {
    const onScreen = visiblePages(boxes, scrollTop, viewportHeight, 0);
    const withOverscan = visiblePages(boxes, scrollTop, viewportHeight, 1);
    const ordered = [...onScreen, ...withOverscan.filter((i) => !onScreen.includes(i))];
    const bytes = (i: number) => estimateBytes(pages[i], renderScale, limits.maxPixels);
    return fitBudget(ordered, bytes, CACHE_SIZE, CACHE_BYTES);
  });
  const wantedSet = $derived(new Set(wanted));

  const keyFor = (id: number, index: number, scale: number) => `${id}:${index}:${scale}`;

  /** The image to show for a page: exact scale if cached, otherwise an older scale while the new one renders. */
  function bitmapFor(index: number): ImageBitmap | null {
    void cacheVersion;
    if (!wantedSet.has(index)) return null;
    const exact = cache.peek(keyFor(docId, index, renderScale));
    if (exact) return exact;
    const latest = latestKey.get(index);
    if (latest && latest.startsWith(`${docId}:`)) return cache.peek(latest) ?? null;
    return null;
  }

  // A new document (or engine): drop everything from the old one, fit its first page to the width
  // (or use its remembered zoom) and scroll to its first page to show.
  let fittedDoc: number | null = null;
  /** The document whose first page to show has been scrolled to; page changes are reported from then on. */
  let placedDoc = $state<number | null>(null);
  let fittedEngine: EngineClient | null = null;
  $effect(() => {
    const id = docId;
    const eng = engine;
    const width = containerWidth;
    const first = pages[0];
    if (width <= 0 || (id === fittedDoc && eng === fittedEngine)) return;
    const engineChanged = eng !== fittedEngine;
    fittedDoc = id;
    fittedEngine = eng;
    untrack(() => {
      cache.clear();
      latestKey.clear();
      failed.clear();
      // Requests for the old document still occupy the engine's queue, so they keep their slots;
      // a new engine starts with an empty queue.
      if (engineChanged) inFlight = new Set();
      const fitted =
        initialZoom !== null
          ? clampZoom(initialZoom)
          : first
            ? Math.min(DEFAULT_ZOOM_CAP, fitWidthZoom(first, width))
            : 1;
      lastZoom = fitted;
      pendingAnchor = null;
      zoom = fitted;
      // A remembered zoom was the user's choice; a fit isn't, and is redone at the next width.
      autoZoom = initialZoom !== null ? null : fitted;
      placedDoc = null;
      if (scroller) {
        scroller.scrollTop = 0;
        scroller.scrollLeft = 0;
      }
      scrollTop = 0;
      scrollLeft = 0;
      const target = initialPage;
      // Once the new layout is in the page, so there is room to scroll.
      void tick().then(() => {
        if (destroyed || fittedDoc !== id || fittedEngine !== eng) return;
        if (scroller && target > 0) {
          scroller.scrollTop = pageScrollTop(boxes, target, GAP);
          scrollTop = scroller.scrollTop;
        }
        placedDoc = id;
      });
    });
  });

  /** The zoom Leaflet chose by fitting the width, or null when the user chose the current one. */
  let autoZoom: number | null = null;

  $effect(() => {
    const z = effectiveZoom;
    if (placedDoc !== docId) return;
    untrack(() => onzoomchange?.(autoZoom !== null && Math.abs(z - autoZoom) < 1e-9 ? null : z));
  });

  // Report the page being read, so the address and the stored entry follow it.
  const currentPage = $derived(topPage(boxes, scrollTop));
  $effect(() => {
    const index = currentPage;
    if (placedDoc !== docId) return;
    untrack(() => onpagechange?.(index));
  });

  // Ask the engine for wanted pages that aren't cached or already on their way. The engine works through
  // requests strictly in order with no cancellation, so at most MAX_IN_FLIGHT are outstanding: when scrolling
  // fast, pages flung past are never queued and the pages where the user lands render next.
  $effect(() => {
    void cacheVersion;
    void requestVersion;
    const id = docId;
    const eng = engine;
    const scale = renderScale;
    const pending = inFlight;
    const keys = wanted.map((index) => keyFor(id, index, scale));
    // A failed page gets one more try once it has left the wanted set (or the zoom changes).
    for (const key of failed) if (!keys.includes(key)) failed.delete(key);
    for (const key of nextRequests(keys, pending, cache, MAX_IN_FLIGHT, failed)) {
      const index = wanted[keys.indexOf(key)];
      pending.add(key);
      eng
        .render(index, scale, limits.maxPixels)
        .then(async (page) => {
          if (!isCurrent(id, eng)) return;
          const pixels = new ImageData(page.data as Uint8ClampedArray<ArrayBuffer>, page.width, page.height);
          const bitmap = await createImageBitmap(pixels);
          if (!isCurrent(id, eng) || !wantedSet.has(index) || scale !== renderScale) {
            bitmap.close();
            return;
          }
          // Refresh the other wanted pages so the eviction falls on something off screen or stale.
          for (const i of wanted) cache.get(keyFor(id, i, scale));
          cache.set(key, bitmap);
          latestKey.set(index, key);
          cacheVersion++;
        })
        .catch(() => {
          // A failed page stays a placeholder; it is retried when it scrolls back into view.
          if (isCurrent(id, eng)) failed.add(key);
        })
        .finally(() => {
          // Free the slot, then let the effect request the next most relevant page.
          pending.delete(key);
          if (!destroyed) requestVersion++;
        });
    }
  });

  function isCurrent(id: number, eng: EngineClient): boolean {
    return !destroyed && id === docId && eng === engine && fittedDoc === id;
  }

  $effect(() => {
    return () => {
      // Renders still in flight resolve after this and must be closed, not cached.
      destroyed = true;
      cache.clear();
    };
  });

  // Keep a point fixed on screen when the zoom changes: the gesture point, or the viewport centre for buttons.
  type ScreenAnchor = { anchor: Anchor; vx: number; vy: number };
  let pendingAnchor: ScreenAnchor | null = null;
  let lastZoom = untrack(() => zoom);

  $effect.pre(() => {
    const z = effectiveZoom;
    untrack(() => {
      if (z === lastZoom) return;
      const el = scroller;
      let target = pendingAnchor;
      pendingAnchor = null;
      if (!target && el) {
        const before = layoutPages(pages, lastZoom, containerWidth, GAP);
        const vx = el.clientWidth / 2;
        const vy = el.clientHeight / 2;
        const anchor = anchorAt(before, el.scrollLeft + vx, el.scrollTop + vy);
        if (anchor) target = { anchor, vx, vy };
      }
      lastZoom = z;
      if (!target || !el) return;
      const t = target;
      void tick().then(() => {
        const p = anchorPoint(boxes, t.anchor);
        el.scrollLeft = p.x - t.vx;
        el.scrollTop = p.y - t.vy;
        scrollTop = el.scrollTop;
        scrollLeft = el.scrollLeft;
      });
    });
  });

  // Scroll position, read at most once per frame.
  let scrollFrame = 0;
  function onScroll() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (scroller) {
        scrollTop = scroller.scrollTop;
        scrollLeft = scroller.scrollLeft;
      }
    });
  }

  // Where a new picture goes: follows scrolling, resizing and zooming (only while this document's pages are placed).
  $effect(() => {
    if (placedDoc !== docId) return;
    const point = placementPoint(boxes, { top: scrollTop, left: scrollLeft, width: containerWidth, height: viewportHeight }, effectiveZoom);
    untrack(() => onviewcentre?.(point));
  });
  $effect(() => () => onviewcentre?.(null));

  // Gestures: scale the existing pages with a CSS transform, then commit the zoom once the gesture settles.
  let gestureScale = $state(1);
  let gestureOrigin = $state({ x: 0, y: 0 }); // content coordinates
  let gestureViewport = { x: 0, y: 0 }; // viewport coordinates of the same point
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  function gestureAt(clientX: number, clientY: number) {
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    gestureViewport = { x: vx, y: vy };
    gestureOrigin = { x: scroller.scrollLeft + vx, y: scroller.scrollTop + vy };
  }

  function setGestureScale(scale: number) {
    // Stay inside the zoom limits so the preview matches what will be committed.
    gestureScale = clampZoom(effectiveZoom * scale) / effectiveZoom;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(commitGesture, GESTURE_SETTLE_MS);
  }

  function commitGesture() {
    clearTimeout(settleTimer);
    settleTimer = undefined;
    if (touchPinch) {
      // Fingers still down: wait for them to lift.
      return;
    }
    const next = clampZoom(effectiveZoom * gestureScale);
    const anchor = anchorAt(boxes, gestureOrigin.x, gestureOrigin.y);
    gestureScale = 1;
    if (next === effectiveZoom || !anchor) return;
    pendingAnchor = { anchor, vx: gestureViewport.x, vy: gestureViewport.y };
    zoom = next;
  }

  /** Fits the first page to the container width. */
  export function fitWidth(): void {
    if (!pages[0] || containerWidth <= 0) return;
    zoom = fitWidthZoom(pages[0], containerWidth, GAP);
    autoZoom = zoom;
  }

  // Touch pinch with two fingers.
  let touchPinch: { distance: number; base: number } | null = null;

  function touchDistance(t: TouchList): number {
    return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  }

  $effect(() => {
    const el = scroller;
    if (!el) return;

    // Ctrl/Cmd + wheel, and trackpad pinch in Chromium and Firefox (reported as wheel with ctrlKey).
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const step = Math.max(-25, Math.min(25, pixels));
      if (gestureScale === 1) gestureAt(e.clientX, e.clientY);
      setGestureScale(gestureScale * Math.exp(-step * 0.01));
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      clearTimeout(settleTimer);
      const [a, b] = [e.touches[0], e.touches[1]];
      gestureAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      touchPinch = { distance: touchDistance(e.touches) || 1, base: gestureScale };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!touchPinch || e.touches.length !== 2) return;
      e.preventDefault();
      setGestureScale(touchPinch.base * (touchDistance(e.touches) / touchPinch.distance));
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!touchPinch || e.touches.length >= 2) return;
      touchPinch = null;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(commitGesture, GESTURE_SETTLE_MS);
    };

    // Safari trackpad pinch arrives as gesture events. On iOS they duplicate the touch pinch, so ignore them there.
    type GestureLike = Event & { scale: number; clientX: number; clientY: number };
    let gestureBase = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      if (touchPinch) return;
      const g = e as GestureLike;
      gestureAt(g.clientX, g.clientY);
      gestureBase = gestureScale;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (touchPinch) return;
      setGestureScale(gestureBase * (e as GestureLike).scale);
    };

    const active = { passive: false } as const;
    el.addEventListener('wheel', onWheel, active);
    el.addEventListener('touchstart', onTouchStart, active);
    el.addEventListener('touchmove', onTouchMove, active);
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('gesturestart', onGestureStart, active);
    el.addEventListener('gesturechange', onGestureChange, active);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      clearTimeout(settleTimer);
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
    };
  });
</script>

<div
  class="viewer"
  role="region"
  aria-label={copy.viewerLabel}
  data-doc-id={docId}
  data-gesturing={gestureScale === 1 ? undefined : ''}
  tabindex="-1"
  bind:this={scroller}
  bind:clientWidth={containerWidth}
  bind:clientHeight={viewportHeight}
  onscroll={onScroll}
>
  <div
    class="content"
    style:width="{contentWidth}px"
    style:height="{contentHeight}px"
    style:transform={gestureScale === 1 ? undefined : `scale(${gestureScale})`}
    style:transform-origin="{gestureOrigin.x}px {gestureOrigin.y}px"
  >
    {#each boxes as box (box.index)}
      <PageCanvas {box} bitmap={bitmapFor(box.index)}>
        {@render overlay?.(box.index, effectiveZoom)}
      </PageCanvas>
    {/each}
  </div>
  <!-- Scroll room only, on phones (the docked format bar's room): nothing on screen moves, and the page layout never sees it. -->
  <div class="dock-room" aria-hidden="true"></div>
</div>

<style>
  .viewer {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    /* Pinch is handled here, so the browser shouldn't zoom the whole page. */
    touch-action: pan-x pan-y;
  }

  .content {
    position: relative;
  }

  /* Where focus lands when something focused goes away (the format bar, with its box). */
  .viewer:focus {
    outline: none;
  }

  /* Below 768px the format bar docks over the pages' end: 4rem is more than its height (55 px) plus 8 px, always there so nothing moves as it comes and goes. */
  .dock-room {
    height: 0;
  }

  @media (max-width: 767px) {
    .dock-room {
      height: 4rem;
    }
  }
</style>
