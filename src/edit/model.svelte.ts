// SPDX-License-Identifier: AGPL-3.0-only
// The open document's edits: the objects placed on its pages, with undo and redo. Lives in the
// main thread; the engine only sees the objects when saving.
import type { PageObject, TextObject } from '../engine/types';
import { newDocId } from '../recents/address';
import { FONT_MENU } from '../text/fonts';
import { normalizeText } from '../text/layout';
import { applyChanges, History, type Change } from './history';

/** A new text box's style and colour. */
export const DEFAULT_TEXT: Pick<TextObject, 'style' | 'color'> = {
  style: { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false },
  color: '#2A1E17',
};

/** What an object's fields may be changed to. Its id and type never change. */
export type ObjectPatch = Partial<Omit<TextObject, 'id' | 'type'>>;

/**
 * Text as it is stored: composed (NFC) and with tabs as four spaces, so the box shows exactly what
 * is measured and drawn. Use for everything typed or pasted.
 */
export function inputText(text: string): string {
  return normalizeText(text).replaceAll('\t', '    ');
}

/** An empty text box in the default style, its top-left at `x, y` (page view space) on `page` (0-based). */
export function newTextObject(page: number, x: number, y: number): TextObject {
  return { id: newDocId(), type: 'text', page, x, y, width: null, text: '', ...structuredClone(DEFAULT_TEXT) };
}

/** An object as the model keeps it: text through inputText, and a style with every field (stored ones may predate underline). */
function clean(o: PageObject): PageObject {
  return { ...o, style: { ...o.style, underline: o.style.underline === true }, text: inputText(o.text) };
}

function same(a: PageObject, b: PageObject): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class EditModel {
  /** The objects, in drawing order. Replaced, never mutated, so each value can be kept in history. */
  objects = $state.raw<PageObject[]>([]);
  /** Names the current state; see History.revision. */
  revision = $state(0);
  canUndo = $state(false);
  canRedo = $state(false);
  #history = new History();
  #onChange: (model: EditModel) => void;

  /** `onChange` runs after every change to the objects (not after `load`). */
  constructor(onChange: (model: EditModel) => void = () => {}) {
    this.#onChange = onChange;
    this.#sync();
  }

  add(o: PageObject, mergeKey?: string): void {
    const after = clean(o);
    this.#record([{ kind: 'add', before: null, after, index: this.objects.length }], mergeKey);
  }

  update(id: string, patch: ObjectPatch, mergeKey?: string): void {
    const before = this.objects.find((o) => o.id === id);
    if (!before) return;
    const after = clean({ ...before, ...patch, id, type: before.type });
    if (same(before, after)) return;
    this.#record([{ kind: 'update', before, after }], mergeKey);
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

  /** Replaces the objects with stored ones, with no history. */
  load(objects: PageObject[]): void {
    this.objects = objects.map(clean);
    this.#history.clear();
    this.#sync();
  }

  #record(changes: Change[], mergeKey?: string): void {
    this.#history.push(changes, mergeKey);
    this.#apply(changes);
  }

  #apply(changes: Change[]): void {
    this.objects = applyChanges(this.objects, changes);
    this.#sync();
    this.#onChange(this);
  }

  #sync(): void {
    this.revision = this.#history.revision;
    this.canUndo = this.#history.canUndo;
    this.canRedo = this.#history.canRedo;
  }
}
