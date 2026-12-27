// SPDX-License-Identifier: AGPL-3.0-only
// Keeps the shown document in step with the address: on load, and when Back or Forward moves it.
import { parseAddress } from '../recents/address';
import { sweepOrphans } from '../recents/store';
import { session } from './session.svelte';

/** Follows the address now and on every history move. Returns a function that stops following. */
export function startRouter(): () => void {
  const route = () => {
    const address = parseAddress(location.hash);
    const state = session.state;
    const shown = state.kind === 'ready' || state.kind === 'password' || state.kind === 'loading' ? state.recentId : null;
    if (address) {
      if (address.id !== shown) void session.openRecent(address.id, address.page - 1);
    } else if (state.kind === 'loading' && state.recentId === null) {
      // A file the user just opened: this is the Back that Back to start started, arriving late.
      // Deliberate: a real Back pressed in this moment is swallowed too, and the chosen file shows.
    } else if (state.kind !== 'empty') {
      // The browser already moved to the landing address, so no new history entry.
      session.leave({ push: false });
    }
  };
  // The tab may be unloaded (iOS does this to background tabs): keep the last page read and the
  // edits. iOS can discard a hidden tab without pagehide, so hiding counts too.
  const hidden = () => session.flush({ hiding: true });
  const visibility = () => {
    if (document.visibilityState === 'hidden') hidden();
  };
  route();
  void sweepOrphans();
  window.addEventListener('popstate', route);
  window.addEventListener('pagehide', hidden);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    window.removeEventListener('popstate', route);
    window.removeEventListener('pagehide', hidden);
    document.removeEventListener('visibilitychange', visibility);
  };
}
