// SPDX-License-Identifier: AGPL-3.0-only
// Form fields (AcroForm), read on the worker side: which fields a user can fill, and how they look.
import { PDFWidget, type PDFDocument, type PDFObject } from 'mupdf';
import { parseFormValue } from './objects';
import { arrayOf, direct, items, terminalField } from './pdfobj';
import type { FieldKind, FormField, FormValue, FormWidget } from './types';

/** Annotation flag bits (PDF 32000, table 165): Hidden and NoView. */
const FLAG_HIDDEN = 2;
const FLAG_NO_VIEW = 32;

const KINDS: Record<string, FieldKind> = {
  text: 'text',
  checkbox: 'checkbox',
  radiobutton: 'radio',
  combobox: 'combo',
  listbox: 'list',
};

/** The kind of field Leaflet fills for a MuPDF field type, or null for one it leaves as the page draws it. */
function kindOf(widget: PDFWidget): FieldKind | null {
  return KINDS[widget.getFieldType()] ?? null;
}

/**
 * True for a widget Leaflet shows a control for: a text, check box, radio button, combo box or
 * single-select list box field that is not read-only (or a file select), not hidden and has an area.
 * Signatures, push buttons and multi-select list boxes are left as the page draws them. Anything
 * that throws (a damaged widget) reads as false.
 */
export function isFillable(widget: PDFWidget): boolean {
  try {
    const kind = kindOf(widget);
    if (!kind) return false;
    const flags = widget.getFieldFlags();
    if (kind === 'text' && flags & PDFWidget.TX_FIELD_IS_FILE_SELECT) return false;
    if (kind === 'list' && flags & PDFWidget.CH_FIELD_IS_MULTI_SELECT) return false;
    if (widget.isReadOnly()) return false;
    if (widget.getFlags() & (FLAG_HIDDEN | FLAG_NO_VIEW)) return false;
    const [x0, y0, x1, y1] = widget.getRect();
    return x1 - x0 > 0 && y1 - y0 > 0;
  } catch {
    return false;
  }
}

/** A name from /AP /N (then /AP /D) other than Off: the state a checkbox or radio button has when on. */
function appearanceOnState(widget: PDFWidget): string | null {
  const ap = direct(widget.getObject().get('AP'));
  if (!ap.isDictionary()) return null;
  for (const key of ['N', 'D']) {
    const entry = ap.get(key);
    // A stream is the appearance itself (not a table of states), whose keys are not state names.
    // Asked of the reference: a resolved stream is only its dictionary.
    if (entry.isStream()) continue;
    const states = direct(entry);
    if (!states.isDictionary()) continue;
    let found: string | null = null;
    states.forEach((_value: PDFObject, name: number | string) => {
      if (found === null && name !== 'Off') found = String(name);
    });
    if (found !== null) return found;
  }
  return null;
}

/** For a checkbox or radio button its on-state name (`Yes` when the file names none); null for other kinds. */
export function onState(widget: PDFWidget): string | null {
  let kind: FieldKind | null;
  try {
    kind = kindOf(widget);
  } catch {
    return null;
  }
  if (kind !== 'checkbox' && kind !== 'radio') return null;
  try {
    return appearanceOnState(widget) ?? 'Yes';
  } catch {
    return 'Yes';
  }
}

const ALIGNS: FormField['align'][] = ['left', 'center', 'right'];

const hex = (n: number): string =>
  Math.round(Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0)) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();

/** A /DA colour (grey, RGB or CMYK, 0 to 1) as `#RRGGBB`; black for anything else. */
function colourOf(color: number[]): string {
  if (color.length === 1) return `#${hex(color[0]).repeat(3)}`;
  if (color.length === 3) return `#${hex(color[0])}${hex(color[1])}${hex(color[2])}`;
  if (color.length === 4) {
    const [c, m, y, k] = color;
    return `#${hex((1 - c) * (1 - k))}${hex((1 - m) * (1 - k))}${hex((1 - y) * (1 - k))}`;
  }
  return '#000000';
}

/** The font family a /DA font name asks for: Times-like serif, Courier-like monospace, else sans. */
function familyOf(font: string): FormField['font'] {
  if (/^(ti|times)/i.test(font)) return 'serif';
  if (/^(co|cour)/i.test(font)) return 'mono';
  return 'sans';
}

/** A checkbox's or radio button's state as a name without a slash: `Off` when it has none. */
function stateOf(value: string): string {
  const name = value.startsWith('/') ? value.slice(1) : value;
  return name === '' ? 'Off' : name;
}

