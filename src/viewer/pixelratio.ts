// SPDX-License-Identifier: AGPL-3.0-only
// Watching the device pixel ratio: it changes when the window moves to another screen or the browser zooms.

type MediaQueryListLike = {
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
};

export type PixelRatioWindow = {
  devicePixelRatio: number;
  matchMedia(query: string): MediaQueryListLike;
};

/**
 * Calls `onchange` with the new `devicePixelRatio` whenever it changes, until the returned function
 * is called. A `resolution` media query only matches one ratio, so it is made again for the new one
 * after each change.
 */
export function watchPixelRatio(win: PixelRatioWindow, onchange: (ratio: number) => void): () => void {
  let query: MediaQueryListLike | null = null;
  let stopped = false;

  const changed = () => {
    if (stopped) return;
    arm();
    onchange(win.devicePixelRatio);
  };

  function arm() {
    query?.removeEventListener('change', changed);
    query = win.matchMedia(`(resolution: ${win.devicePixelRatio}dppx)`);
    query.addEventListener('change', changed);
  }

  arm();
  return () => {
    stopped = true;
    query?.removeEventListener('change', changed);
    query = null;
  };
}
