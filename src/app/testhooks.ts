// SPDX-License-Identifier: AGPL-3.0-only
// Test-only reading of the edit model and the session's flags, for end-to-end tests that check what
// the UI doesn't show (positions in points, whether edits are unsaved or can't be stored). Every
// change in those tests goes through the UI. Installed only when a test sets
// `window.__leafletTestHooks = true` before the app loads.
import { placeInk } from '../edit/actions';
import type { FormValue, PageObject, Rule, Stroke } from '../engine/types';
import { prepareImage, prepareSignaturePhoto, type PreparedImage } from '../images/prepare';
import { deleteImageIfOld, forgetSignature, getImage, listSignatures, putImage, rememberSignature, sweepOrphans } from '../recents/store';
import { session } from './session.svelte';

/** A prepared image with its bytes as a plain array, so it crosses to a test. */
type PreparedForTest = Omit<PreparedImage, 'bytes'> & { bytes: number[] };

export type LeafletTestHooks = {
  /** The open document's objects. */
  objects(): PageObject[];
  /** The open document's form values (typed into fields). */
  fields(): FormValue[];
  /** The form lines of page `index` (0-based) if they have been read, else null: what snapping uses. */
  rules(index: number): Rule[] | null;
  dirty(): boolean;
  unsafeToLeave(): boolean;
  storageStale(): boolean;
  /** What the update prompt's Reload does before reloading: stores the edits; false when it can't. */
  prepareForUpdate(): Promise<boolean>;
  /** Prepares an image as placing one does (orientation applied, metadata gone, 2400 px at most). */
  prepare(file: Blob): Promise<PreparedForTest>;
  /** Prepares a photo of a signature: the paper removed, cropped to the ink; null when there is none. */
  prepareSignaturePhoto(file: Blob): Promise<PreparedForTest | null>;
  /** Places drawn ink as a signature, without the pad or remembering it (for exact strokes). Returns its id. */
  placeInk(strokes: Stroke[], aspect: number, color?: string): string | null;
  /** The stores for pictures and remembered signatures, and the orphan sweep. */
  store: {
    putImage: typeof putImage;
    getImage: typeof getImage;
    rememberSignature: typeof rememberSignature;
    listSignatures: typeof listSignatures;
    forgetSignature: typeof forgetSignature;
    sweep: typeof sweepOrphans;
    /** The sweep's last step for one picture: deleted only if still old enough when the delete runs. */
    deleteImageIfOld: typeof deleteImageIfOld;
  };
};

declare global {
  interface Window {
    __leafletTestHooks?: boolean;
    __leafletTest?: LeafletTestHooks;
  }
}

const forTest = (p: PreparedImage): PreparedForTest => ({ ...p, bytes: Array.from(p.bytes) });

export function installTestHooks(): void {
  if (window.__leafletTestHooks !== true) return;
  window.__leafletTest = {
    objects: () => JSON.parse(JSON.stringify(session.edits.objects)) as PageObject[],
    fields: () => JSON.parse(JSON.stringify(session.edits.fields)) as FormValue[],
    rules: (index) => {
      const rules = session.peekRules(index);
      return rules && (JSON.parse(JSON.stringify(rules)) as Rule[]);
    },
    dirty: () => session.dirty,
    unsafeToLeave: () => session.unsafeToLeave,
    storageStale: () => session.storageStale,
    prepareForUpdate: () => session.prepareForUpdate(),
    prepare: async (file) => forTest(await prepareImage(file)),
    prepareSignaturePhoto: async (file) => {
      const prepared = await prepareSignaturePhoto(file);
      return prepared && forTest(prepared);
    },
    placeInk,
    store: { putImage, getImage, rememberSignature, listSignatures, forgetSignature, sweep: sweepOrphans, deleteImageIfOld },
  };
}