function optionsOf(widget: PDFWidget): FormField['options'] {
  const exports = widget.getOptions(true);
  const labels = widget.getOptions(false);
  return exports.map((value, i) => ({ value, label: labels[i] ?? value }));
}

/** The field a widget belongs to, with its first widget's properties. */
function fieldOf(widget: PDFWidget, kind: FieldKind): FormField {
  const appearance = widget.getDefaultAppearance();
  const value = widget.getValue();
  return {
    name: widget.getName(),
    label: widget.getLabel(),
    kind,
    value: kind === 'checkbox' || kind === 'radio' ? stateOf(value) : kind === 'text' ? value.replace(/\r\n?/g, '\n') : value,
    required: (widget.getFieldFlags() & PDFWidget.FIELD_IS_REQUIRED) !== 0,
    multiline: kind === 'text' && widget.isMultiline(),
    password: kind === 'text' && widget.isPassword(),
    comb: kind === 'text' && widget.isComb(),
    maxLen: kind === 'text' ? Math.max(0, widget.getMaxLen()) : 0,
    options: kind === 'combo' || kind === 'list' ? optionsOf(widget) : [],
    size: Number.isFinite(appearance.size) ? Math.max(0, appearance.size) : 0,
    color: colourOf(appearance.color),
    font: familyOf(appearance.font),
    align: ALIGNS[widget.getQuadding()] ?? 'left',
    widgets: [],
  };
}

/**
 * The on-state a check box or radio widget shows through its /AS (a name other than Off that is also the
 * widget's own on-state), or null. Used for a field that has no /V, which MuPDF reads as empty.
 */
function shownState(widget: PDFWidget, on: string | null): string | null {
  const as = widget.getObject().get('AS');
  if (!as.isName()) return null;
  const name = as.asName();
  return name !== 'Off' && name === on ? name : null;
}

/** The widget's page, rectangle (view space, ordered) and on-state. */
function widgetOf(page: number, widget: PDFWidget): FormWidget {
  const [x0, y0, x1, y1] = widget.getRect();
  return { page, rect: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], on: onState(widget) };
}

function hasFields(doc: PDFDocument): boolean {
  try {
    const fields = direct(doc.getTrailer().get('Root', 'AcroForm', 'Fields'));
    return fields.isArray() && fields.length > 0;
  } catch {
    return false;
  }
}

/** The fillable fields and the object numbers of exactly the widgets they list (see `readFormWidgets`). */
export type FormWidgets = { fields: FormField[]; widgets: Set<number> };

/**
 * The fillable fields of a document, grouped by fully qualified name in the order first seen (page,
 * then widget order): same-named widgets, on one page or several, are one field. A widget of another
 * kind than its field's first is left out, as is one that can't be read. Gives no fields at once for
 * a document with no /AcroForm /Fields. Every page is destroyed; a page that throws is skipped.
 * `widgets` holds the object number of every widget a field lists (a widget that is a direct object has
 * none and is not counted): a render hides exactly these, so a widget with no control stays drawn.
 */
export function readFormWidgets(doc: PDFDocument): FormWidgets {
  const byName = new Map<string, FormField>();
  const widgets = new Set<number>();
  // Check boxes and radio buttons whose /V is missing or empty (MuPDF reads ''): a widget's /AS may still show them on.
  const unsettled = new Set<string>();
  if (!hasFields(doc)) return { fields: [], widgets };
  let count = 0;
  try {
    count = doc.countPages();
  } catch {
    return { fields: [], widgets };
  }
  for (let index = 0; index < count; index++) {
    let page;
    try {
      page = doc.loadPage(index);
    } catch {
      continue;
    }
    try {
      for (const widget of page.getWidgets()) {
        try {
          if (!isFillable(widget)) continue;
          const kind = kindOf(widget);
          if (!kind) continue;
          const name = widget.getName();
          const existing = byName.get(name);
          if (existing && existing.kind !== kind) continue;
          // Everything that can throw comes before anything is added, so a widget is listed whole or not at all.
          const entry = widgetOf(index, widget);
          const field = existing ?? fieldOf(widget, kind);
          const object = widget.getObject();
          const number = object.isIndirect() ? object.asIndirect() : null;
          const ticked = !existing && (kind === 'checkbox' || kind === 'radio') && widget.getValue() === '';
          const shown = unsettled.has(name) || ticked ? shownState(widget, entry.on) : null;
          field.widgets.push(entry);
          if (!existing) byName.set(name, field);
          if (ticked) unsettled.add(name);
          if (unsettled.has(name) && shown !== null) {
            field.value = shown;
            unsettled.delete(name);
          }
          if (number !== null) widgets.add(number);
        } catch {
          // A widget MuPDF can't read is left as the page draws it.
        }
      }
    } catch {
      // A page whose widgets can't be listed is skipped.
    } finally {
      page.destroy();
    }
  }
  return { fields: [...byName.values()], widgets };
}

