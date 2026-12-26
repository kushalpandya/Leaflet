<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  type Props = {
    /** A file is being dragged over the window: the outline turns solid, the page lifts and the leaf tilts. */
    active: boolean;
  };

  let { active }: Props = $props();
</script>

<!-- The logo's page, landscape: its top-right corner folds into the leaf. -->
<svg class={['art', { active }]} viewBox="0 0 300 200" aria-hidden="true" focusable="false">
  <path class="scatter one" d="M266 172C273 154 287 148 297 152C291 169 279 177 266 172Z" />
  <path class="scatter two" d="M3 154C9 140 21 135 30 139C26 153 14 159 3 154Z" />
  <g class="sheet">
    <path
      class="page"
      d="M40 12H222L262 52V182a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8V20a8 8 0 0 1 8-8Z"
    />
    <g class="lines">
      <path d="M56 34H132" />
      <path d="M56 47H108" />
    </g>
    <g class="leaf">
      <path class="blade" d="M222 12C216 40 234 58 262 52C258 28 244 14 222 12Z" />
      <path class="vein" d="M227 17L257 47" />
    </g>
  </g>
</svg>

<style>
  .art {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
    filter: drop-shadow(0 14px 22px rgb(var(--shadow) / 0.14)) drop-shadow(0 2px 4px rgb(var(--shadow) / 0.08));
  }

  .page {
    fill: var(--page);
    stroke: var(--accent);
    stroke-width: 2;
    stroke-dasharray: 7 6;
    stroke-linejoin: round;
    transition: stroke-dasharray 180ms ease-out;
  }

  .lines path {
    stroke: var(--on-page-muted);
    stroke-width: 5;
    stroke-linecap: round;
    opacity: 0.22;
  }

  .blade {
    fill: var(--leaf);
  }

  .vein {
    stroke: var(--on-page);
    stroke-width: 2;
    stroke-linecap: round;
    opacity: 0.25;
  }

  .scatter {
    fill: var(--leaf);
  }

  .scatter.one {
    opacity: 0.4;
  }

  .scatter.two {
    opacity: 0.28;
  }

  .sheet,
  .leaf {
    transform-box: view-box;
    transition: transform 180ms ease-out;
  }

  /* The leaf pivots on the fold. */
  .leaf {
    transform-origin: 242px 32px;
  }

  .active .page {
    stroke-dasharray: none;
    stroke-width: 2.5;
  }

  .active .sheet {
    transform: translateY(-6px);
  }

  .active .leaf {
    transform: rotate(-8deg);
  }

  @media (prefers-reduced-motion: reduce) {
    .sheet,
    .leaf,
    .page {
      transition: none;
    }

    .active .sheet,
    .active .leaf {
      transform: none;
    }
  }
</style>
