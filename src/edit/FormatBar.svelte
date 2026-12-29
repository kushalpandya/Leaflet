<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from '../app/copy';
  import { INK_COLOURS } from '../engine/ink';
  import { HIGHLIGHTER_THICKNESSES, PEN_THICKNESSES } from '../engine/markup';
  import type { PageObject } from '../engine/types';
  import { fontInfo } from '../text/fonts';
  import type { TextStyle } from '../text/layout';
  import { nudge, removeSelected, rotateBy, sealHistory, setColor, setBubbleFill, setInkColor, setMarkupColor, setPenStyle, setRedactFill, setShapeStyle, setStyle, SIZE_MAX, SIZE_MIN, toggleUnderline } from './actions';
  import ColourPicker, { BUBBLE_SWATCHES, HIGHLIGHT_SWATCHES, TEXT_SWATCHES } from './ColourPicker.svelte';
  import { editor, layoutFor } from './editor.svelte';
  import { substituteReason } from './edittext';
  import FontMenu from './FontMenu.svelte';
  import ThicknessMenu from './ThicknessMenu.svelte';
  import { rovingItems, rovingKeydown, useWide } from './roving.svelte';
  import { stepSize } from './size';
  import { matchShortcut } from './shortcuts';
  import { backToTyping, keepTyping } from './typing';

  /**
   * The selected object (a text box, a picture or ink), and its element to float beside (null for a
   * moment after it appears). `scale` (CSS pixels per point) is only here so a zoom repositions the bar.
   */
  type Props = { obj: PageObject; scale: number; anchor: HTMLElement | null };

  let { obj, scale, anchor }: Props = $props();

  /** Gap between the bar and its box, in px. */
  const GAP = 8;

  const ALIGNS: { value: TextStyle['align']; label: string }[] = [
    { value: 'left', label: copy.propAlignLeft },
    { value: 'center', label: copy.propAlignCentre },
    { value: 'right', label: copy.propAlignRight },
  ];

  const NUDGES = [
    { key: 'up', label: copy.nudgeUp, dx: 0, dy: -1, path: 'M12 18V6M7 11l5-5 5 5' },
    { key: 'down', label: copy.nudgeDown, dx: 0, dy: 1, path: 'M12 6v12M7 13l5 5 5-5' },
    { key: 'left', label: copy.nudgeLeft, dx: -1, dy: 0, path: 'M18 12H6M11 7l-5 5 5 5' },
    { key: 'right', label: copy.nudgeRight, dx: 1, dy: 0, path: 'M6 12h12M13 7l5 5-5 5' },
  ];

  /** The box's or comment's text style; null for a picture or ink, whose bar has other controls. */
  const text = $derived(obj.type === 'text' || obj.type === 'comment' ? obj : null);
  /** The selected comment, whose bar adds the bubble's colour (its tail's tip has a handle, which the bar keeps clear of). */
  const comment = $derived(obj.type === 'comment' ? obj : null);
  const style = $derived(text?.style ?? null);
  /** An edited line of the page's own text: it keeps the original's look, so its bar has only size and colour, and Restore original in place of Delete. */
  const edited = $derived(obj.type === 'text' && obj.source ? obj : null);
  /** Why an edited line is drawn in a bundled font, and which: shown beside its size, in place of a notice that would move the page. */
  const substitute = $derived.by(() => {
    if (!edited) return null;
    const layout = layoutFor(edited);
    const reason = substituteReason(edited, layout);
    if (!reason) return null;
    const font = fontInfo(layout.font).name;
    return { font, text: reason.kind === 'all' ? copy.substituteUnusable(font) : copy.substituteSome(font, reason.letters) };
  });
  const italicAvailable = $derived(style ? fontInfo(style.font).hasItalic : false);
  /** A line or arrow has no rotation (its ends are the rotation). */
  const line = $derived(obj.type === 'line');
  const shape = $derived(obj.type === 'shape' || line);
  /** The selected shape or line, which has a line colour, a weight and (shapes only) a fill. */
  const marked = $derived(obj.type === 'shape' || obj.type === 'line' ? obj : null);
  /** The selected pen or highlighter drawing, which has a colour and a weight of its tool's kind. */
  const pen = $derived(obj.type === 'pen' ? obj : null);
  /** The selected text mark, which has a colour of its kind's palette and nothing else (it never moves). */
  const mark = $derived(obj.type === 'markup' ? obj : null);
  /** The selected redaction or whiteout: a Redact has a fill, a Whiteout is always white and has only Delete. */
  const redact = $derived(obj.type === 'redact' ? obj : null);
  /** The control the roving tab stop starts on. */
  const first = $derived(
    edited ? 'smaller' : style ? 'font' : shape ? 'stroke' : pen || mark ? 'colour' : redact ? (redact.kind === 'redact' ? 'fill' : 'delete') : 'rotate-left',
  );
  const deleteLabel = $derived(edited ? copy.restoreOriginal : comment ? copy.deleteComment : style ? copy.deleteText : shape ? copy.deleteShape : pen ? copy.deleteDrawing : mark ? copy.deleteMarkup : redact ? (redact.kind === 'whiteout' ? copy.deleteWhiteout : copy.deleteRedaction) : copy.deleteImage);
  const INK_NAMES = [copy.inkRoast, copy.inkBlack, copy.inkBlue];

  // Roving tab stop: one control in the Tab order, the last one focused; arrow keys move between them.
  // The size field is not one of them: its arrows edit the number, so it is a Tab stop of its own.
  let row = $state<HTMLDivElement | null>(null);
  let stop = $state('');
  /** 768 px and wider: the bar floats beside its box; below, it is docked above the bottom tools. */
  const screen = useWide();
  const wide = $derived(screen.wide);
  const tab = (key: string) => ((stop || first) === key ? 0 : -1);

  // A stop that is no longer shown (Move, after widening the window) would leave the row out of the
  // Tab order: it goes back to the first control.
  $effect(() => {
    if (!row) return;
    const check = () => {
      if (row && !rovingItems(row).some((el) => el.dataset.item === (stop || first))) stop = first;
    };
    const observer = new ResizeObserver(check);
    observer.observe(row);
    return () => observer.disconnect();
  });

  /**
   * The vertical extent the bar keeps clear of: the box's rectangle united with the rectangles of its handles as they are
   * now (corner and end handles, the rotate handle on whichever side it is, a comment's tail, which may be well above or
   * below the bubble). A text box's left and right handles are beside it, not above or below, so they don't count.
   */
  function reach(box: DOMRect): { top: number; bottom: number } {
    let top = box.top;
    let bottom = box.bottom;
    for (const handle of anchor?.querySelectorAll<HTMLElement>('[data-handle]') ?? []) {
      if (handle.dataset.handle === 'left' || handle.dataset.handle === 'right') continue;
      const r = handle.getBoundingClientRect();
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    }
    return { top, bottom };
  }

  /** The viewer's scroll region the box lives in. */
  const viewerOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-doc-id]');

  /**
   * Wide: fixed above the box, or below it when there is no room above (it would pass the top of the
   * viewer, under the top bar), centred on the box horizontally and kept 8 px inside the viewer. Hidden (not
   * removed, so focus and typing stay) while the box is dragged, scrolled out of the viewer, or the
   * pages are mid pinch (their transform would carry this fixed bar with them). Docked: CSS places it.
   */
  function place() {
    const el = row;
    if (!el || !anchor) return;
    const view = viewerOf(el);
    if (!view) return;
    const gesturing = view.hasAttribute('data-gesturing');
    if (!wide) {
      // CSS docks it (and the viewer always has scroll room for it on phones, so any box can be scrolled clear).
      el.style.left = '';
      el.style.top = '';
      el.style.visibility = gesturing ? 'hidden' : 'visible';
      return;
    }
    const area = view.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const { top: reachTop, bottom: reachBottom } = reach(box);
    const inView = box.bottom > area.top && box.top < area.bottom && box.right > area.left && box.left < area.left + view.clientWidth;
    const hide = gesturing || editor.dragging || !inView;
    // Hidden elements can't hold focus: it goes back to the box (or the text being typed in) first.
    if (hide) giveFocusBack(el);
    el.style.visibility = hide ? 'hidden' : 'visible';
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let top = reachTop - GAP - height;
    if (top < area.top) top = reachBottom + GAP;
    // Neither side has room (a box as tall as the viewer): stay inside the viewer.
    top = Math.max(area.top, Math.min(top, area.bottom - height));
    const right = area.left + view.clientWidth;
    const left = Math.max(area.left + GAP, Math.min(box.left + box.width / 2 - width / 2, right - width - GAP));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  /** Docked on a phone: scroll just enough that the box isn't under the bar. */
  function reveal() {
    const el = row;
    if (wide || !el || !anchor) return;
    const view = viewerOf(el);
    if (!view) return;
    const over = reach(anchor.getBoundingClientRect()).bottom + GAP - el.getBoundingClientRect().top;
    if (over <= 0) return;
    // Never so far that the box's own top leaves the viewer.
    const room = anchor.getBoundingClientRect().top - view.getBoundingClientRect().top;
    view.scrollBy({ top: Math.min(over, Math.max(0, room)) });
  }

  // Follows the selection's box: its size and place (typing, styling, nudging), dragging and zoom.
  $effect(() => {
    void obj;
    void scale;
    void wide;
    void editor.dragging;
    void anchor;
    place();
  });

  // Scrolling, resizing the window or viewer, a pinch in progress, the box changing size by itself
  // (fonts loading, typing wrapping), and on a phone, the box needing to clear the bar.
  $effect(() => {
    const el = row;
    const target = anchor;
    const view = el && viewerOf(el);
    if (!el || !target || !view) return;
    const update = () => place();
    const settle = () => {
      place();
      reveal();
    };
    view.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const resizes = new ResizeObserver(settle);
    resizes.observe(target);
    resizes.observe(view);
    const gestures = new MutationObserver(update);
    gestures.observe(view, { attributes: true, attributeFilter: ['data-gesturing'] });
    // After the box's own scroll into view, which runs a frame after it is selected.
    let inner = 0;
    const frame = requestAnimationFrame(() => (inner = requestAnimationFrame(settle)));
    return () => {
      view.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      resizes.disconnect();
      gestures.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(inner);
    };
  });

  /** Focus is inside the bar (kept by hand: removing a focused element fires no event to read it from). */
  let focusInside = false;

  /** Focus leaves the bar for its box, or the text being typed in, if it was inside the bar. */
  function giveFocusBack(el: HTMLElement) {
    if (!el.contains(document.activeElement)) return;
    if (!backToTyping()) anchor?.focus({ preventScroll: true });
  }

  // The bar goes away with its box (Delete, undo) or with the selection: focus inside it would fall to the
  // page body, so it goes to the viewer, which can hold it. Never to a box: focusing one selects it, and
  // the next Delete would remove that one too.
  $effect(() => {
    const el = row;
    if (!el) return;
    const view = viewerOf(el);
    return () => {
      if (!focusInside) return;
      focusInside = false;
      // After the removal has reached the page, whichever order the teardown ran in.
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        view?.focus({ preventScroll: true });
      });
    };
  });

  function focusin(e: FocusEvent) {
    focusInside = true;
    const item = (e.target as Element).closest<HTMLElement>('[data-item]');
    if (item && row?.contains(item)) stop = item.dataset.item!;
  }

  function focusout(e: FocusEvent) {
    // Only focus moving elsewhere counts: a removal may report null, which the teardown must still see.
    // Its pop-ups live in the page's body (data-keeps-editing) and count as inside.
    const to = e.relatedTarget as Element | null;
    if (to && !row?.contains(to) && !to.closest?.('[data-keeps-editing]')) focusInside = false;
  }

  function keydown(e: KeyboardEvent) {
    // Not typing: Escape goes back to the box (still selected); the next one, from the box, deselects.
    if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && editor.editing === null && anchor) {
      e.preventDefault();
      anchor.focus({ preventScroll: true });
      return;
    }
    // The size field has no data-item: its keys are its own, but underline is the box's, and the browser's
    // own Cmd+U or Ctrl+U (View Source in Firefox) must never run.
    if ((e.target as Element).closest('input') && !e.isComposing && matchShortcut(e, navigator.platform) === 'underline') {
      e.preventDefault();
      toggleUnderline();
      return;
    }
    rovingKeydown(e, row!);
  }

  function sizeInput(e: Event & { currentTarget: HTMLInputElement }) {
    if (!style) return;
    const size = Number(e.currentTarget.value);
    if (e.currentTarget.value !== '' && size >= SIZE_MIN && size <= SIZE_MAX) setStyle({ size }, 'size');
  }

  // Leaving the field: an out of range size becomes the nearest allowed one, anything else what it was.
  function sizeChange(e: Event & { currentTarget: HTMLInputElement }) {
    const input = e.currentTarget;
    if (!style) return;
    const size = Number(input.value);
    if (input.value !== '' && Number.isFinite(size)) setStyle({ size: Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(size * 10) / 10)) }, 'size');
    input.value = String(style.size);
  }

  function step(by: number) {
    if (!style) return;
    setStyle({ size: stepSize(style.size, by < 0 ? -1 : 1, SIZE_MIN, SIZE_MAX) }, 'size');
  }