/** The fillable fields of a document (`readFormWidgets`' `fields`). */
export function readForm(doc: PDFDocument): FormField[] {
  return readFormWidgets(doc).fields;
}

/** A checkbox's or radio button's state: `/V` on its field, `/AS` on the widget (its on-state when that is the value, else Off). */
function writeState(doc: PDFDocument, widget: PDFWidget, value: string, on: string | null): void {
  terminalField(widget.getObject()).put('V', doc.newName(value));
  widget.getObject().put('AS', doc.newName(on !== null && on === value ? on : 'Off'));
}

/**
 * For every wanted name, its kind (that of the first fillable widget, as `readForm` takes it) and the
 * on-states of its checkbox or radio widgets on every page.
 */
function scanFields(doc: PDFDocument, wanted: ReadonlySet<string>): { kinds: Map<string, FieldKind>; states: Map<string, Set<string>> } {
  const states = new Map<string, Set<string>>();
  const kinds = new Map<string, FieldKind>();
  const count = doc.countPages();
  for (let index = 0; index < count; index++) {
    let page;
    try {
      page = doc.loadPage(index);
    } catch {
      continue;
    }
    try {
      if (direct(page.getObject().get('Annots')).isNull()) continue;
      for (const widget of page.getWidgets()) {
        try {
          if (!isFillable(widget)) continue;
          const name = widget.getName();
          if (!wanted.has(name)) continue;
          const kind = kindOf(widget);
          if (kind && !kinds.has(name)) kinds.set(name, kind);
          const on = onState(widget);
          if (on === null || kinds.get(name) !== kind) continue;
          const set = states.get(name) ?? new Set<string>();
          set.add(on);
          states.set(name, set);
        } catch {
          // A widget that can't be read has no state to offer.
        }
      }
    } catch {
      // A page whose widgets can't be listed offers none.
    } finally {
      page.destroy();
    }
  }
  return { kinds, states };
}

/** The text a text field is given: newlines as spaces unless it is multi-line, cut to its maximum length. */
function textFor(widget: PDFWidget, value: string): string {
  let text = widget.isMultiline() ? value : value.replace(/\n/g, ' ');
  const max = widget.getMaxLen();
  if (max > 0) text = Array.from(text).slice(0, max).join('');
  return text;
}

/** What a choice field is set to: the display text to draw and the export value to store, or null to skip. */
function choiceFor(widget: PDFWidget, value: string): { label: string; value: string } | null {
  const exports = widget.getOptions(true);
  const labels = widget.getOptions(false);
  let at = exports.indexOf(value);
  if (at < 0) at = labels.indexOf(value);
  if (at >= 0) return { label: labels[at] ?? exports[at], value: exports[at] };
  if (value === '') return { label: '', value: '' };
  // An editable combo box takes what was typed, as text.
  if (widget.getFieldType() === 'combobox' && widget.getFieldFlags() & PDFWidget.CH_FIELD_IS_EDIT) return { label: value, value };
  return null;
}

/**
 * Writes form values into the fields of `doc` (a fresh copy about to be saved): text through
 * `setTextValue` (a rich-text field's /RV is deleted), check boxes and radio buttons as `/V` on the field and `/AS` on each widget, choices
 * as their display text (so the appearance draws it) and then, once everything is drawn, their export
 * value as `/V`. Every widget of a field, on every page, gets its appearance regenerated. Values are
 * read with `parseFormValue` (the last per name wins; invalid ones are dropped); a name that is no
 * fillable field, a read-only field, a state a checkbox or radio button doesn't have, an option a choice
 * doesn't offer and anything MuPDF refuses are skipped, one widget at a time, never failing the save. A
 * hybrid form's /XFA, which would show its old answers instead, is removed once any field was written.
 * Returns how many fields were written.
 */
