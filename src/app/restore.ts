// SPDX-License-Identifier: AGPL-3.0-only
// Which pages of a document Leaflet saved earlier get their boxes back as boxes.
import type { PageObject, RestorablePage } from '../engine/types';
import type { StoredEdits } from '../recents/store';

/**
 * The pages to restore, and the objects to show for them. With stored `edits`, the pages are the
 * ones they were made on (`restored`, none for edits stored before this existed) that can still be
 * restored, and the stored objects are what shows (`objects` null): edits never lose a box, and an
 * empty set of edits (every box deleted) still wins over the record. Without edits, every
 * restorable page, and the objects the record holds, in page order.
 */
export function choosePages(
  restorable: RestorablePage[],
  edits: StoredEdits | null,
): { pages: number[]; objects: PageObject[] | null } {
  if (edits) {
    const can = new Set(restorable.map((r) => r.page));
    return { pages: (edits.restored ?? []).filter((p) => can.has(p)), objects: null };
  }
  const sorted = [...restorable].sort((a, b) => a.page - b.page);
  return { pages: sorted.map((r) => r.page), objects: sorted.flatMap((r) => r.objects) };
}

/** True when both lists name the same pages. */
export function samePages(a: number[], b: number[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((p) => right.has(p));
}
