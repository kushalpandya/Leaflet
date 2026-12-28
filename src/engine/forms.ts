// SPDX-License-Identifier: AGPL-3.0-only
// Form fields (AcroForm), read on the worker side: which fields a user can fill, and how they look.
import { PDFWidget, type PDFDocument, type PDFObject } from 'mupdf';
import { direct } from './pdfobj';
import type { FieldKind, FormField, FormWidget } from './types';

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
          field.widgets.push(entry);
          if (!existing) byName.set(name, field);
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
