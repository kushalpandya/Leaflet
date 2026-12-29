// SPDX-License-Identifier: AGPL-3.0-only
// The open document's edits: the objects placed on its pages and the form values typed into its
// fields, with undo and redo (one history for both). Lives in the main thread; the engine only sees
// them when saving.
import { isComment, isItem, isLine, isMarkup, isRedact, type FormValue, type PageObject, type TextObject } from '../engine/types';
import { parseFormValue, parseObject, parseSource } from '../engine/objects';
import { newDocId } from '../recents/address';
import { FONT_MENU } from '../text/fonts';
import { inputText } from '../text/layout';
import { applyChanges, History, type Change } from './history';

export { inputText };

/** A new text box's style and colour. */
export const DEFAULT_TEXT: Pick<TextObject, 'style' | 'color'> = {
  style: { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false },
  color: '#2A1E17',
};

/** What an object's fields may be changed to. Its id and type never change. */
type Fields<T> = Omit<T, 'id' | 'type' | 'width'>;
/** Any one object type's fields, all optional (a union, since fields such as `kind` and `fill` mean different things to different types). */
type FieldsOf<T> = T extends unknown ? Partial<Fields<T>> : never;
export type ObjectPatch = FieldsOf<PageObject> & { width?: number | null };

/** An empty text box in the default style, its top-left at `x, y` (page view space) on `page` (0-based). */
export function newTextObject(page: number, x: number, y: number): TextObject {
  return { id: newDocId(), type: 'text', page, x, y, width: null, text: '', ...structuredClone(DEFAULT_TEXT) };
}

/** Sources already through `parseSource` (they can hold tens of thousands of glyph entries, so an object that merely moves keeps its own). */
const checked = new WeakSet<object>();

/** An edited line's source: kept as it is when it was checked before, else read through `parseSource` (null when it breaks its rules). */
function cleanSource(source: unknown): TextObject['source'] | null {
  if (typeof source === 'object' && source !== null && checked.has(source)) return source as TextObject['source'];
  const parsed = parseSource(source);
  if (parsed) checked.add(parsed);
  return parsed;
}

/**
 * An object as the model keeps it: text through inputText, and a style with every field (stored ones
 * may predate underline). Any other object (items, lines, marks, comments) goes through `parseObject`'s
 * rules (finite numbers, sizes, rotation in [0, 360), a comment's width), keeping its page; null when it breaks them.
 * A text box's `source` goes through `parseSource`: a box whose source breaks its rules is not taken in at all (null).
 * Left as a plain box it would sit over the original, and a save would draw the new words over the old ones, which
 * stay visible and extractable. A box with no `source` (or `source: undefined`) is an ordinary text box.
 * Total and closed: anything that is not a known type (a newer version's, a damaged entry, a non-object) is null.
 */
function clean(o: PageObject): PageObject | null {
  if (typeof o !== 'object' || o === null) return null;
  if (isItem(o) || isLine(o) || isMarkup(o) || isComment(o) || isRedact(o)) {
    const parsed = parseObject(o);
    return parsed && { ...parsed, page: o.page };
  }
  if (o.type !== 'text' || typeof o.style !== 'object' || o.style === null || typeof o.text !== 'string') return null;
  const { source: _source, ...rest } = o;
  let source: TextObject['source'];
  if ('source' in o && o.source !== undefined) {
    const parsed = cleanSource(o.source);
    if (!parsed) return null;
    source = parsed;
  }
  return { ...rest, ...(source ? { source } : {}), style: { ...o.style, underline: o.style.underline === true }, text: inputText(o.text) };
}

