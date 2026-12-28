<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts" module>
  /** Counts the focuses of any field, so one stretch of typing in a field is one undo step. */
  let focuses = 0;
</script>

<script lang="ts">
  import copy from '../app/copy';
  import { session } from '../app/session.svelte';
  import { editor } from '../edit/editor.svelte';
  import { sealFieldTyping, setFieldValue } from '../edit/actions';
  import type { FormField, FormWidget } from '../engine/types';
  import { combStyle, fieldFontSize, fontFamily, listRows } from './look';

  type Props = {
    /** The page, 0-based. */
    index: number;
    /** CSS pixels per point. */
    scale: number;
  };

  let { index, scale }: Props = $props();

  /** Radio buttons of one field share a group; the document's number keeps two documents' groups apart. */
  const docId = $derived(session.state.kind === 'ready' ? session.state.docId : 0);

  /** One widget of a field on this page, with what its control is sized by. */
  type Placed = {
    field: FormField;
    widget: FormWidget;
    key: string;
    /** The control's element id (a radio group names its buttons by it). */
    id: string;
    widthPt: number;
    heightPt: number;
    /** The text size in points. */
    size: number;
    /** The state name this widget turns the field to when on (checkbox, radio). */
    on: string;
    /** One comb cell's width in CSS pixels. */
    cell: number;
  };
  const placed = $derived(
    session.fields
      .flatMap((field, f) =>
        field.widgets.map((widget, i): Placed => {
          const widthPt = widget.rect[2] - widget.rect[0];
          const heightPt = widget.rect[3] - widget.rect[1];
          return {
            field,
            widget,
            key: `${field.name}\u0000${i}`,
            id: `leaflet-field-${docId}-${f}-${i}`,
            widthPt,
            heightPt,
            size: fieldFontSize(field, heightPt),
            on: widget.on ?? 'Yes',
            cell: combStyle(widthPt, field.maxLen) * scale,
          };
        }),
      )
      .filter((p) => p.widget.page === index),
  );

  /**
   * A radio button's widgets sit apart on the page, so each radio field with buttons here gets a hidden
   * `radiogroup` that owns them: it names the group and says whether an answer is required.
   */
  const groups = $derived.by(() => {
    const byField = new Map<FormField, string[]>();
    for (const p of placed) {
      if (p.field.kind !== 'radio') continue;
      byField.set(p.field, [...(byField.get(p.field) ?? []), p.id]);
    }
    return [...byField].map(([field, ids]) => ({ field, owns: ids.join(' ') }));
  });

  /** The value shown: what was typed, else what the file has. */
  const valueOf = (field: FormField) => session.edits.fieldValue(field.name) ?? field.value;

  /** True when the shown value is one of the field's options. */
  const offered = (field: FormField) => field.options.some((o) => o.value === valueOf(field));

  let serial = 0;
  const mergeKey = (field: FormField) => `field:${field.name}:${serial}`;
  const onfocus = () => void (serial = ++focuses);

  /** A check mark in `color`, as an inline picture (a data: image, so nothing is fetched). */
  function checkMark(color: string): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3 8.5l3.5 3.5L13 4.5" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  /** A change typed into a text control. A value the model refuses (too long) puts the control back to what the model holds, so screen and saved file never disagree. */
  function typed(field: FormField, el: HTMLInputElement | HTMLTextAreaElement) {
    if (!setFieldValue(field.name, el.value, mergeKey(field))) el.value = valueOf(field);
  }

  /** The control's accessible name: the field's label, with the widget's state when the field has several (radio buttons, a checkbox name shared). */
  function nameOf(field: FormField, on: string): string {
    return field.widgets.length > 1 ? copy.fieldOption(field.label, on) : field.label;
  }

  /** Undo and redo are the document's, never the field's own. */
  function onbeforeinput(e: InputEvent) {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') e.preventDefault();
  }
</script>

