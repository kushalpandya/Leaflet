<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import DropZone from './DropZone.svelte';
  import RecentList from './RecentList.svelte';
  import Notice from '../ui/Notice.svelte';

  type Props = {
    /** Why the last file didn't open, shown above the drop zone. */
    error?: string;
    /** A file is being dragged over the window. */
    dragging: boolean;
    /** A file is opening. */
    busy?: boolean;
    /** The engine opening the file has stopped answering: say so, and offer a restart. */
    stalled?: boolean;
    onrestart?: () => void;
    onopen: () => void;
    /** Opens a remembered document from the list at its 1-based `page`. */
    onopenrecent: (id: string, page: number) => void;
  };

  let { error, dragging, busy = false, stalled = false, onrestart, onopen, onopenrecent }: Props = $props();

  let drop = $state<HTMLDivElement | null>(null);

  // Set at build time from LEAFLET_SOURCE_URL, so a changed copy links to its own code.
  const SOURCE_URL = __LEAFLET_SOURCE_URL__;
  const SELF_HOST_URL = `${SOURCE_URL.replace(/#.*$/, '')}#hosting-your-own-copy`;

  // Two sentences, set on two lines where there is room.
  const heroLines = copy.heroTitle.split(/(?<=\.) /);

  const chips = [
    { title: copy.chipPrivateTitle, body: copy.chipPrivateBody, icon: 'lock' },
    { title: copy.chipLimitsTitle, body: copy.chipLimitsBody, icon: 'infinity' },
    { title: copy.chipOfflineTitle, body: copy.chipOfflineBody, icon: 'offline' },
  ] as const;

  const steps = [copy.howStep1, copy.howStep2, copy.howStep3];

  // Scrolls to How it works without touching the address fragment, which names the open document.
  function showHow(event: MouseEvent) {
    event.preventDefault();
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('how')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  }
</script>

