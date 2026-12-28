// SPDX-License-Identifier: AGPL-3.0-only
// What the format bar and the tool options bar share: the 768 px breakpoint and the roving tab stop's
// keys. Both bars are `role="toolbar"` rows of `[data-item]` controls with one control in the Tab order.

/**
 * Whether the window is 768 px wide or more (wide: a bar floats; narrow: it docks above the bottom row).
 * Call it while a component initialises: it follows the breakpoint until the component goes away.
 */
export function useWide(): { readonly wide: boolean } {
  const query = typeof matchMedia === 'function' ? matchMedia('(min-width: 768px)') : null;
  let wide = $state(query?.matches ?? true);
  $effect(() => {
    if (!query) return;
    const change = () => (wide = query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  });
  return {
    get wide() {
      return wide;
    },
  };
}

/** `row`'s controls as shown (the Move buttons only exist on phones), in order. */
export function rovingItems(row: HTMLElement): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>('[data-item]')].filter((el) => el.getClientRects().length > 0);
}

/**
 * Arrow keys, Home and End move focus between `row`'s controls (wrapping), scrolling the new one into view;
 * Up and Down on a control do nothing but keep the page from taking them (they would nudge the selected
 * box). Keys with a modifier, and keys from outside a `[data-item]` (the size field), are left alone.
 */
export function rovingKeydown(e: KeyboardEvent, row: HTMLElement): void {
  const item = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
  if (!item || e.altKey || e.ctrlKey || e.metaKey) return;
  const all = rovingItems(row);
  const at = all.indexOf(item);
  let to: number;
  if (e.key === 'ArrowRight') to = at + 1;
  else if (e.key === 'ArrowLeft') to = at - 1;
  else if (e.key === 'Home') to = 0;
  else if (e.key === 'End') to = all.length - 1;
  else {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault();
    return;
  }
  e.preventDefault();
  const next = all[(to + all.length) % all.length];
  next.focus();
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