</script>

{#snippet rotateButtons()}
  <div class="group" role="group" aria-label={copy.rotateHandle}>
    <button
      type="button"
      class="icon"
      data-item="rotate-left"
      tabindex={tab('rotate-left')}
      aria-label={copy.rotateLeft}
      title={copy.rotateLeft}
      onpointerdown={keepTyping}
      onclick={() => rotateBy(-90)}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path d="M4.5 5v4.5H9M5.2 9.5A7.5 7.5 0 1 1 4.5 12" />
      </svg>
    </button>
    <button
      type="button"
      class="icon"
      data-item="rotate-right"
      tabindex={tab('rotate-right')}
      aria-label={copy.rotateRight}
      title={copy.rotateRight}
      onpointerdown={keepTyping}
      onclick={() => rotateBy(90)}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        <path d="M19.5 5v4.5H15M18.8 9.5A7.5 7.5 0 1 0 19.5 12" />
      </svg>
    </button>
  </div>
{/snippet}

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  bind:this={row}
  class="format-bar"
  role="toolbar"
  aria-label={edited ? copy.editedTextFormat : comment ? copy.commentFormat : style ? copy.formatBarLabel : shape ? copy.shapeBarLabel : pen ? copy.drawingFormat : mark ? copy.markupFormat : redact ? (redact.kind === 'whiteout' ? copy.whiteoutFormat : copy.redactFormat) : copy.itemBarLabel}
  data-keeps-editing
  onfocusin={focusin}
  onfocusout={focusout}
  onkeydown={keydown}
  onclick={(e) => e.stopPropagation()}
>
  {#if style}
    <div class="group">
      {#if !edited}
        <FontMenu value={style.font} tabindex={tab('font')} onpick={(font) => setStyle({ font })} />
      {:else if substitute}
        <span class="font-note" data-font-note title={substitute.text}
          >{substitute.font}<span class="visually-hidden">: {substitute.text}</span></span
        >
      {/if}
      <div class="size">
        <button
          type="button"
          class="icon"
          data-item="smaller"
          tabindex={tab('smaller')}
          aria-label={copy.propSizeDown}
          title={copy.propSizeDown}
          onpointerdown={keepTyping}
          onclick={() => step(-1)}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 8h10" /></svg>
        </button>
        <input
          tabindex="0"
          type="number"
          inputmode="decimal"
          aria-label={copy.propSize}
          min={SIZE_MIN}
          max={SIZE_MAX}
          step="1"
          value={style.size}
          oninput={sizeInput}
          onchange={sizeChange}
        />
        <button
          type="button"
          class="icon"
          data-item="larger"
          tabindex={tab('larger')}
          aria-label={copy.propSizeUp}
          title={copy.propSizeUp}
          onpointerdown={keepTyping}
          onclick={() => step(1)}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 8h10M8 3v10" /></svg>
        </button>
      </div>
    </div>

    {#if !edited}
    <span class="sep" aria-hidden="true"></span>

    <div class="group" role="group" aria-label={copy.propStyle}>
      <button
        type="button"
        class="icon toggle letter"
        data-item="bold"
        tabindex={tab('bold')}
        aria-pressed={style.bold}
        aria-label={copy.propBold}
        title={copy.propBold}
        onpointerdown={keepTyping}
        onclick={() => setStyle({ bold: !style.bold })}
      >
        <span class="b" aria-hidden="true">B</span>
      </button>
      <button
        type="button"
        class="icon toggle letter"
        data-item="italic"
        tabindex={tab('italic')}
        aria-pressed={italicAvailable && style.italic}
        aria-disabled={!italicAvailable}
        aria-label={copy.propItalic}
        title={italicAvailable ? copy.propItalic : copy.propNoItalic}
        onpointerdown={keepTyping}
        onclick={() => italicAvailable && setStyle({ italic: !style.italic })}
      >
        <span class="i" aria-hidden="true">I</span>
      </button>
      <button
        type="button"
        class="icon toggle letter"
        data-item="underline"
        tabindex={tab('underline')}
        aria-pressed={style.underline}
        aria-label={copy.propUnderline}
        title={copy.propUnderline}
        onpointerdown={keepTyping}
        onclick={() => setStyle({ underline: !style.underline })}
      >
        <span class="u" aria-hidden="true">U</span>
      </button>
    </div>

    <span class="sep" aria-hidden="true"></span>

    <div class="group" role="group" aria-label={copy.propAlignment}>
      {#each ALIGNS as align (align.value)}
        <button
          type="button"
          class="icon toggle"
          data-item="align-{align.value}"
          tabindex={tab(`align-${align.value}`)}
          aria-pressed={style.align === align.value}
          aria-label={align.label}
          title={align.label}
          onpointerdown={keepTyping}
          onclick={() => setStyle({ align: align.value })}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            {#each [14, 9, 14, 9] as width, i (i)}
              <path d="M{align.value === 'left' ? 5 : align.value === 'right' ? 19 - width : 12 - width / 2} {6 + i * 4}h{width}" />
            {/each}
          </svg>
        </button>
      {/each}
    </div>
    {/if}

    <span class="sep" aria-hidden="true"></span>

    <div class="group">
      <ColourPicker color={text?.color ?? ''} tabindex={tab('colour')} onsettle={sealHistory} onpick={(c, key) => c && setColor(c, key)} />
    </div>

    {#if comment}
      <span class="sep" aria-hidden="true"></span>

      <div class="group">
        <ColourPicker
          color={comment.fill}
          tabindex={tab('bubble')}
          label={copy.bubbleColour}
          item="bubble"
          swatches={BUBBLE_SWATCHES}
          onsettle={sealHistory}
          onpick={(c, key) => c && setBubbleFill(c, key)}
        />
      </div>
    {/if}
  {:else if marked}
    <div class="group">
      <ColourPicker
        color={marked.stroke}
        tabindex={tab('stroke')}
        label={copy.lineColour}
        item="stroke"
        onsettle={sealHistory}
        onpick={(stroke, key) => stroke && setShapeStyle({ stroke }, key)}
      />
      <ThicknessMenu value={marked.thickness} tabindex={tab('thickness')} onpick={(thickness) => setShapeStyle({ thickness })} />
      {#if marked.type === 'shape'}
        <ColourPicker
          color={marked.fill}
          tabindex={tab('fill')}
          label={copy.fillColour}
          item="fill"
          onsettle={sealHistory}
          allowNone
          onpick={(fill, key) => setShapeStyle({ fill }, key)}
        />
      {/if}
    </div>

    {#if !line}
      <span class="sep" aria-hidden="true"></span>

      {@render rotateButtons()}
    {/if}
  {:else if pen}
    <div class="group">
      <ColourPicker
        color={pen.color}
        tabindex={tab('colour')}
        label={copy.colour}
        swatches={pen.highlighter ? HIGHLIGHT_SWATCHES : TEXT_SWATCHES}
        onsettle={sealHistory}
        onpick={(color, key) => color && setPenStyle({ color }, key)}
      />
      <ThicknessMenu
        value={pen.thickness}
        tabindex={tab('thickness')}
        weights={pen.highlighter ? HIGHLIGHTER_THICKNESSES : PEN_THICKNESSES}
        label={copy.thickness}
        valueLabel={copy.thicknessValue}
        onpick={(thickness) => setPenStyle({ thickness })}
      />
    </div>

    <span class="sep" aria-hidden="true"></span>

    {@render rotateButtons()}
  {:else if mark}
    <div class="group">
      <ColourPicker
        color={mark.color}
        tabindex={tab('colour')}
        label={copy.colour}
        swatches={mark.kind === 'highlight' ? HIGHLIGHT_SWATCHES : TEXT_SWATCHES}
        onsettle={sealHistory}
        onpick={(color, key) => color && setMarkupColor(color, key)}
      />
    </div>
  {:else if redact}
    {#if redact.kind === 'redact'}
      <div class="group">
        <ColourPicker
          color={redact.fill}
          tabindex={tab('fill')}
          label={copy.fillColour}
          item="fill"
          onsettle={sealHistory}
          onpick={(fill, key) => fill && setRedactFill(fill, key)}
        />
      </div>
    {/if}
  {:else}
    {@render rotateButtons()}

    {#if obj.type === 'ink'}
      <span class="sep" aria-hidden="true"></span>

      <div class="group" role="group" aria-label={copy.inkColour}>
        {#each INK_COLOURS as colour, i (colour)}
          <button
            type="button"
            class="icon swatch"
            data-item="ink-{i}"
            tabindex={tab(`ink-${i}`)}
            aria-pressed={obj.color.toUpperCase() === colour}
            aria-label={INK_NAMES[i]}
            title={INK_NAMES[i]}
            style:--swatch={colour}
            onpointerdown={keepTyping}
            onclick={() => setInkColor(colour)}
          ></button>
        {/each}
      </div>
    {/if}
  {/if}

  <!-- A Whiteout has nothing before Delete. -->
  {#if !redact || redact.kind === 'redact'}
    <span class="sep" aria-hidden="true"></span>
  {/if}

  <div class="group">
    <button
      type="button"
      class="delete"
      data-item="delete"
      tabindex={tab('delete')}
      aria-label={deleteLabel}
      title={deleteLabel}
      onpointerdown={keepTyping}
      onclick={() => removeSelected()}
    >
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
        {#if edited}
          <path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5M12 8v4l2.5 1.5" />
        {:else}
          <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 10.5v5M13.5 10.5v5" />
        {/if}
      </svg>
    </button>
  </div>

  <!-- A mark belongs to its text and never moves: no Move buttons. -->
  {#if !mark}
    <span class="sep nudge-sep" aria-hidden="true"></span>

    <!-- Phones: buttons to move the box a point at a time (arrow keys do that elsewhere). -->
    <div class="group nudges" role="group" aria-label={copy.nudgeLabel}>
      {#each NUDGES as n (n.key)}
        <button
          type="button"
          class="icon"
          data-item="move-{n.key}"
          tabindex={tab(`move-${n.key}`)}
          aria-label={n.label}
          title={n.label}
          onpointerdown={keepTyping}
          onclick={() => nudge(n.dx, n.dy)}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path d={n.path} /></svg>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  /*
   * One line of controls, one height (--control: 36 px beside a box, 44 px on phones), the top bar's
   * radius, tints and separators. Phones first: docked over the bottom tool bar, scrolling sideways.
   * Always fixed: placed from its box's rectangle on wide screens (see place), above the tools on phones.
   */
  .format-bar {
    --control: 44px;
    position: fixed;
    z-index: 5;
    left: 0;
    right: 0;
    /* Above any PWA message, which sits in flow just over the tools, so the bar never hides its button. */
    bottom: calc(var(--editor-bottom-bar) + var(--pwa-space, 0px) + env(safe-area-inset-bottom));
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.25rem calc(0.5rem + env(safe-area-inset-right)) 0.25rem calc(0.5rem + env(safe-area-inset-left));
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    overscroll-behavior-x: contain;
    background: var(--surface);
    border-top: 1px solid var(--border);
    color: var(--text);
    font-size: 0.9375rem;
    cursor: default;
  }

  .format-bar::-webkit-scrollbar {
    display: none;
  }

  .group {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }

  .sep {
    flex: none;
    width: 1px;
    height: 1.5rem;
    background: var(--border);
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  button[aria-disabled='true'] {
    cursor: not-allowed;
  }

  .icon {
    flex: none;
    width: var(--control);
    height: var(--control);
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: transparent;
  }

  .icon svg,
  .delete svg {
    display: block;
  }

  .icon:hover:not([aria-disabled='true']),
  .delete:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }

  .icon:active:not([aria-disabled='true']),
  .delete:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, currentColor 16%, transparent);
  }

  .icon[aria-disabled='true'] {
    color: var(--muted);
    opacity: 0.55;
  }

  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* Pressed stays ink in every state, as the top bar's tools. */
  .toggle[aria-pressed='true'] {
    background: var(--ink);
    color: var(--on-ink);
  }

  .toggle[aria-pressed='true']:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 86%, var(--surface));
  }

  .toggle[aria-pressed='true']:active:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--ink) 78%, var(--surface));
  }

  /* A round chip of the ink inside the square target; the chosen one gets a caramel ring, as in the colour pop-up. */
  .swatch {
    position: relative;
  }

  .swatch::before {
    content: '';
    position: absolute;
    inset: calc(50% - 10px);
    border-radius: 50%;
    background: var(--swatch);
    box-shadow: inset 0 0 0 1px rgb(var(--shadow) / 0.35);
  }

  .swatch[aria-pressed='true']::after {
    content: '';
    position: absolute;
    inset: calc(50% - 14px);
    border-radius: 50%;
    border: 2px solid var(--accent);
  }

  /* B, I and U set in type, in the interface font. */
  .letter span {
    font-size: 18px;
    line-height: 1;
  }

  .b {
    font-weight: 700;
  }

  .i {
    font-style: italic;
    font-weight: 500;
  }

  /* The underline is drawn, not text-decoration, so the letter sits on B's and I's baseline in every engine. */
  .u {
    position: relative;
    font-weight: 500;
  }

  .u::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 1.5px;
    background: currentColor;
  }

  /* Forced colours drop background colours, so the rule is drawn in the system text colour. */
  @media (forced-colors: active) {
    .u::after {
      background: CanvasText;
    }
  }

  /* Smaller, the size and Larger as one field; on phones its border sits outside the 44 px buttons. */
  .size {
    flex: none;
    box-sizing: border-box;
    height: calc(var(--control) + 2px);
    display: flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
  }

  .size:hover {
    border-color: color-mix(in srgb, var(--text) 30%, var(--border));
  }

  .size .icon {
    border-radius: 9px;
  }

  .size input {
    box-sizing: border-box;
    width: 2.25rem;
    height: calc(var(--control) - 10px);
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    /* 16 px, so iOS doesn't zoom the page when the field takes focus. */
    font: inherit;
    font-size: 1rem;
    font-variant-numeric: tabular-nums;
    text-align: center;
    -moz-appearance: textfield;
    appearance: textfield;
  }

  .size input::-webkit-inner-spin-button,
  .size input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .size input:focus-visible {
    outline-offset: 1px;
  }

  /* Just the icon; its name is its label. */
  .delete {
    flex: none;
    width: var(--control);
    height: var(--control);
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--danger);
  }

  /* Wide screens: a card floating beside its box, placed by script (hidden until it is), no Move buttons (the arrow keys move a box). */
  @media (min-width: 768px) {
    .format-bar {
      --control: 36px;
      visibility: hidden;
      left: auto;
      right: auto;
      bottom: auto;
      width: max-content;
      max-width: calc(100vw - 1rem);
      gap: 0.625rem;
      padding: 0.375rem 0.75rem;
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: 0 10px 28px rgb(var(--shadow) / 0.18);
    }

    /* The field is one control tall, its buttons inside the border. */
    .size {
      height: var(--control);
    }

    .size .icon {
      width: calc(var(--control) - 2px);
      height: calc(var(--control) - 2px);
    }

    .nudges,
    .nudge-sep {
      display: none;
    }
  }

  /* The font an edited line is drawn in when it isn't the page's own: text, not a control. */
  .font-note {
    display: inline-flex;
    align-items: center;
    min-height: var(--control, 36px);
    padding: 0 0.375rem;
    font-size: 0.8125rem;
    color: var(--muted);
    white-space: nowrap;
    cursor: help;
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
</style>