<div class="fields">
  {#each placed as { field, widget, key, id, widthPt, heightPt, size, on, cell } (key)}
    <label
      class={['field', { select: editor.tool === 'select' }]}
      data-field={field.name}
      style:left="{widget.rect[0] * scale}px"
      style:top="{widget.rect[1] * scale}px"
      style:width="{widthPt * scale}px"
      style:height="{heightPt * scale}px"
      style:--ink={field.color}
      style:--size="{size * scale}px"
      style:--family={fontFamily(field.comb ? 'mono' : field.font)}
      style:--align={field.align}
    >
      {#if field.kind === 'text' && field.multiline}
        <textarea
          class="control text multiline"
          data-form-field
          aria-label={field.label}
          title={field.label}
          aria-required={field.required ? 'true' : undefined}
          maxlength={field.maxLen > 0 ? field.maxLen : undefined}
          autocomplete={field.password ? 'new-password' : 'off'}
          spellcheck={field.comb ? false : undefined}
          value={valueOf(field)}
          {onfocus}
          {onbeforeinput}
          oninput={(e) => typed(field, e.currentTarget)}
          onblur={sealFieldTyping}
        ></textarea>
      {:else if field.kind === 'text'}
        <input
          class={['control', 'text', { comb: field.comb && field.maxLen > 0 }]}
          style:--cell="{cell}px"
          type={field.password ? 'password' : 'text'}
          data-form-field
          aria-label={field.label}
          title={field.label}
          aria-required={field.required ? 'true' : undefined}
          maxlength={field.maxLen > 0 ? field.maxLen : undefined}
          autocomplete={field.password ? 'new-password' : 'off'}
          spellcheck={field.comb ? false : undefined}
          value={valueOf(field)}
          {onfocus}
          {onbeforeinput}
          oninput={(e) => typed(field, e.currentTarget)}
          onblur={sealFieldTyping}
        />
      {:else if field.kind === 'checkbox'}
        <input
          class="control checkbox"
          style:--mark={checkMark(field.color)}
          type="checkbox"
          data-form-field
          aria-label={nameOf(field, on)}
          title={nameOf(field, on)}
          aria-required={field.required ? 'true' : undefined}
          checked={valueOf(field) === on}
          onchange={(e) => setFieldValue(field.name, e.currentTarget.checked ? on : 'Off')}
        />
      {:else if field.kind === 'radio'}
        <input
          class="control radio"
          {id}
          type="radio"
          name="leaflet-field-{docId}-{field.name}"
          value={on}
          data-form-field
          aria-label={nameOf(field, on)}
          title={nameOf(field, on)}
          checked={valueOf(field) === on}
          onchange={() => setFieldValue(field.name, on)}
        />
      {:else if field.kind === 'combo' || field.kind === 'list'}
        <select
          class="control choice"
          data-form-field
          aria-label={field.label}
          title={field.label}
          aria-required={field.required ? 'true' : undefined}
          size={field.kind === 'list' ? listRows(heightPt, size) : undefined}
          value={valueOf(field)}
          onchange={(e) => setFieldValue(field.name, e.currentTarget.value)}
        >
          <option value="">{''}</option>
          {#if valueOf(field) !== '' && !offered(field)}
            <option value={valueOf(field)}>{valueOf(field)}</option>
          {/if}
          {#each field.options as option, i (i)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      {/if}
    </label>
  {/each}
  {#each groups as { field, owns } (field.name)}
    <div class="group" role="radiogroup" aria-label={field.label} aria-required={field.required ? 'true' : undefined} aria-owns={owns}></div>
  {/each}
</div>

<style>
  /* Under every object of the page (which come later in the layer), over the page's own pixels. */
  .fields {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
  }

  /* Only for assistive technology: the group a field's radio buttons belong to. */
  .group {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    border: 0;
  }

  .field {
    position: absolute;
    display: block;
    margin: 0;
    pointer-events: none;
  }

  /* With a tool armed a press on a field is the page's (a box can be placed over it). */
  .field.select {
    pointer-events: auto;
  }

  /* The hit area: at least 44 px square around the control, under every control so a neighbour's never takes a press. */
  .field::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: max(100%, 44px);
    height: max(100%, 44px);
    transform: translate(-50%, -50%);
    z-index: 0;
  }

  .control {
    position: relative;
    z-index: 1;
    display: block;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    margin: 0;
    border: none;
    border-radius: 0;
    background-color: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--ink);
    font-family: var(--family);
    font-size: var(--size);
    resize: none;
  }

  .control:hover {
    background-color: color-mix(in srgb, var(--accent) 18%, transparent);
  }

  .control:focus,
  .control:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 0;
  }

  .text {
    padding: 0 2px;
    text-align: var(--align);
  }

  .multiline {
    padding: 2px;
    line-height: 1.15;
    overflow: auto;
  }

  /* One character to a cell: monospace, spread by the cell's width. */
  .comb {
    padding: 0;
    padding-left: calc((var(--cell) - 1ch) / 2);
    letter-spacing: calc(var(--cell) - 1ch);
    text-align: left;
    overflow: hidden;
  }

  .choice {
    padding: 0 2px;
  }

  .choice option {
    color: CanvasText;
    background-color: Canvas;
  }

  .checkbox,
  .radio {
    -webkit-appearance: none;
    appearance: none;
    padding: 0;
    cursor: pointer;
  }

  .checkbox:checked {
    background-image: var(--mark);
    background-repeat: no-repeat;
    background-position: center;
    background-size: 90% 90%;
  }

  .radio {
    border-radius: 50%;
  }

  .radio:checked {
    background-image: radial-gradient(circle, var(--ink) 0 38%, transparent 42%);
  }

  /* Forced colours (Windows high contrast) replace the tint and the picture colours: draw every control with system
     colours, and the check and the dot as shapes that follow CanvasText, so they stay visible. */
  @media (forced-colors: active) {
    .control {
      border: 1px solid CanvasText;
      background-color: Canvas;
      color: CanvasText;
    }

    .control:focus,
    .control:focus-visible {
      outline: 2px solid Highlight;
    }

    .checkbox,
    .radio {
      forced-color-adjust: none;
    }

    .checkbox:checked {
      background-image: linear-gradient(CanvasText, CanvasText);
      background-size: 60% 60%;
    }

    .radio:checked {
      background-image: radial-gradient(circle, CanvasText 0 38%, transparent 42%);
    }
  }
</style>