export function applyFormValues(doc: PDFDocument, values: FormValue[]): number {
  const wanted = new Map<string, string>();
  for (const raw of values) {
    const parsed = parseFormValue(raw);
    if (parsed) wanted.set(parsed.name, parsed.value);
  }
  if (wanted.size === 0 || !hasFields(doc)) return 0;
  let count = 0;
  try {
    count = doc.countPages();
  } catch {
    return 0;
  }
  const { kinds, states: onStates } = scanFields(doc, new Set(wanted.keys()));
  const written = new Set<string>();
  const exports = new Map<string, { field: PDFObject; value: string }>();
  for (let index = 0; index < count; index++) {
    let page;
    try {
      page = doc.loadPage(index);
    } catch {
      continue;
    }
    try {
      if (direct(page.getObject().get('Annots')).isNull()) continue;
      let changed = false;
      for (const widget of page.getWidgets()) {
        try {
          if (!isFillable(widget)) continue;
          const name = widget.getName();
          const value = wanted.get(name);
          if (value === undefined) continue;
          const kind = kindOf(widget);
          // A widget of another kind than its field's first has no control and is left as it is.
          if (kinds.get(name) !== kind) continue;
          if (kind === 'text') {
            const text = textFor(widget, value);
            if (widget.getValue() !== text) {
              widget.setTextValue(text);
              // A rich-text field's /RV would show its old styled text instead of the new value.
              terminalField(widget.getObject()).delete('RV');
            }
          } else if (kind === 'checkbox' || kind === 'radio') {
            if (value !== 'Off' && !onStates.get(name)?.has(value)) continue;
            writeState(doc, widget, value, onState(widget));
          } else if (kind === 'combo' || kind === 'list') {
            const choice = choiceFor(widget, value);
            if (!choice) continue;
            widget.setChoiceValue(choice.label);
            if (choice.value !== choice.label) exports.set(name, { field: terminalField(widget.getObject()), value: choice.value });
          } else {
            continue;
          }
          written.add(name);
          changed = true;
          try {
            widget.update();
          } catch {
            // The value is set; a widget MuPDF can't redraw keeps its old look.
          }
        } catch {
          // A widget MuPDF can't write is skipped.
        }
      }
      if (changed) {
        try {
          page.update();
        } catch {
          // As above.
        }
      }
    } catch {
      // A page whose widgets can't be listed is skipped.
    } finally {
      page.destroy();
    }
  }
  // Choices: every appearance now shows the display text; the field holds the export value.
  for (const { field, value } of exports.values()) {
    try {
      field.put('V', doc.newString(value));
    } catch {
      // The field keeps its display text as the value.
    }
  }
  if (written.size > 0) {
    try {
      const form = doc.getTrailer().get('Root', 'AcroForm');
      if (!form.isNull()) direct(form).delete('XFA');
    } catch {
      // Nothing to remove.
    }
  }
  return written.size;
}

/**
 * Takes every widget the file doesn't show (annotation flags Hidden or NoView) out of each page's /Annots,
 * as a new array. `bake` would otherwise draw their appearance into the page.
 */
function dropUnseenWidgets(doc: PDFDocument): void {
  const count = doc.countPages();
  for (let index = 0; index < count; index++) {
    const page = doc.findPage(index);
    const annots = direct(page.get('Annots'));
    if (!annots.isArray()) continue;
    const entries = items(annots);
    const kept = entries.filter((entry) => {
      const annot = direct(entry);
      if (!annot.isDictionary()) return true;
      const subtype = direct(annot.get('Subtype'));
      if (!subtype.isName() || subtype.asName() !== 'Widget') return true;
      const flags = direct(annot.get('F'));
      return !(flags.isNumber() && (flags.asNumber() & (FLAG_HIDDEN | FLAG_NO_VIEW)) !== 0);
    });
    if (kept.length !== entries.length) page.put('Annots', arrayOf(doc, kept));
  }
}

/**
 * Bakes every widget's appearance into its page and removes the form (`/AcroForm`, with an `/XFA`
 * a hybrid form has: its answers would no longer match). Widgets the file doesn't show (Hidden or
 * NoView) are dropped first, so they are never drawn. Other annotations are left alone. A document with
 * no form is left as it is.
 */
export function flattenForm(doc: PDFDocument): void {
  const form = doc.getTrailer().get('Root', 'AcroForm');
  if (form.isNull()) return;
  direct(form).delete('XFA');
  dropUnseenWidgets(doc);
  doc.bake(false, true);
}
