// SPDX-License-Identifier: AGPL-3.0-only
// Test-only reading of the edit model and the session's flags, for end-to-end tests that check what
// the UI doesn't show (positions in points, whether edits are unsaved or can't be stored). Every
// change in those tests goes through the UI. Installed only when a test sets
// `window.__leafletTestHooks = true` before the app loads.
import type { PageObject } from '../engine/types';
import { session } from './session.svelte';

export type LeafletTestHooks = {
  /** The open document's objects. */
  objects(): PageObject[];
  dirty(): boolean;
  unsafeToLeave(): boolean;
  storageStale(): boolean;
};

declare global {
  interface Window {
    __leafletTestHooks?: boolean;
    __leafletTest?: LeafletTestHooks;
  }
}

export function installTestHooks(): void {
  if (window.__leafletTestHooks !== true) return;
  window.__leafletTest = {
    objects: () => JSON.parse(JSON.stringify(session.edits.objects)) as PageObject[],
    dirty: () => session.dirty,
    unsafeToLeave: () => session.unsafeToLeave,
    storageStale: () => session.storageStale,
  };
}