<div class="landing">
  <header class="top">
    <div class="brand">
      <svg class="mark" viewBox="0 0 512 512" width="32" height="32" aria-hidden="true" focusable="false">
        <rect class="tile" width="512" height="512" rx="112" />
        <path class="paper" d="M172 96H276L364 184V400a20 20 0 0 1-20 20H172a20 20 0 0 1-20-20V116a20 20 0 0 1 20-20Z" />
        <path class="leaf" d="M276 96C268 156 304 192 364 184C360 128 328 98 276 96Z" />
        <g class="lines">
          <path d="M196 248H316" />
          <path d="M196 294H320" />
          <path d="M196 340H270" />
        </g>
      </svg>
      <span class="wordmark">{copy.brand}</span>
    </div>
    <nav class="links">
      <a class="how-link" href="#how" onclick={showHow}>{copy.navHowItWorks}</a>
      <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{copy.sourceLink}</a>
    </nav>
  </header>

  <main class="main">
    <section class="hero">
      <h1>
        {#each heroLines as line, i (i)}<span class="line">{line}</span>{#if i < heroLines.length - 1}{' '}{/if}{/each}
      </h1>
      <p class="lede">{copy.heroBody}</p>
    </section>

    {#if error}
      <p class="error" role="alert">{error}</p>
    {/if}

    <div class="drop" bind:this={drop}>
      <DropZone active={dragging} {busy} {onopen} />
    </div>

    {#if stalled}
      <div class="stalled">
        <Notice urgent message={copy.engineStalled} action={{ label: copy.engineRestart, onclick: () => onrestart?.() }} />
      </div>
    {/if}

    <RecentList disabled={busy} onopen={onopenrecent} onempty={() => drop?.querySelector('button')?.focus()} />
    <p class="visually-hidden" role="status">{busy ? copy.opening : ''}</p>

    <ul class="chips">
      {#each chips as chip (chip.title)}
        <li class="chip">
          <span class="chip-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" focusable="false">
              {#if chip.icon === 'lock'}
                <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
                <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
                <path d="M12 14.5v2" />
              {:else if chip.icon === 'infinity'}
                <path
                  d="M12 12c-1.8-2.4-3.3-3.6-5-3.6a3.6 3.6 0 0 0 0 7.2c1.7 0 3.2-1.2 5-3.6Zm0 0c1.8 2.4 3.3 3.6 5 3.6a3.6 3.6 0 0 0 0-7.2c-1.7 0-3.2 1.2-5 3.6Z"
                />
              {:else}
                <path d="M12 4v10.5" />
                <path d="m7.5 10 4.5 4.5 4.5-4.5" />
                <path d="M5 19.5h14" />
              {/if}
            </svg>
          </span>
          <span class="chip-text">
            <span class="chip-title">{chip.title}</span>
            <span class="chip-body">{chip.body}</span>
          </span>
        </li>
      {/each}
    </ul>

    <section class="how" id="how" aria-labelledby="how-title">
      <h2 id="how-title">{copy.howTitle}</h2>
      <ol class="steps">
        {#each steps as step, i (step)}
          <li class="step">
            <span class="step-number" aria-hidden="true">{i + 1}</span>
            <span class="step-text">{step}</span>
          </li>
        {/each}
      </ol>

      <div class="panels">
        <div class="panel privacy">
          <span class="panel-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" focusable="false">
              <path d="M12 3.5 5 6.2v5.3c0 4.3 2.9 7.6 7 9 4.1-1.4 7-4.7 7-9V6.2Z" />
              <path d="m9 12 2.2 2.2L15.2 10" />
            </svg>
          </span>
          <h3>{copy.privacyTitle}</h3>
          <p>{copy.privacyBody}</p>
          <p>{copy.privacyRecent}</p>
          <p>{copy.privacySignatures}</p>
        </div>
        <div class="panel soon">
          <h3>{copy.soonTitle}</h3>
          <ul class="tools">
            {#each copy.soonTools as tool (tool)}
              <li>{tool}</li>
            {/each}
          </ul>
        </div>
      </div>
    </section>
  </main>

  <footer class="foot">
    <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{copy.sourceLink}</a>
    <span class="sep" aria-hidden="true"></span>
    <span>{copy.footerLicence}</span>
    <span class="sep" aria-hidden="true"></span>
    <a href={SELF_HOST_URL} target="_blank" rel="noopener noreferrer">{copy.footerSelfHost}</a>
  </footer>
</div>

<style>
  .landing {
    --gutter: 1.25rem;
    display: flex;
    flex-direction: column;
    min-height: 100dvh;
    box-sizing: border-box;
    max-width: 64rem;
    margin: 0 auto;
    padding-left: calc(var(--gutter) + env(safe-area-inset-left));
    padding-right: calc(var(--gutter) + env(safe-area-inset-right));
    /* --float-space: the height of any floating message, so it never covers the footer. */
    padding-bottom: calc(env(safe-area-inset-bottom) + var(--float-space, 0px));
  }

  @media (min-width: 768px) {
    .landing {
      --gutter: 2rem;
    }
  }

  a {
    color: inherit;
    text-underline-offset: 0.2em;
    text-decoration-thickness: 1px;
  }

  a:hover {
    text-decoration-thickness: 2px;
  }

  a:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  /* Header */

  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding-top: calc(0.75rem + env(safe-area-inset-top));
    padding-bottom: 0.75rem;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 0.625rem;
  }

  .mark {
    display: block;
    flex: none;
  }

  .mark .tile {
    fill: var(--logo-tile);
  }

  .mark .paper {
    fill: var(--logo-paper);
  }

  .mark .leaf {
    fill: var(--logo-leaf);
  }

  .mark .lines {
    stroke: var(--logo-lines);
    stroke-width: 18;
    stroke-linecap: round;
  }

  .wordmark {
    font-size: 1.1875rem;
    font-weight: 700;
    letter-spacing: -0.015em;
  }

  .links {
    display: flex;
    align-items: center;
  }

  .links a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    padding: 0 0.75rem;
    font-size: 0.9375rem;
    color: var(--muted);
    text-decoration: none;
  }

  .links a:hover {
    color: var(--text);
    text-decoration: underline;
  }

  .links a:last-child {
    margin-right: -0.75rem;
  }

  /* No room for both links on the narrowest phones; How it works is just below anyway. */
  @media (max-width: 379.98px) {
    .how-link {
      display: none !important;
    }
  }

  /* Hero */

  .main {
    flex: 1;
  }

  .hero {
    padding-top: 2rem;
    text-align: center;
  }

  h1 {
    margin: 0 auto;
    max-width: 18em;
    font-size: clamp(1.875rem, 1.2rem + 3vw, 3.25rem);
    font-weight: 750;
    line-height: 1.08;
    letter-spacing: -0.03em;
    text-wrap: balance;
  }

  @media (min-width: 640px) {
    .line {
      display: block;
    }
  }

  .lede {
    margin: 1rem auto 0;
    max-width: 32em;
    font-size: clamp(1.0625rem, 1rem + 0.3vw, 1.1875rem);
    color: var(--muted);
    text-wrap: balance;
  }

  @media (min-width: 768px) {
    .hero {
      padding-top: 3rem;
    }

    .lede {
      margin-top: 1.25rem;
    }
  }

  .error {
    box-sizing: border-box;
    max-width: 28rem;
    margin: 1.75rem auto 0;
    padding: 0.75rem 1rem;
    border: 1px solid var(--border);
    border-left: 4px solid var(--danger);
    border-radius: 10px;
    background: var(--surface);
    color: var(--text);
  }

  .drop {
    margin-top: 2rem;
  }

  .stalled {
    box-sizing: border-box;
    max-width: 28rem;
    margin: 1rem auto 0;
    text-align: left;
  }

  @media (min-width: 768px) {
    .drop {
      margin-top: 2.5rem;
    }
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  /* Value chips */

  .chips {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    gap: 0.75rem;
    max-width: 48rem;
    margin: 2.25rem auto 0;
    padding: 0;
    list-style: none;
  }

  .chip {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.875rem 1rem;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: color-mix(in srgb, var(--surface) 75%, transparent);
  }

  .chip-icon,
  .panel-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--accent);
  }

  .chip-icon svg,
  .panel-icon svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .chip-text {
    display: flex;
    flex-direction: column;
    line-height: 1.3;
  }

  .chip-title {
    font-weight: 650;
  }

  .chip-body {
    font-size: 0.875rem;
    color: var(--muted);
  }

  /* How it works */

  .how {
    margin-top: 5rem;
    padding-top: 1rem;
    scroll-margin-top: 1rem;
  }

  @media (min-width: 768px) {
    .how {
      margin-top: 7rem;
    }
  }

  h2 {
    margin: 0;
    text-align: center;
    font-size: clamp(1.5rem, 1.2rem + 1.2vw, 2rem);
    font-weight: 700;
    letter-spacing: -0.02em;
  }

  .steps {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: 1rem;
    margin: 2rem 0 0;
    padding: 0;
    list-style: none;
  }

  .step {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 1.25rem;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
  }

  .step-number {
    display: grid;
    place-items: center;
    flex: none;
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 50%;
    background: var(--ink);
    color: var(--on-ink);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .step-text {
    font-weight: 550;
    line-height: 1.35;
  }

  .panels {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr));
    gap: 1rem;
    margin-top: 1rem;
  }

  .panel {
    padding: 1.5rem;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--surface);
  }

  h3 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  .privacy .panel-icon {
    margin-bottom: 0.875rem;
  }

  .privacy p {
    margin: 0.5rem 0 0;
    color: var(--muted);
  }

  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 0.875rem 0 0;
    padding: 0;
    list-style: none;
  }

  .tools li {
    padding: 0.3125rem 0.75rem;
    border: 1px dashed var(--border);
    border-radius: 999px;
    font-size: 0.875rem;
    color: var(--muted);
  }

  /* Footer */

  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 0 0.75rem;
    margin-top: 4rem;
    padding: 1.25rem 0 1.5rem;
    border-top: 1px solid var(--border);
    font-size: 0.875rem;
    color: var(--muted);
    text-align: center;
  }

  .foot a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--text);
  }

  .sep {
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: currentColor;
  }

  @media (max-width: 559.98px) {
    .foot {
      flex-direction: column;
    }

    .sep {
      display: none;
    }
  }
</style>
