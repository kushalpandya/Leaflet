<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import type { ShapeTool, Tool } from '../edit/editor.svelte';
  import ImageMenu from '../edit/ImageMenu.svelte';
  import MarkupMenu from '../edit/MarkupMenu.svelte';
  import RedactMenu from '../edit/RedactMenu.svelte';
  import ShapesMenu from '../edit/ShapesMenu.svelte';
  import type { MarkupKind, RedactKind } from '../engine/types';
  import { isApple } from '../landing/shortcut';
  import SaveMenu from './SaveMenu.svelte';
  import { ZOOM_MAX, ZOOM_MIN, zoomInStep, zoomOutStep } from '../viewer/layout';

  type Props = {
    /** The open file's name. */
    name: string;
    /** A save is in progress; Save stays disabled so it can't run twice. */
    saving: boolean;
    zoom: number;
    onsave: () => void;
    /** The open document has fillable fields: Save options offers a flattened copy. */
    hasFields?: boolean;
    /** Save and flatten form was picked. */
    onsaveflattened?: () => void;
    onfit: () => void;
    /** Returns to the landing page; the document stays in recent documents. */
    onclose: () => void;
    tool: Tool;
    /** Picks a tool; `keep` when the Text tool was double-clicked, so it stays on after placing. */
    ontool: (tool: Tool, keep?: boolean) => void;
    canUndo: boolean;
    canRedo: boolean;
    onundo: () => void;
    onredo: () => void;
    /** An object that can be copied is selected (not a text mark, nothing, or a box being typed in). */
    canCopy: boolean;
    /** Cut is Copy and then removing the object: the same, and not while read-only. */
    canCut: boolean;
    /** Paste is available whenever the tab may edit (what the clipboard holds is only known by reading it). */
    canPaste: boolean;
    oncut: () => void;
    oncopy: () => void;
    onpaste: () => void;
    /** Another tab edits the document: Text, Image, Shapes, Pen, Highlighter, Markup, Comment, Redact, Cut, Paste, Undo and Redo are disabled. */
    readOnly?: boolean;
    /** An image file was picked from the Image menu. */
    onimage: (file: File) => void;
    /** A shape was picked from the Shapes menu; `keep` when the button was double-clicked. */
    onshape: (kind: ShapeTool, keep: boolean) => void;
    /** A kind of mark was picked from the Markup menu. */
    onmarkup: (kind: MarkupKind) => void;
    /** A look was picked from the Redact menu; `keep` when the button was double-clicked. */
    onredact: (kind: RedactKind, keep: boolean) => void;
  };

  let {
    name,
    saving,
    zoom = $bindable(1),
    onsave,
    hasFields = false,
    onsaveflattened = () => {},
    onfit,
    onclose,
    tool,
    ontool,
    canUndo: undoable,
    canRedo: redoable,
    onundo,
    onredo,
    canCopy,
    canCut,
    canPaste,
    oncut,
    oncopy,
    onpaste,
    readOnly = false,
    onimage,
    onshape,
    onmarkup,
    onredact,
  }: Props = $props();

  const canUndo = $derived(undoable && !readOnly);
  const canRedo = $derived(redoable && !readOnly);
  const apple = isApple(navigator.platform);

  // Gestures can leave the zoom between steps, so round for display.
  const percent = $derived(`${Math.round(zoom * 100)}%`);
  // aria-disabled rather than disabled, so a button reaching its limit keeps keyboard focus.
  const atMin = $derived(zoom <= ZOOM_MIN + 1e-6);
  const atMax = $derived(zoom >= ZOOM_MAX - 1e-6);

  /** A mouse press on Cut, Copy or Paste leaves focus on the selected object, so the keys and the selection stay as they were. */
  function keepFocus(e: PointerEvent) {
    if (e.pointerType === 'mouse') e.preventDefault();
  }

  /** The row scrolls sideways when it holds more than fits: a control that takes focus comes into view. */
  function reveal(e: FocusEvent) {
    (e.target as Element).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
</script>

<!--
  One toolbar. Wide screens: a single row across the top, the zoom group and Save at its end. Narrow
  screens: the close button, file name, zoom group and Save stay on top, and the tools move to a bar
  fixed to the bottom of the window.
-->
<div class={['editor-bar', { 'has-fields': hasFields }]} role="toolbar" aria-label={copy.editorBarLabel}>
  <button type="button" class="icon close" aria-label={copy.backToStart} title={copy.backToStart} onclick={onclose}>
    <svg class="mark" viewBox="0 0 512 512" width="30" height="30" aria-hidden="true" focusable="false">
      <rect class="tile" width="512" height="512" rx="112" />
      <path class="paper" d="M172 96H276L364 184V400a20 20 0 0 1-20 20H172a20 20 0 0 1-20-20V116a20 20 0 0 1 20-20Z" />
      <path class="leaf" d="M276 96C268 156 304 192 364 184C360 128 328 98 276 96Z" />
      <g class="lines">
        <path d="M196 248H316" />
        <path d="M196 294H320" />
        <path d="M196 340H270" />
      </g>
    </svg>
    <svg class="back" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
      <path d="M14.5 5.5 8 12l6.5 6.5" />
    </svg>
  </button>

  <span class="name" title={name}>{name}</span>

  <!-- Narrow screens: this row is fixed to the bottom and scrolls sideways when it holds more than fits. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <!-- tabindex -1: Firefox makes a row that scrolls a Tab stop of its own unless it is told it is not one (its buttons are the stops). -->
  <div class="tools" tabindex="-1" onfocusin={reveal}>
    <span class="sep" aria-hidden="true"></span>
    <div class="group" role="group" aria-label={copy.toolsGroup}>
      <button
        type="button"
        class="icon"
        aria-label={copy.undo}
        title={copy.undo}
        aria-disabled={!canUndo}
        onclick={() => canUndo && onundo()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M9 14 4.5 9.5 9 5M5 9.5h9a5 5 0 0 1 0 10h-3" />
        </svg>
      </button>
      <button
        type="button"
        class="icon"
        aria-label={copy.redo}
        title={copy.redo}
        aria-disabled={!canRedo}
        onclick={() => canRedo && onredo()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M15 14l4.5-4.5L15 5M19 9.5h-9a5 5 0 0 0 0 10h3" />
        </svg>
      </button>
      <button
        type="button"
        class="icon"
        aria-label={copy.cutLabel}
        title={copy.cutTitle(apple)}
        aria-disabled={!canCut}
        onpointerdown={keepFocus}
        onclick={() => canCut && oncut()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M8.5 14.5 17.5 4M15.5 14.5 6.5 4M7 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM17 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
        </svg>
      </button>
      <button
        type="button"
        class="icon"
        aria-label={copy.copyLabel}
        title={copy.copyTitle(apple)}
        aria-disabled={!canCopy}
        onpointerdown={keepFocus}
        onclick={() => canCopy && oncopy()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M9 9h9.5a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1ZM5.5 15.5h-.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1v.5" />
        </svg>
      </button>
      <button
        type="button"
        class="icon"
        aria-label={copy.pasteLabel}
        title={copy.pasteTitle(apple)}
        aria-disabled={!canPaste}
        onpointerdown={keepFocus}
        onclick={() => canPaste && onpaste()}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M8.5 5.5H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-13a1 1 0 0 0-1-1h-2M9 4h6v3H9ZM9 12h6M9 16h4" />
        </svg>
      </button>
      <span class="sep" aria-hidden="true"></span>
      <button
        type="button"
        class="icon tool"
        aria-pressed={tool === 'select'}
        aria-label={copy.toolSelect}
        title={copy.toolSelect}
        onclick={() => ontool('select')}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M6 4.5 18 11l-5.4 1.6L10 18Z" />
        </svg>
      </button>
      <!-- A click toggles the tool for one box; a double-click keeps it on. -->
      <button
        type="button"
        class="icon tool text"
        aria-pressed={tool === 'text'}
        aria-disabled={readOnly}
        aria-label={copy.toolText}
        title={copy.toolText}
        onclick={() => !readOnly && ontool(tool === 'text' ? 'select' : 'text')}
        ondblclick={() => !readOnly && ontool('text', true)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M5.5 7V5h13v2M12 5v14M9 19h6" />
        </svg>
      </button>
      <!-- A click toggles the tool for one pick of the page's own text; a double-click keeps it on, as for Text. -->
      <button
        type="button"
        class="icon tool stroke"
        aria-pressed={tool === 'edittext'}
        aria-disabled={readOnly}
        aria-label={copy.toolEditText}
        title={copy.toolEditText}
        onclick={() => !readOnly && ontool(tool === 'edittext' ? 'select' : 'edittext')}
        ondblclick={() => !readOnly && ontool('edittext', true)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M4.5 6.5h8M8.5 6.5v8M6.5 14.5h4M17 8l3 3-6.5 6.5-3.8.8.8-3.8Z" />
        </svg>
      </button>
      <ImageMenu {readOnly} onpick={onimage} />
      <ShapesMenu {readOnly} armed={tool === 'shape'} onpick={onshape} />
      <!-- Drawing modes: a click arms one, another returns to Select. -->
      <button
        type="button"
        class="icon tool stroke"
        aria-pressed={tool === 'pen'}
        aria-disabled={readOnly}
        aria-label={copy.toolPen}
        title={copy.toolPen}
        onclick={() => !readOnly && ontool(tool === 'pen' ? 'select' : 'pen')}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M4.5 19.5 5.6 15 16 4.6a2.1 2.1 0 0 1 3 3L8.6 18 4.5 19.5ZM14.2 6.4l3.4 3.4" />
        </svg>
      </button>
      <button
        type="button"
        class="icon tool stroke"
        aria-pressed={tool === 'highlighter'}
        aria-disabled={readOnly}
        aria-label={copy.toolHighlighter}
        title={copy.toolHighlighter}
        onclick={() => !readOnly && ontool(tool === 'highlighter' ? 'select' : 'highlighter')}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="m9.5 14.8 7-7 3.2 3.2-7 7ZM9.5 14.8 8 19.5h4.7M5 20h14" />
        </svg>
      </button>
      <MarkupMenu {readOnly} armed={tool === 'markup'} onpick={onmarkup} />
      <!-- A click toggles the tool for one comment; a double-click keeps it on, as for Text. -->
      <button
        type="button"
        class="icon tool stroke"
        aria-pressed={tool === 'comment'}
        aria-disabled={readOnly}
        aria-label={copy.toolComment}
        title={copy.toolComment}
        onclick={() => !readOnly && ontool(tool === 'comment' ? 'select' : 'comment')}
        ondblclick={() => !readOnly && ontool('comment', true)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
          <path d="M5 5.5h14a1 1 0 0 1 1 1V14a1 1 0 0 1-1 1h-8l-4.5 4v-4H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1Z" />
        </svg>
      </button>
      <RedactMenu {readOnly} armed={tool === 'redact'} onpick={onredact} />
    </div>
  </div>

  <div class="group zoom" role="group" aria-label={copy.zoomLevel}>
    <button
      type="button"
      class="icon"
      aria-label={copy.zoomOut}
      title={copy.zoomOut}
      aria-disabled={atMin}
      onclick={() => !atMin && (zoom = zoomOutStep(zoom))}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M3 8h10" />
      </svg>
    </button>
    <output class="percent" aria-live="polite">{percent}</output>
    <button
      type="button"
      class="icon"
      aria-label={copy.zoomIn}
      title={copy.zoomIn}
      aria-disabled={atMax}
      onclick={() => !atMax && (zoom = zoomInStep(zoom))}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M3 8h10M8 3v10" />
      </svg>
    </button>
    <button type="button" class="icon" aria-label={copy.zoomFit} title={copy.zoomFit} onclick={onfit}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M1.5 8h13M1.5 8l3-3M1.5 8l3 3M14.5 8l-3-3M14.5 8l-3 3" />
      </svg>
    </button>
  </div>

  <div class="save-group">
    <button
      type="button"
      class={['save', { joined: hasFields }]}
      aria-disabled={saving}
      aria-busy={saving}
      aria-label={copy.saveButton}
      title={copy.saveButton}
      onclick={() => !saving && onsave()}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path d="M12 4v10.5" />
        <path d="m7.5 10 4.5 4.5 4.5-4.5" />
        <path d="M5 19.5h14" />
      </svg>
    </button>
    {#if hasFields}<SaveMenu {saving} onsaveflattened={onsaveflattened} />{/if}
  </div>
</div>

<style>
  /* Narrow screens first: a slim header here, the tools in .tools at the bottom. */
  .editor-bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    /* viewport-fit=cover: keep controls clear of the notch and rounded corners. */
    padding-top: calc(0.375rem + env(safe-area-inset-top));
    padding-bottom: 0.375rem;
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.75rem + env(safe-area-inset-right));
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    color: var(--text);
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  button[aria-disabled='true'] {
    cursor: not-allowed;
  }

  .icon {
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .icon svg {
    display: block;
  }

  /* Tinted with the icon's own colour, so the hover shows on light and dark bars alike. */
  .icon:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .icon:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  .icon[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  .icon path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* The logo mark on wide screens, a back chevron on narrow ones. */
  .close .mark {
    display: none;
  }

  .close .back path {
    stroke-width: 2.25;
  }

  .mark .tile {
    fill: var(--logo-tile);
  }

  .mark .paper {
    fill: var(--logo-paper);
    stroke: none;
  }

  .mark .leaf {
    fill: var(--logo-leaf);
    stroke: none;
  }

  .mark .lines path {
    stroke: var(--logo-lines);
    stroke-width: 18;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
    font-size: 0.9375rem;
  }

  .tools {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 4;
    box-sizing: border-box;
    /* App.svelte pads the window by the same height so nothing hides behind this bar. */
    height: calc(var(--editor-bottom-bar, 3.5rem) + env(safe-area-inset-bottom));
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding-bottom: env(safe-area-inset-bottom);
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.5rem + env(safe-area-inset-right));
    background: var(--surface);
    border-top: 1px solid var(--border);
    /* More than fits: swipe sideways, no scrollbar. Not a Tab stop of its own: its buttons are. */
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    touch-action: pan-x;
  }

  .tools::-webkit-scrollbar {
    display: none;
  }

  .tools .sep {
    display: none;
  }

  /* Centred while it fits; from the left once it doesn't (auto margins never push a flex item out of view). */
  .tools .group {
    flex: none;
    margin-inline: auto;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }

  /* Pressed stays ink in every state; the generic hover tint would wash it out. */
  .icon.tool[aria-pressed='true'] {
    background: var(--ink);
    color: var(--on-ink);
  }

  .icon.tool[aria-pressed='true']:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 86%, var(--surface));
  }

  .icon.tool[aria-pressed='true']:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 78%, var(--surface));
  }

  .tool path {
    fill: currentColor;
    stroke-width: 1.5;
  }

  .tool.stroke path {
    fill: none;
    stroke-width: 1.75;
  }

  .tool.text path {
    fill: none;
    stroke-width: 2;
  }

  .zoom {
    border-radius: 12px;
    background: var(--bg);
  }

  .percent {
    min-width: 2.75rem;
    text-align: center;
    font-size: 0.875rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }

  /* Save, and when the document has fields the Save options button joined to it. */
  .save-group {
    flex: none;
    display: flex;
    align-items: center;
  }

  .save.joined {
    border-radius: 10px 0 0 10px;
  }

  /* An icon button shaped like the tools: a 44 px download arrow on the accent colour. */
  .save {
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: var(--accent);
    color: var(--on-accent);
  }

  .save svg {
    display: block;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .save:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--accent) 90%, var(--text));
  }

  .save:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--accent) 82%, var(--text));
  }

  .save[aria-disabled='true'] {
    opacity: 0.6;
  }

  /* Narrow phones: the zoom level is still announced, but its room goes to the file name. */
  @media (max-width: 459px) {
    .percent {
      position: absolute;
      width: 1px;
      height: 1px;
      min-width: 0;
      overflow: hidden;
      clip-path: inset(50%);
    }

    .zoom {
      gap: 0;
    }

    /* Save options takes 44 px more: tighter gaps keep the name's room. */
    .has-fields {
      gap: 0.25rem;
    }
  }

  /* Wide screens: everything in one row across the top. */
  @media (min-width: 768px) {
    .editor-bar {
      gap: 0.75rem;
      padding-left: calc(0.75rem + env(safe-area-inset-left));
      padding-right: calc(1rem + env(safe-area-inset-right));
    }

    .close .mark {
      display: block;
    }

    .close .back {
      display: none;
    }

    /* Shrinks first, but keeps a little room (ten tools leave an iPad in portrait none): the row then scrolls sideways. */
    .name {
      flex: 0 100 auto;
      min-width: 4rem;
      max-width: 22rem;
    }

    /* The row gives way only after the name has shrunk; the padding and negative margin leave room for focus outlines. */
    .tools {
      position: static;
      flex: 0 1 auto;
      min-width: 0;
      height: auto;
      gap: 0.75rem;
      padding: 6px 4px;
      margin: -6px -4px;
      border: none;
      background: none;
    }

    .tools .group {
      margin-inline: 0;
    }

    .tools .sep {
      display: block;
      flex: none;
      width: 1px;
      height: 1.5rem;
      margin: 0 0.25rem;
      background: var(--border);
    }

    .tools .group > .sep {
      margin: 0 0.375rem;
    }

    /* The zoom group and Save end the row. */
    .zoom {
      margin-left: auto;
    }
  }
</style>
