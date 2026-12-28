// SPDX-License-Identifier: AGPL-3.0-only
// Undo and redo for page objects and form values, in one history. A step is a list of changes;
// undoing returns the changes that reverse it, redoing returns it again, and the caller applies
// them with applyChanges (to the list each change belongs to).
import type { FormValue, PageObject } from '../engine/types';

/** Anything kept in a list by `id`: a page object or a form value. */
export type Entry = { id: string };

/**
 * One entry added, removed or changed. `before` and `after` are whole entries (null for an add's
 * before and a remove's after). `index` is the entry's place in its list: where an added one
 * goes, or where a removed one was, so undoing a removal puts it back in the same place.
 */
export type Change<T extends Entry = PageObject | FormValue> = {
  kind: 'add' | 'remove' | 'update';
  before: T | null;
  after: T | null;
  index?: number;
};

type Step = { id: number; key: string | undefined; changes: Change[] };

function idOf(change: Change<Entry>): string {
  return (change.before ?? change.after)!.id;
}

function kindOf(before: Entry | null, after: Entry | null): Change['kind'] {
  return before === null ? 'add' : after === null ? 'remove' : 'update';
}

function invert(change: Change): Change {
  return { kind: kindOf(change.after, change.before), before: change.after, after: change.before, index: change.index };
}

/** `earlier` then `later` on the same object, as one change; null when they cancel out. */
function compose(earlier: Change, later: Change): Change | null {
  const before = earlier.before;
  const after = later.after;
  if (before === null && after === null) return null;
  const kind = kindOf(before, after);
  const index = kind === 'add' ? earlier.index : kind === 'remove' ? (later.index ?? earlier.index) : undefined;
  return { kind, before, after, index };
}

/** Merges `later` into `earlier`, one change per object, in the order objects first appear. */
function merge(earlier: Change[], later: Change[]): Change[] {
  const out = [...earlier];
  for (const change of later) {
    const at = out.findIndex((c) => idOf(c) === idOf(change));
    if (at === -1) {
      out.push(change);
      continue;
    }
    const composed = compose(out[at], change);
    if (composed) out[at] = composed;
    else out.splice(at, 1);
  }
  return out;
}

export class History {
  #undo: Step[] = [];
  #redo: Step[] = [];
  #nextId = 1;
  /** The revision with nothing to undo. */
  #base = 0;
  /** Whether the next push may merge into the top step (same key, nothing undone or sealed since). */
  #mergeable = false;

  /**
   * Adds a step and clears redo. Consecutive pushes with the same `mergeKey` become one step (typing
   * in one box), until another key, an undo or redo, or `seal()` comes between them.
   */
  push(step: Change[], mergeKey?: string): void {
    if (step.length === 0) return;
    this.#redo = [];
    const top = this.#undo.at(-1);
    if (mergeKey !== undefined && this.#mergeable && top && top.key === mergeKey) {
      const changes = merge(top.changes, step);
      this.#undo.pop();
      // A changed step is a new state, even though it is one step to undo.
      if (changes.length > 0) this.#undo.push({ id: this.#nextId++, key: mergeKey, changes });
    } else {
      this.#undo.push({ id: this.#nextId++, key: mergeKey, changes: [...step] });
    }
    this.#mergeable = mergeKey !== undefined;
  }

  /** The changes that reverse the last step, in the order to apply them; null with nothing to undo. */
  undo(): Change[] | null {
    const step = this.#undo.pop();
    if (!step) return null;
    this.#redo.push(step);
    this.#mergeable = false;
    return step.changes.map(invert).reverse();
  }

  /** The changes of the last undone step again; null with nothing to redo. */
  redo(): Change[] | null {
    const step = this.#redo.pop();
    if (!step) return null;
    this.#undo.push(step);
    this.#mergeable = false;
    return [...step.changes];
  }

  /** Ends merging: the next push starts a new step even with the same key (a new editing session). */
  seal(): void {
    this.#mergeable = false;
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  /**
   * Names the current state: undoing returns to the revision before, and every change (including a
   * merged one) gives a new revision. Compared with the revision at the last save to tell if anything changed.
   */
  get revision(): number {
    return this.#undo.at(-1)?.id ?? this.#base;
  }

  /** Forgets every step. The state after clearing gets a revision of its own. */
  clear(): void {
    this.#undo = [];
    this.#redo = [];
    this.#mergeable = false;
    this.#base = this.#nextId++;
  }
}

/** `list` with `changes` applied in order. Never mutates `list`. */
export function applyChanges<T extends Entry>(list: readonly T[], changes: readonly Change<T>[]): T[] {
  const out = [...list];
  for (const change of changes) {
    const id = idOf(change);
    const at = out.findIndex((o) => o.id === id);
    if (change.after === null) {
      if (at !== -1) out.splice(at, 1);
    } else if (at !== -1) {
      out[at] = change.after;
    } else {
      const index = change.index === undefined ? out.length : Math.max(0, Math.min(change.index, out.length));
      out.splice(index, 0, change.after);
    }
  }
  return out;
}
