// SPDX-License-Identifier: AGPL-3.0-only
// Where focus goes when the focused object is removed (Delete, undo): to the viewer, never to another object.

/**
 * Keeps track of focus inside an object's element by hand (removing a focused element fires no event to
 * read it from): when the object goes away with focus on it, focus goes to the viewer, which can hold it,
 * never to another object (focusing one selects it, and the next Delete would remove that too). Use
 * `onfocusin` and `onfocusout` on the element and `{@attach watchRemoval}`, which runs once when the element
 * is mounted and acts only when the object goes away (not when it changes). `element` reads the element.
 */
export function focusOnRemoval(element: () => HTMLElement | null | undefined) {
  let focused = false;
  return {
    onfocusin(): void {
      focused = true;
    },
    onfocusout(e: FocusEvent): void {
      const to = e.relatedTarget as Node | null;
      if (to && !element()?.contains(to)) focused = false;
    },
    watchRemoval(el: HTMLElement): () => void {
      const view = el.closest<HTMLElement>('[data-doc-id]');
      return () => {
        if (!focused) return;
        focused = false;
        // After the removal has reached the page, whichever order the teardown ran in.
        queueMicrotask(() => {
          const active = document.activeElement;
          if (active && active !== document.body) return;
          view?.focus({ preventScroll: true });
        });
      };
    },
  };
}