function same(a: PageObject, b: PageObject): boolean {
  // An edited line's source can be hundreds of KB: when both hold the very same one it isn't stringified.
  if (a.type === 'text' && b.type === 'text' && a.source !== undefined && a.source === b.source) {
    const { source: _a, ...rest } = a;
    const { source: _b, ...other } = b;
    return JSON.stringify(rest) === JSON.stringify(other);
  }
  // Likewise an ink or drawing's points (up to 20,000): `update` keeps the very same array when a drag leaves them as they were.
  if ((a.type === 'ink' || a.type === 'pen') && a.type === b.type && a.strokes === b.strokes) {
    const { strokes: _a, ...rest } = a;
    const { strokes: _b, ...other } = b as typeof a;
    return JSON.stringify(rest) === JSON.stringify(other);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

export class EditModel {
  /** The objects, in drawing order. Replaced, never mutated, so each value can be kept in history. */
  objects = $state.raw<PageObject[]>([]);
  /** The values typed into form fields, one per field name. Replaced, never mutated; `objects` is untouched by a value change. */
  fields = $state.raw<FormValue[]>([]);
  /** Names the current state; see History.revision. */
  revision = $state(0);
  canUndo = $state(false);
  canRedo = $state(false);
  #history = new History();
  #onChange: (model: EditModel) => void;

  /** `onChange` runs after every change to the objects or the form values (not after `load`). */
  constructor(onChange: (model: EditModel) => void = () => {}) {
    this.#onChange = onChange;
    this.#sync();
  }

  /** False when a non-text object breaks `parseObject`'s rules and was not added. */
  add(o: PageObject, mergeKey?: string): boolean {
    const after = clean(o);
    if (!after) return false;
    this.#record([{ kind: 'add', before: null, after, index: this.objects.length }], mergeKey);
    return true;
  }

  /**
   * False when there is no object `id`, or the patched non-text object breaks `parseObject`'s
   * rules and nothing changed. A change that leaves the object as it was is not a step, and is true.
   */
  update(id: string, patch: ObjectPatch, mergeKey?: string): boolean {
    const before = this.objects.find((o) => o.id === id);
    if (!before) return false;
    let after = clean({ ...before, ...patch, id, type: before.type } as PageObject);
    if (!after) return false;
    // Parsing rebuilds the strokes. They are already valid and a patch without strokes leaves them
    // as they were, so keep the same array: what is derived from it (the ink's outline) stays cached
    // while the item is dragged or turned.
    if ((after.type === 'ink' || after.type === 'pen') && before.type === after.type) {
      if (!('strokes' in patch)) after = { ...after, strokes: before.strokes };
      else {
        // A stroke the patch kept from the object as it was is kept as that very array (growing a group of
        // strokes would otherwise copy every point of it again, and history would hold every copy).
        const { strokes } = patch;
        const kept = before.strokes;
        if (strokes && kept) after = { ...after, strokes: after.strokes.map((s, i) => (strokes[i] === kept[i] ? kept[i] : s)) };
      }
    }
    if (!same(before, after)) this.#record([{ kind: 'update', before, after }], mergeKey);
    return true;
  }

  /** The value set for the field `name`, undefined when none has been. */
  fieldValue(name: string): string | undefined {
    return this.fields.find((f) => f.name === name)?.value;
  }

  /**
   * Sets the value of the field `name`: adds its entry or updates it, as one step (consecutive calls
   * with the same `mergeKey` are one, typing in a field). False when the value breaks `parseFormValue`'s
   * rules (nothing changes); setting what it already is gives no step and is true.
   */
  setField(name: string, value: string, mergeKey?: string): boolean {
    const after = parseFormValue({ name, value });
    if (!after) return false;
    const index = this.fields.findIndex((f) => f.id === after.id);
    const before = index === -1 ? null : this.fields[index];
    if (before && before.value === after.value) return true;
    this.#record(before ? [{ kind: 'update', before, after }] : [{ kind: 'add', before: null, after, index: this.fields.length }], mergeKey);
    return true;
  }

  /** With the merge key of the box's typing, removing a box left empty cancels out its creation. */
  remove(id: string, mergeKey?: string): void {
    const index = this.objects.findIndex((o) => o.id === id);
    if (index === -1) return;
    this.#record([{ kind: 'remove', before: this.objects[index], after: null, index }], mergeKey);
  }

  undo(): void {
    const changes = this.#history.undo();
    if (changes) this.#apply(changes);
  }

  redo(): void {
    const changes = this.#history.redo();
    if (changes) this.#apply(changes);
  }

  /** Ends the current merge (one editing session of a box), so the next change is its own step. */
  seal(): void {
    this.#history.seal();
  }

  /** Replaces the objects and field values with stored ones, with no history. */
  load(objects: PageObject[], fields: FormValue[] = []): void {
    this.objects = objects.flatMap((o) => {
      try {
        return clean(o) ?? [];
      } catch {
        return [];
      }
    });
    this.fields = fields.flatMap((f) => parseFormValue(f) ?? []);
    this.#history.clear();
    this.#sync();
  }

  /**
   * Makes the objects and form values equal to the given lists (each entry read as `load` reads it, a
   * damaged one left out), as one step to undo: every current entry removed, highest index first, then
   * every wanted one added at its index, so undo puts back all of the old ones in their order. Sealed
   * before and after, so typing in progress never merges into it. False, with no step, when they
   * already are what the model holds.
   */
  replaceAll(objects: readonly PageObject[], fields: readonly FormValue[]): boolean {
    const current = new Map(this.objects.map((o) => [o.id, o]));
    // An object the model already holds as it is stays the very same one, so only what differs is new.
    const wantedObjects = objects.flatMap((o) => {
      try {
        const cleaned = clean(o);
        if (!cleaned) return [];
        const held = current.get(cleaned.id);
        return held && same(held, cleaned) ? [held] : [cleaned];
      } catch {
        return [];
      }
    });
    const wantedFields = fields.flatMap((f) => parseFormValue(f) ?? []);
    const sameObjects = wantedObjects.length === this.objects.length && wantedObjects.every((o, i) => o === this.objects[i]);
    const sameFields = JSON.stringify(wantedFields) === JSON.stringify(this.fields);
    if (sameObjects && sameFields) return false;
    const changes: Change[] = [];
    const swap = (list: readonly (PageObject | FormValue)[], wanted: readonly (PageObject | FormValue)[]) => {
      for (let i = list.length - 1; i >= 0; i--) changes.push({ kind: 'remove', before: list[i], after: null, index: i });
      wanted.forEach((entry, i) => changes.push({ kind: 'add', before: null, after: entry, index: i }));
    };
    // A list is only swapped when it differs, so one that doesn't keeps its identity (consumers re-render on it).
    if (!sameObjects) swap(this.objects, wantedObjects);
    if (!sameFields) swap(this.fields, wantedFields);
    this.#history.seal();
    this.#record(changes);
    this.#history.seal();
    return true;
  }

  #record(changes: Change[], mergeKey?: string): void {
    this.#history.push(changes, mergeKey);
    this.#apply(changes);
  }

  #apply(changes: Change[]): void {
    // Each list is only replaced when one of its own entries changed: consumers re-render on identity.
    const isValue = (c: Change) => (c.before ?? c.after)?.type === 'field';
    const values = changes.filter(isValue) as Change<FormValue>[];
    const objects = changes.filter((c) => !isValue(c)) as Change<PageObject>[];
    if (objects.length > 0) this.objects = applyChanges(this.objects, objects);
    if (values.length > 0) this.fields = applyChanges(this.fields, values);
    this.#sync();
    this.#onChange(this);
  }

  #sync(): void {
    this.revision = this.#history.revision;
    this.canUndo = this.#history.canUndo;
    this.canRedo = this.#history.canRedo;
  }
}
