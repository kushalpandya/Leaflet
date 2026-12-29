// SPDX-License-Identifier: AGPL-3.0-only
// Test-only reading of the edit model and the session's flags, for end-to-end tests that check what
// the UI doesn't show (positions in points, whether edits are unsaved or can't be stored). Every
// change in those tests goes through the UI. Installed only when a test sets
// `window.__leafletTestHooks = true` before the app loads.
import { editRun, placeInk } from '../edit/actions';
import type { FormValue, PageObject, PageRuns, Rule, Stroke } from '../engine/types';
import { prepareImage, prepareSignaturePhoto, type PreparedImage } from '../images/prepare';
import { deleteImageIfOld, forgetSignature, getImage, listSignatures, putImage, rememberSignature, storageBusy, sweepOrphans } from '../recents/store';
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
  /** The text runs of page `index` (0-based) if they have been read (Edit text reads them), else null. */
  runs(index: number): PageRuns | null;
  /** Starts editing run `runIndex` of page `page` (0-based) as a click with Edit text would, reading the page's runs first. Returns the line's id, or '' for no such run. */
  editRun(page: number, runIndex: number, caretX?: number): Promise<string>;
  dirty(): boolean;
  /** Whether Reset to original has anything to do (see `session.canReset`). */
  canReset(): boolean;
  unsafeToLeave(): boolean;
  storageStale(): boolean;
  editsUnreadable(): boolean;
  /** Another tab is holding up storage (an open blocked past its wait): every storage call fails at once. */
  storageBusy(): boolean;
  /** Marks the current engine stalled, as if a request had gone unanswered for its threshold (until a later request is answered). */
  stallEngine(): void;
  /** Stops the current engine as if its worker had died, so the document is lost (`errorEngine`). */
  crashEngine(): void;
  /** Resolves once every queued storage write of the session has finished. */
  settled(): Promise<void>;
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
    /** With test hooks on: how long the update prompt's Reload waits for the edits to be stored, in ms. */
    __leafletUpdateTimeoutMs?: number;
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
    runs: (index) => {
      const runs = session.peekRuns(index);
      return runs && (JSON.parse(JSON.stringify(runs)) as PageRuns);
    },
    editRun: async (page, runIndex, caretX) => {
      const { runs, fonts } = await session.pageRuns(page);
      const run = runs[runIndex];
      return run ? editRun(page, run, fonts, caretX) : '';
    },
    dirty: () => session.dirty,
    canReset: () => session.canReset,
    unsafeToLeave: () => session.unsafeToLeave,
    storageStale: () => session.storageStale,
    editsUnreadable: () => session.editsUnreadable,
    storageBusy,
    stallEngine: () => session.simulateEngineStall(),
    crashEngine: () => session.simulateEngineCrash(),
    settled: () => session.settled(),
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
