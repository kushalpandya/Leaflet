// SPDX-License-Identifier: AGPL-3.0-only
// The open document's lifecycle: empty, loading, asking for a password, ready, or failed. Every
// open document also has an address (`#doc=<id>&page=<n>`) and, where the browser allows, a
// stored copy, so reload and Back/Forward bring it back.
import copy from './copy';
import { choosePages, samePages } from './restore';
import { SvelteMap } from 'svelte/reactivity';
import { editor, layoutFor, typingKey } from '../edit/editor.svelte';
import { originFor, overlapsOthers, removeOnLeave } from '../edit/edittext';
import { EditModel } from '../edit/model.svelte';
import { createEngine, EngineError, type EngineClient } from '../engine/client';
import { imagesFor } from '../engine/objects';
import { cutIds } from '../engine/removal';
import { isRedact, type DocInfo, type FormField, type FormValue, type OpenOutcome, type PageObject, type PageRuns, type PageText, type RestoredImage, type Rule } from '../engine/types';
import type { PreparedImage } from '../images/prepare';
import {
  canShareFiles,
  canWriteHandle,
  chooseSaveStrategy,
  copyName,
  flattenedName,
  isTouchApple,
  previewEnv,
  saveFile,
  shouldPreview,
  unlockedName,
  type SaveStrategy,
} from '../files/save';
import { images } from '../images/cache.svelte';
import { formatAddress, newDocId, parseAddress, type Address } from '../recents/address';
import { matchesStored, sha256, type Fingerprint } from '../recents/hash';
import {
  clearRecents,
  findBySha,
  editsStamp,
  fromNewer,
  getEdits,
  getRecent,
  getRecentMeta,
  hasRecent,
  onStorageStale,
  putEdits,
  putImage,
  putRecent,
  putThumbnail,
  removeEdits,
  removeRecent,
  replaceBytes,
  stashEdits,
  storageStale,
  updateRecent,
  type RecentMetaV2,
  type EditsBody,
  type ResetTarget,
  type StoredEdits,
} from '../recents/store';
import { encodeThumbnail, makeThumbnail, THUMBNAIL_SIZE } from '../recents/thumbnail';
import { isApple } from '../landing/shortcut';
import { fontInfo } from '../text/fonts';
import { Lru } from '../viewer/lru';

/** The notices the editing tools raise (see `#raise`), in the order they show. */
const RAISED: string[] = [
  copy.errorImageUnreadable,
  copy.noInkFound,
  copy.noTextToMark,
  copy.copyImageMissing,
  copy.copyFailedMac,
  copy.copyFailedOther,
  copy.pasteUseKeysMac,
  copy.pasteUseKeysOther,
];

export type SessionState =
  | { kind: 'empty' }
  /** `recentId` is set when reopening a remembered document. */
  | { kind: 'loading'; name: string; recentId: string | null }
  | { kind: 'password'; name: string; wrong: boolean; recentId: string | null }
  | {
      kind: 'ready';
      name: string;
      info: DocInfo;
      docId: number;
      recentId: string | null;
      /** The 0-based page to show first. */
      initialPage: number;
      /** The zoom to show it at, or null to fit the width. */
      initialZoom: number | null;
    }
  | { kind: 'error'; message: string };

/** The file waiting for its password, and where to show it once unlocked. */
type Pending = {
  docId: number;
  name: string;
  handle: FileSystemFileHandle | null;
  recentId: string | null;
  /** This open made the stored entry, so cancelling the password removes it again. */
  created: boolean;
  initialPage: number;
  initialZoom: number | null;
  /** The stored entry has no thumbnail yet: make one once the document shows, unless it is locked. */
  needsThumbnail: boolean;
  /** Its render, requested before `#restore` takes the saved boxes out of the pages, so they show in it. */
  thumbnail?: Promise<Blob>;
  /** Edits may be stored with the entry: false for a locked document (until an unlocked copy is saved). */
  storeEdits: boolean;
  /** Edits stored with the entry, to show again. */
  edits: StoredEdits | null;
  /** Another tab is editing the document, or its edits are from a newer Leaflet: show it read-only. */
  readOnly?: boolean;
  /** The stored edits are from a newer Leaflet (see fromNewer): read-only, no lock taken, never saved from here. */
  newer?: boolean;
  /** The stored edits couldn't be read (see getEdits): read-only, no lock taken, nothing stored, never saved over the entry. */
  unreadable?: boolean;
  /** The pages whose saved boxes come back as boxes, and the objects to show for them (see choosePages). */
  restore: { pages: number[]; objects: PageObject[] | null };
  /** The pictures of the restored pages, read by the engine when it took the drawing out. */
  pictures: RestoredImage[];
  /** The entry keeps the original bytes plus a last save (`savedSha256` is set): the record doesn't describe that save. */
  keepsSaved?: boolean;
};

/** What a restart keeps in memory for the document `recentId`: its objects, values, unsaved flag and the pictures they name. */
type Carried = {
  recentId: string;
  objects: readonly PageObject[];
  fields: readonly FormValue[];
  dirty: boolean;
  /** The reset target when the snapshot was taken (see `#savedTarget`); null when none was known. */
  saved: ResetTarget | null;
  pictures: Map<string, Blob>;
};

/** Why a restart stops the old engine (never shown: its requests are dropped). */
const STOPPED = 'The PDF engine was restarted';

/** Where the reader is in a document; written to the address and the stored entry. */
type Position = { id: string; page: number; zoom: number | null; dirty: boolean };

/** Page and zoom are written to the address and storage at most this often. */
const POSITION_THROTTLE_MS = 500;
/** Edits are written to storage at most this often (and at once when the tab hides or the document closes). */
const EDITS_THROTTLE_MS = 500;
/** The saved revision of edits stored as unsaved: no revision of a fresh model is ever this. */
const UNSAVED = -1;
/** How many pages' text (for marking) the session keeps for the open document. */
const PAGE_TEXT_CACHE = 20;
/** The most glyph ids asked of the worker in one request (its limit). */
const GLYPHS_PER_REQUEST = 4096;
/**
 * How long opening a document waits for its edit lock before showing it read-only: a tab that is
 * reloading, or just left it, may still hold the lock for a moment.
 */
const CLAIM_WAIT_MS = 1000;
/**
 * How long Edit here instead waits for the tab editing the document to store its edits and let go.
 * A tab frozen in the background (iOS) never answers: after this the lock is taken from it.
 */
const HANDOVER_TIMEOUT_MS = 3000;

/** Messages between tabs on the `leaflet` BroadcastChannel, about one document's edit lock. */
type TabMessage = { type: 'release'; id: string } | { type: 'released'; id: string };

/** What Download hands the save waiting on the preview: the file handle's permission, asked for within the click. */
type PreviewDecision = { permission: Promise<boolean> } | null;

/** A preview on screen: its answer, and the end of the save that showed it. */
type ShownPreview = { decision: Promise<PreviewDecision>; finish: () => void };

type PreviewPending = {
  docId: number;
  /** The handle Download would overwrite, if the save may. */
  handle: FileSystemFileHandle | null;
  resolve: (decision: PreviewDecision) => void;
  /** Settles when the save that showed the preview has ended (written, failed or dropped). */
  finished: Promise<void>;
};

class Session {
  #state = $state<SessionState>({ kind: 'empty' });
  #fileHandle: FileSystemFileHandle | null = null;
  #engine = $state.raw<EngineClient | null>(null);
  #dismissed = $state<string[]>([]);
  /** The document a save is in progress for, or null. */
  #savingDocId = $state<number | null>(null);
  /** The message of the last save that failed (shown first among the notices), or null. */
  #saveError = $state<string | null>(null);
  /** The built file the Save preview shows, until Download or Cancel (or leaving the document) answers it. */
  #savePreview = $state.raw<{ name: string; bytes: Uint8Array } | null>(null);
  /** What answers the open preview: the save waiting on it. */
  #previewPending: PreviewPending | null = null;
  /** The notices raised by the editing tools (an unusable picture, no ink, no text to mark), shown until dismissed. */
  #raised = $state<string[]>([]);
  /** The open document's pages' text for marking, by page: promises, so two presses on one page share one read. */
  #pageTexts = new Lru<number, Promise<PageText | null>>(PAGE_TEXT_CACHE);
  /** Each page's form lines: the read, and the lines once it has resolved (for `peekRules`). */
  #pageRules = new Lru<number, { promise: Promise<Rule[]>; rules: Rule[] | null }>(PAGE_TEXT_CACHE);
  /** Each page's text runs for Edit text: the read, and the runs once it has resolved (for `peekRuns`). */
  #pageRuns = new Lru<number, { promise: Promise<PageRuns>; runs: PageRuns | null }>(PAGE_TEXT_CACHE);
  /** Bumped whenever a read of runs lands, so what depends on `peekRuns` updates. */
  #runsVersion = $state(0);
  /** The outlines (SVG path data, em units, y up) of the glyphs edited lines are drawn from, by font id and glyph id. */
  #glyphs = new Map<string, SvelteMap<number, string>>();
  /** Glyph ids asked for and not answered yet, by font id. */
  #glyphsAsked = new Map<string, Set<number>>();
  /** Glyph ids whose request failed, as `fontId:gid`: not asked for again in this document (a font the worker can't find would fail on every keystroke). */
  #glyphsFailed = new Set<string>();
  /** Glyph ids waiting for the next batch, by font id (with the page of the line that wants them). */
  #glyphsQueued = new Map<string, { gids: Set<number>; page: number }>();
  /** Pictures whose write to storage failed (a reload would lose them), until a later write of the same one succeeds. */
  #failedImages = $state.raw<ReadonlySet<string>>(new Set());
  /** The document that couldn't be stored for lack of space, or null. */
  #notRemembered = $state<number | null>(null);
  /** Bumped by every open; results for an older value are dropped. */
  #docCounter = 0;
  #pending: Pending | null = null;
  /**
   * What the open document's file held when it was stored, for a file handle restored from
   * storage: the file may have been changed by another app since, and then isn't overwritten.
   */
  #handleCheck: Fingerprint[] | null = null;
  /** Passwords that unlocked a stored document, by its id. Only ever in this tab's memory. */
  #passwords = new Map<string, string>();
  /** The last storage write queued per document, so writes for one document happen in order. */
  #writes = new Map<string, Promise<unknown>>();
  /**
   * Queued writes that add a document or change its bytes, and so its hash, until they finish:
   * opening a file looks for the same bytes only once these are written.
   */
  #hashWrites = new Set<Promise<void>>();
  #position: Position | null = null;
  #positionTimer: ReturnType<typeof setTimeout> | null = null;
  /** The open document's edits. A fresh model per document. */
  #edits = $state.raw<EditModel>(new EditModel());
  /** The edits' revision when last saved (or opened); `dirty` compares against it. */
  #savedRevision = $state(0);
  /**
   * Further revisions that count as saved: the ones a Reset to original produced. A set, since undoing past a
   * Reset goes back to revisions that are dirty again, and to the saved one, which is clean. Replaced, never
   * mutated (`dirty` reads it). Cleared by every clean point (`#markClean`).
   */
  #cleanRevisions = $state.raw<ReadonlySet<number>>(new Set());
  /**
   * The document as last saved: what Reset to original puts back. Set at every clean point (`#markClean`), and
   * where a document opens with unsaved stored edits, from what they stored or, failing that, from the saved
   * file (`#fallbackTarget`). Null until a document is ready, and while it can't be known (an entry that keeps
   * the original plus a last save, opened with unsaved edits that stored no target): Reset waits for the next
   * clean point.
   */
  #savedTarget: ResetTarget | null = null;
  /** Where the open document's edits are stored, or null when they can't be (locked, not remembered). */
  #editsTarget = $state.raw<{ id: string; docId: number } | null>(null);
  /** The last edits write failed, so a reload would lose them. */
  #editsFailed = $state(false);
  #editsPending = false;
  /** The edits changed (or were saved) since the document opened, so a closing tab stashes them. */
  #editsTouched = false;
  #editsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Edits writes in flight (they skip the per-document queue, see putEdits). */
  #editWrites = new Set<Promise<void>>();
  /** Writes of pictures to storage the edits' first write waits for (restored pictures, an unlocked copy's). */
  #imageWrites = new Set<Promise<void>>();
  /** How many of those belong to the open document and are still running (reactive: `unsafeToLeave` reads it). */
  #imageWritesPending = $state(0);
  /** Another tab upgraded storage: nothing more can be stored from this tab. */
  #stale = $state(storageStale());
  /** Set by reloadForUpdate: the next beforeunload needn't warn. */
  #unloadPass = false;
  /** Another tab edits the open document (or its edits are from a newer Leaflet): this one only shows it. */
  #readOnly = $state(false);
  /** The open document's stored edits are from a newer Leaflet: shown read-only, never edited or saved from here. */
  #newer = $state(false);
  /** The open document's stored edits couldn't be read: shown read-only with none loaded, so nothing is ever written over them. */
  #unreadable = $state(false);
  /** Edit here instead is taking the document over from another tab. */
  #takingOver = $state(false);
  /** The open document's edit lock (`leaflet-doc-<id>`) while this tab holds it. */
  #lock: { id: string; docId: number; release: () => void } | null = null;
  #channel: BroadcastChannel | null = null;
  /** Edit here instead waiting for the holder to let go, by document id. */
  #releaseWaiters = new Map<string, () => void>();
  /** The latest save started, until it finishes, so a handover can wait for it. */
  #saveRun: { docId: number; done: Promise<void> } | null = null;
  /** Opens (docIds) that became read-only: another tab owns their entry, so a save here leaves it be. */
  #handedOver = new Set<number>();
  /** The pages of the open document whose earlier boxes were taken out as boxes; stored with its edits. */
  #restored: number[] = [];
  /** The pictures the last write of the edits (or the objects loaded) named. */
  #namedImages = new Set<string>();
  /** The current engine has a request waiting and has been silent for its stall threshold (see EngineClient.stalled). */
  #stalled = $state(false);
  /**
   * Edits a restart took out of the stuck document because storage didn't hold them, waiting for that document
   * (`recentId`) to be shown again; see `restartEngine`. Kept across a second restart and while a reopen ended
   * read-only or in an error, so they are not lost silently; cleared when applied, on leaving, cancelling the
   * password, removing the document, and by any open the user starts.
   */
  #carried: Carried | null = null;
  /** True only while `restartEngine` calls openFile or openRecent (read synchronously at their start): that open keeps `#carried`. */
  #restarting = false;
  /** The file chosen this session whose open is in progress (not yet shown), so a restart can open it again. */
  #opened: { file: File; handle: FileSystemFileHandle | null } | null = null;

  constructor() {
    this.#edits = this.#newEdits();
    onStorageStale(() => (this.#stale = true));
    if (typeof BroadcastChannel !== 'undefined') {
      this.#channel = new BroadcastChannel('leaflet');
      this.#channel.onmessage = (event: MessageEvent<TabMessage>) => this.#tabMessage(event.data);
    }
  }

  get state(): SessionState {
    return this.#state;
  }

  /** Names the open document for as long as it is open: changes whenever another opens or this one closes. */
  get docToken(): number {
    return this.#docCounter;
  }

  /** True when the open document has edits since it was last saved (or opened). */
  get dirty(): boolean {
    const revision = this.#edits.revision;
    return this.#state.kind === 'ready' && revision !== this.#savedRevision && !this.#cleanRevisions.has(revision);
  }

  /** True when Reset to original has something to do: the document is open for editing and has unsaved changes. */
  get canReset(): boolean {
    return this.#state.kind === 'ready' && !this.#readOnly && this.dirty && this.#savedTarget !== null;
  }

  /**
   * Replaces the objects and form values with the document as last saved, as one step to undo (the caller has
   * ended typing and cleared the selection), and counts the new revision as saved. The pictures the target names
   * are read back from storage if they aren't in memory. False, changing nothing, when there is nothing to reset.
   */
  resetToSaved(): boolean {
    const target = this.#savedTarget;
    if (!this.canReset || !target) return false;
    const model = this.#edits;
    const changed = model.replaceAll(target.objects, target.fields);
    // Either way the model now holds the target, so this revision is saved (when nothing changed, the document was
    // dirty only by its revision, and Reset must not stay enabled doing nothing).
    this.#cleanRevisions = new Set([...this.#cleanRevisions, model.revision]);
    // `replaceAll` notified the model's listener before the revision counted as clean, so a write it started (or one
    // still waiting for the throttle) holds the dirty flag and `saved`: write again now, so the stored row is clean
    // with no `saved`. Its stamp is later than any earlier write's, so it wins.
    void this.#writeEditsNow();
    this.#loadImages();
    return changed;
  }

  /**
   * A clean point: `revision` is the document as saved, and `target` (its objects and values) is what Reset goes
   * back to; null when that can't be known (see `#fallbackTarget`), which leaves Reset disabled.
   */
  #markClean(revision: number, target: ResetTarget | null): void {
    this.#savedRevision = revision;
    this.#savedTarget = target;
    this.#cleanRevisions = new Set();
  }

  /** `#markClean` for the model as it is now. */
  #markCurrentClean(): void {
    this.#markClean(this.#edits.revision, { objects: this.#edits.objects, fields: this.#edits.fields });
  }

  /**
   * The document as its file shows it, for when no clean point was seen (stored unsaved edits from a version
   * that kept no target, or a stash that left it out): the boxes of the pages whose saved boxes were brought
   * back as boxes (`#restored`), in page order, and no values. Pages not restored already draw their boxes in
   * their content, so their objects must not be added again. Only right while the stored bytes are the last
   * save: when the entry keeps the original plus a last save (`keepsSaved`), the record describes the original
   * and not that save, so the target is unknown (null) and Reset must wait for the next clean point, never
   * dropping saved work.
   */
  #fallbackTarget(info: DocInfo, keepsSaved: boolean): ResetTarget | null {
    if (keepsSaved) return null;
    const objects = info.restorable
      .filter((r) => this.#restored.includes(r.page))
      .sort((a, b) => a.page - b.page)
      .flatMap((r) => r.objects);
    return { objects, fields: [] };
  }

  /** How many Redact and Whiteout boxes the edits hold, and how many added items they cut when saved. */
  removals(): { boxes: number; cut: number } {
    const objects = this.#edits.objects;
    return { boxes: objects.filter(isRedact).length, cut: cutIds(objects).size };
  }

  /** The open document's edits (objects and form values), with undo and redo. */
  get edits(): EditModel {
    return this.#edits;
  }

  /** The fillable form fields of the open document, as read when it opened; none while no document is shown. */
  get fields(): FormField[] {
    return this.#state.kind === 'ready' ? this.#state.info.fields : [];
  }

  /**
   * True when leaving the page would lose edits: they are unsaved and can't be stored (a password
   * document, storage off or full, a failed write of the edits or of a picture, or storage taken over
   * by a newer tab), or while a picture's write is still running: a hiding flush stashes edits that name
   * pictures synchronously, and the picture's bytes only land once the write finishes.
   */
  get unsafeToLeave(): boolean {
    return !this.#readOnly && this.dirty && (this.#editsTarget === null || this.#editsFailed || this.#stale || this.#failedImages.size > 0 || this.#imageWritesPending > 0);
  }

  /** True once a newer Leaflet in another tab upgraded storage. */
  get storageStale(): boolean {
    return this.#stale;
  }

  /**
   * True when another tab is editing the open document: this tab shows it with the editing tools
   * disabled, until Edit here instead (editHere) takes it over.
   */
  get readOnly(): boolean {
    return this.#readOnly;
  }

  /**
   * True when the open document's stored edits were written by a newer Leaflet (`fromNewer`): this tab
   * shows what it knows, read-only, and neither edits nor saves it, since a write would cut them down.
   */
  get newerEdits(): boolean {
    return this.#newer;
  }

  /**
   * True when the open document's stored edits couldn't be read from storage: this tab shows it read-only
   * with none loaded, takes no lock and stores nothing (a write would replace the edits it couldn't see),
   * and its saves leave the entry alone, until Try again (`retryEdits`) reads them.
   */
  get editsUnreadable(): boolean {
    return this.#unreadable;
  }

  /** The message of the last failed save, still showing as a notice, or null. It is announced at once (`urgent`). */
  get saveError(): string | null {
    return this.#saveError;
  }

  /**
   * True while the current engine has stopped answering (a request waiting for its stall threshold with nothing
   * coming back) and a document is loading, asking for its password or shown: the user can restart it
   * (`restartEngine`). Nothing is ever restarted automatically: a big file's save may just be slow.
   */
  get engineStalled(): boolean {
    const kind = this.#state.kind;
    return this.#stalled && (kind === 'loading' || kind === 'password' || kind === 'ready');
  }

  /** True while editHere is taking the document over. */
  get takingOver(): boolean {
    return this.#takingOver;
  }

  /**
   * True when a newer Leaflet in another tab upgraded storage while this document has edits: they
   * can't be stored from this tab anymore, so it should reload.
   */
  get needsReload(): boolean {
    return this.#stale && this.#editsTarget !== null && (this.dirty || this.#edits.objects.length > 0 || this.#edits.fields.length > 0);
  }

  /**
   * True while a save of the open document is in progress; saving again is ignored until it
   * finishes. A save left running by a closed or replaced document doesn't count.
   */
  get saving(): boolean {
    const state = this.#state;
    return state.kind === 'ready' && state.docId === this.#savingDocId;
  }

  /**
   * The file the Save preview shows (the bytes about to be written, under the name they get), or null. Nothing
   * is written or recorded as saved until `downloadPreview()`.
   */
  get savePreview(): { name: string; bytes: Uint8Array } | null {
    return this.#savePreview;
  }

  /** The engine holding the open document, for rendering. */
  get engine(): EngineClient | null {
    return this.#engine;
  }

  /**
   * Opens a file the user chose, gives it an address and remembers it. A file with the same bytes
   * as a remembered one (its original, or the file it was last saved to) reuses that entry, its
   * address, its last page and its edits.
   */
  async openFile(file: File, handle?: FileSystemFileHandle): Promise<void> {
    // An open the user starts is not the restart's: what it carried is forgotten.
    if (!this.#restarting) this.#carried = null;
    const docId = this.#begin(file.name, null);
    this.#opened = { file, handle: handle ?? null };
    const name = file.name;

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      // The bytes can't be read (a cloud file not downloaded, a file removed meanwhile): not a statement about the PDF.
      if (docId === this.#docCounter) this.#state = { kind: 'error', message: copy.errorFileUnreadable };
      return;
    }
    if (docId !== this.#docCounter) return;

    // Hash before the engine takes the bytes: the digest copies them as it starts.
    const hashing = sha256(bytes).catch(() => '');
    const outcome = await this.#openInEngine(bytes, docId);
    if (!outcome) return;
    const hash = await hashing;
    // A store still in progress (the same file opened or saved a moment ago) is found once it is written.
    await Promise.all(this.#hashWrites);
    if (docId !== this.#docCounter) return;
    let existing = await findBySha(hash);
    if (docId !== this.#docCounter) return;
    let opened = outcome;
    let edits: StoredEdits | null = null;
    let unreadable = false;
    if (existing) {
      // Edits written a moment ago (the same document left just now) are read once written.
      await Promise.all(this.#editWrites);
      const stored = existing.sha256 === hash ? await getEdits(existing.id) : await getRecent(existing.id);
      if (docId !== this.#docCounter) return;
      if (typeof stored === 'object' && stored !== null && 'bytes' in stored && stored.edits === 'unreadable') {
        // The file is the entry's last save, and whether it has stored edits can't be told: the file as
        // opened shows read-only, with the entry untouched, until a later read works (Try again).
        unreadable = true;
      } else if (typeof stored === 'object' && stored !== null && 'bytes' in stored && stored.edits) {
        // The file is the entry's last save, with its edits drawn in. Edit the stored original with
        // the edits on top instead, so a save never draws them a second time.
        const reopened = await this.#openInEngine(stored.bytes, docId);
        if (!reopened) return;
        opened = reopened;
        edits = stored.edits as StoredEdits;
      } else if (existing.sha256 === hash) {
        if (stored === 'unreadable') unreadable = true;
        else edits = stored as StoredEdits | null;
      } else {
        // The stored original or its edits are gone: the file as opened starts a new entry.
        existing = null;
      }
    }

    const id = existing?.id ?? newDocId();
    const own = handle ?? null;
    const locked = opened.status === 'needs-password';
    if (existing) {
      void this.#queue(id, () => updateRecent(id, { openedAt: Date.now(), name }, own));
    } else {
      const meta: RecentMetaV2 = {
        v: 2,
        id,
        name,
        size: file.size,
        sha256: hash,
        locked,
        // A locked document's page count is content of a protected file, so it isn't stored.
        pageCount: opened.status === 'ok' ? opened.info.pages.length : null,
        openedAt: Date.now(),
        page: 1,
        zoom: null,
        hasThumbnail: false,
        savedSha256: null,
        savedSize: null,
      };
      // The File itself, so the bytes are written from disk without another copy in memory.
      this.#queueHashWrite(id, async () => {
        const result = await putRecent(meta, file, own);
        if (result === 'stored') return;
        // Nowhere to keep edits either: leaving with unsaved ones now warns first.
        if (this.#editsTarget?.id === id && this.#editsTarget.docId === docId) this.#editsTarget = null;
        // Not stored, so the address would only claim it vanished after a reload: drop it.
        // Keep the entry's state: from the landing page, Back to start still goes Back to it.
        if (parseAddress(location.hash)?.id === id) history.replaceState(history.state, '', landingUrl());
        // Storage that is switched off isn't worth a notice; a file too large to keep is.
        if (result === 'full' && docId === this.#docCounter) this.#notRemembered = docId;
      });
    }

    const page = existing?.page ?? 1;
    this.#showAddress({ id, page });
    const pending: Pending = {
      docId,
      name,
      handle: own,
      recentId: id,
      created: !existing,
      initialPage: page - 1,
      initialZoom: existing?.zoom ?? null,
      needsThumbnail: !locked && !existing?.hasThumbnail,
      storeEdits: !locked,
      edits: locked ? null : edits,
      unreadable: !locked && unreadable ? true : undefined,
      readOnly: !locked && unreadable ? true : undefined,
      restore: { pages: [], objects: null },
      pictures: [],
      keepsSaved: (existing?.savedSha256 ?? null) !== null,
    };
    await this.#show(pending, opened);
  }

  /** Shows an opened document: restores its pages and takes its edit lock first, or asks for its password. */
  async #show(pending: Pending, outcome: Exclude<OpenOutcome, { status: 'unsupported' }>): Promise<void> {
    if (outcome.status !== 'ok') return this.#askPassword(pending);
    this.#markNewer(pending);
    // Asked for before the restore, so the engine renders page 1 with the boxes a saved file holds still drawn in.
    if (pending.recentId && pending.needsThumbnail && outcome.info.pages.length > 0) {
      const engine = this.#engine;
      if (engine) {
        pending.thumbnail = makeThumbnail(engine, outcome.info.pages[0]);
        pending.thumbnail.catch(() => {});
      }
    }
    // Before the lock, so a tab that shows the document read-only shows the same pages.
    if (!(await this.#restore(pending, outcome.info)) || !(await this.#claimFor(pending, outcome.info))) return;
    this.#ready(pending, outcome.info);
  }

  /** Edits from a newer Leaflet are shown read-only: a write from this version would cut them down. */
  #markNewer(pending: Pending): void {
    if (!pending.edits || !fromNewer(pending.edits)) return;
    pending.readOnly = true;
    pending.newer = true;
  }

  /**
   * Opens a remembered document, at `page` (0-based) or where it was last read. The address must
   * already name it: this doesn't add a history entry.
   */
  async openRecent(id: string, page?: number): Promise<void> {
    // Another document than the one a restart carried edits for: the user moved on.
    if (!this.#restarting && this.#carried?.recentId !== id) this.#carried = null;
    const docId = this.#begin('', id);
    // A document still being stored (opened a moment ago) is read once it is written.
    await this.#writes.get(id);
    if (docId !== this.#docCounter) return;
    const recent = await getRecent(id);
    if (docId !== this.#docCounter) return;
    if (recent === 'busy') {
      // Likely stored, but another tab is holding up storage: not the same as gone.
      this.#state = { kind: 'error', message: copy.errorStorageBusy };
      return;
    }
    if (!recent) {
      this.#state = { kind: 'error', message: copy.errorNotOnDevice };
      return;
    }
    const { meta, bytes, handle, edits } = recent;
    this.#state = { kind: 'loading', name: meta.name, recentId: id };
    // The file behind the handle may hold the original or the last save (written in place).
    this.#handleCheck = handle ? fingerprints(meta) : null;

    const outcome = await this.#openInEngine(bytes, docId);
    if (!outcome) return;
    void this.#queue(id, () => updateRecent(id, { openedAt: Date.now() }));
    const pending: Pending = {
      docId,
      name: meta.name,
      handle,
      recentId: id,
      created: false,
      initialPage: page ?? meta.page - 1,
      initialZoom: meta.zoom,
      needsThumbnail: !meta.locked && !meta.hasThumbnail,
      storeEdits: !meta.locked,
      edits: meta.locked || edits === 'unreadable' ? null : edits,
      unreadable: !meta.locked && edits === 'unreadable' ? true : undefined,
      readOnly: !meta.locked && edits === 'unreadable' ? true : undefined,
      restore: { pages: [], objects: null },
      pictures: [],
      keepsSaved: meta.savedSha256 !== null,
    };
    await this.#show(pending, outcome);
  }

  /**
   * Opens a remembered document from the landing page's list at its 1-based `page`, giving it a
   * history entry as opening a file does, so Back returns to the landing page.
   */
  openFromList(id: string, page: number): Promise<void> {
    this.#carried = null;
    this.#showAddress({ id, page });
    return this.openRecent(id, page - 1);
  }

  /** Forgets a remembered document and its stored bytes, after any write still queued for it. */
  removeRecent(id: string): Promise<void> {
    this.#passwords.delete(id);
    if (this.#carried?.recentId === id) this.#carried = null;
    return this.#queue(id, () => removeRecent(id));
  }

  /** Forgets every remembered document, after every write still queued. */
  async clearRecents(): Promise<void> {
    this.#passwords.clear();
    this.#carried = null;
    await this.settled();
    await clearRecents();
  }

  /** Resolves once every queued storage write (documents, thumbnails, positions, edits) has finished. */
  async settled(): Promise<void> {
    while (this.#writes.size > 0 || this.#editWrites.size > 0 || this.#imageWrites.size > 0) {
      await Promise.allSettled([...this.#writes.values(), ...this.#editWrites, ...this.#imageWrites]);
    }
  }

  async submitPassword(password: string): Promise<void> {
    const pending = this.#pending;
    const engine = this.#engine;
    if (!pending || !engine || this.#state.kind !== 'password') return;
    const isCurrent = () => this.#pending === pending && this.#state.kind === 'password';

    let info: DocInfo | null;
    try {
      info = await engine.unlock(password);
    } catch {
      if (isCurrent()) this.#engineFailed();
      return;
    }
    if (!isCurrent()) return;

    if (info === null) {
      this.#state = { kind: 'password', name: pending.name, wrong: true, recentId: pending.recentId };
    } else {
      if (pending.recentId) this.#passwords.set(pending.recentId, password);
      await this.#unlocked(pending, info, isCurrent);
    }
  }

  /**
   * Saves a full rewrite of the open document with its edits drawn in. A document that had a password or
   * restrictions, was signed or was repaired is never overwritten: it is saved as a new copy (`report
   * (unlocked).pdf`, `report (copy).pdf`). What the stored entry keeps is in AGENTS.md, "Recent documents".
   */
  save(): Promise<void> {
    const docId = this.#state.kind === 'ready' ? this.#state.docId : null;
    const done = this.#saveNow();
    if (docId !== null) {
      const run = { docId, done };
      this.#saveRun = run;
      void done.then(() => {
        if (this.#saveRun === run) this.#saveRun = null;
      });
    }
    return done;
  }

  /**
   * Saves a copy of the form with its answers locked in (`report (flattened).pdf`): the fields are
   * baked into the pages. Always a new file, never over the open one, and nothing else changes: no
   * stored entry, no saved revision, no file handle, no name. The document stays fillable. Where the
   * browser has a PDF viewer it is previewed first (see `savePreview`).
   */
  async saveFlattened(): Promise<void> {
    const state = this.#state;
    const engine = this.#engine;
    // Edits from a newer Leaflet are never saved from here: the file would silently lack what this version can't read.
    if (state.kind !== 'ready' || !engine || this.#savingDocId === state.docId || this.#newer) return;
    const { docId } = state;
    const isCurrent = () => this.#isReady(docId);
    const model = this.#edits;
    const preview = shouldPreview(previewEnv());
    this.#savingDocId = docId;
    this.#saveError = null;
    let shown: ShownPreview | null = null;
    try {
      const strategy = chooseSaveStrategy({
        hasFileHandle: false,
        canWriteHandle: false,
        canShareFiles: canShareFiles(),
        isTouchApple: isTouchApple(),
      });
      const bytes = await engine.save([...model.objects], (hash) => images.bytes(hash), { fields: [...model.fields], flatten: true });
      // Another file was opened meanwhile; these bytes may belong to either, so drop them.
      if (!isCurrent()) return;
      const name = flattenedName(state.name);
      if (preview) {
        shown = this.#showPreview(docId, name, bytes, null);
        // Cancel, or the document was left.
        if (!(await shown.decision) || !isCurrent()) return;
      }
      await saveFile(bytes, name, strategy);
    } catch (err) {
      if (isCurrent()) this.#saveError = saveErrorMessage(err);
    } finally {
      if (this.#savingDocId === docId) this.#savingDocId = null;
      shown?.finish();
    }
  }

  /**
   * Shows the built file in the Save preview and waits for the answer: `downloadPreview` resolves the decision with
   * what Download needs, `cancelPreview` (or leaving the document) with null. `finish` ends what `downloadPreview` returns.
   */
  #showPreview(
    docId: number,
    name: string,
    bytes: Uint8Array,
    handle: FileSystemFileHandle | null,
  ): ShownPreview {
    let resolve!: (decision: PreviewDecision) => void;
    const decision = new Promise<PreviewDecision>((r) => (resolve = r));
    let finish!: () => void;
    const finished = new Promise<void>((r) => (finish = r));
    this.#previewPending = { docId, handle, resolve, finished };
    this.#savePreview = { name, bytes };
    return { decision, finish };
  }

  /** Takes the preview down and answers the save waiting on it. Null when none is open. */
  #closePreview(decision: PreviewDecision): PreviewPending | null {
    const pending = this.#previewPending;
    if (!pending) return null;
    this.#previewPending = null;
    this.#savePreview = null;
    pending.resolve(decision);
    return pending;
  }

  /**
   * Download in the Save preview: writes the previewed file as a save would. Call it synchronously from the
   * button's own click: the file handle's permission is asked for first, within the gesture, before anything
   * else is awaited. Resolves once the file is written (or failed, with the notice).
   */
  downloadPreview(): Promise<void> {
    const pending = this.#previewPending;
    if (!pending) return Promise.resolve();
    const permission = pending.handle ? canWriteHandle(pending.handle) : Promise.resolve(false);
    this.#closePreview({ permission });
    return pending.finished;
  }

  /** Cancel in the Save preview: nothing is written, and nothing is stored or counted as saved. */
  cancelPreview(): void {
    this.#closePreview(null);
  }

  async #saveNow(): Promise<void> {
    const state = this.#state;
    const engine = this.#engine;
    if (state.kind !== 'ready' || !engine || this.#savingDocId === state.docId || this.#newer) return;
    const { docId, recentId } = state;
    const isCurrent = () => this.#isReady(docId);
    // What is saved is the edits as they are now; edits made while saving stay unsaved.
    const model = this.#edits;
    const objects = model.objects;
    const fields = model.fields;
    // Objects or values: either is an edit the saved file has drawn or written in.
    const hasEdits = objects.length > 0 || fields.length > 0;
    const revision = model.revision;
    // Decided now: by the time the file is written the document may have been left. The saved file
    // has the edits drawn in, so the entry keeps the original and the edits (stored as saved), never
    // the saved bytes: reopening would draw them twice.
    const target = this.#editsTarget;
    const storeOriginal = hasEdits && target !== null && target.id === recentId && target.docId === docId;
    const preview = shouldPreview(previewEnv());
    this.#savingDocId = docId;
    this.#saveError = null;
    let shown: ShownPreview | null = null;
    try {
      const { info } = state;
      const unlocked = info.wasEncrypted || info.restricted;
      const keepOriginal = unlocked || info.signed || info.repaired;
      let name = unlocked ? unlockedName(state.name) : keepOriginal ? copyName(state.name) : state.name;
      let handle = keepOriginal ? null : this.#fileHandle;
      let writable = false;
      let asCopy = keepOriginal;
      // Whether the file may be overwritten in place: the user's permission (asked for while the click still
      // counts as a user gesture) and the check that the file is still what Leaflet stored.
      const settle = async (permission: Promise<boolean>): Promise<boolean> => {
        writable = handle ? await permission : false;
        const check = this.#handleCheck;
        if (handle && writable && check && !(await handleMatches(handle, check))) {
          // Changed by another app since Leaflet stored it: never overwrite that, save a copy beside it.
          if (!isCurrent()) return false;
          name = copyName(state.name);
          handle = null;
          writable = false;
          asCopy = true;
          this.#fileHandle = null;
          this.#handleCheck = null;
        }
        return true;
      };
      const strategyNow = () =>
        chooseSaveStrategy({
          hasFileHandle: handle !== null,
          canWriteHandle: writable,
          canShareFiles: canShareFiles(),
          isTouchApple: isTouchApple(),
        });
      let strategy: SaveStrategy | null = null;
      if (!preview) {
        // Ask for write access first, while the click still counts as a user gesture.
        if (!(await settle(handle ? canWriteHandle(handle) : Promise.resolve(false)))) return;
        strategy = strategyNow();
      }
      // The engine also renders page 1 of what it saves, for the list's thumbnail: with the boxes drawn in
      // and the fields as written. Never for a password document, whose first page isn't kept.
      const { bytes, preview: thumb } = await engine.saveWithPreview([...objects], (hash) => images.bytes(hash), {
        fields: [...fields],
        ...(recentId && !info.wasEncrypted && !this.#readOnly ? { preview: THUMBNAIL_SIZE } : {}),
      });
      // Another file was opened meanwhile; these bytes may belong to either, so drop them.
      if (!isCurrent()) return;
      if (preview) {
        // Nothing is written until Download, which asks for write access from its own click.
        shown = this.#showPreview(docId, name, bytes, handle);
        const decision = await shown.decision;
        if (!decision || !isCurrent()) return;
        if (!(await settle(decision.permission))) return;
        strategy = strategyNow();
      }
      const thumbnail = thumb ? encodeThumbnail(thumb).catch(() => null) : Promise.resolve(null);
      // A password document's entry becomes its unlocked original plus the edits, so the
      // boxes stay boxes. Asked for now, while this document is the one open in the engine.
      const toUnlocked = info.wasEncrypted && recentId !== null;
      const original = toUnlocked && hasEdits && !storeOriginal ? engine.original().catch(() => null) : Promise.resolve(null);
      const result = await saveFile(bytes, name, strategy!, handle ?? undefined);
      if (result !== 'saved' || !isCurrent() || this.#state.kind !== 'ready') return;
      await this.#afterWrite({
        docId,
        recentId,
        info,
        model,
        objects,
        fields,
        hasEdits,
        revision,
        target,
        storeOriginal,
        name,
        asCopy,
        handle,
        strategy: strategy!,
        bytes,
        thumbnail,
        original,
        toUnlocked,
        unlocked,
      });
    } catch (err) {
      if (isCurrent()) this.#saveError = saveErrorMessage(err);
    } finally {
      if (this.#savingDocId === docId) this.#savingDocId = null;
      shown?.finish();
    }
  }

  /** What a save does once its file is written: the saved revision, the edits and the entry (see AGENTS.md, "Recent documents"). */
  async #afterWrite(c: {
    docId: number;
    recentId: string | null;
    info: DocInfo;
    model: EditModel;
    objects: readonly PageObject[];
    fields: readonly FormValue[];
    hasEdits: boolean;
    revision: number;
    target: { id: string; docId: number } | null;
    storeOriginal: boolean;
    name: string;
    asCopy: boolean;
    handle: FileSystemFileHandle | null;
    strategy: SaveStrategy;
    bytes: Uint8Array;
    thumbnail: Promise<Blob | null>;
    original: Promise<Uint8Array | null>;
    toUnlocked: boolean;
    unlocked: boolean;
  }): Promise<void> {
    const { docId, recentId, info, model, objects, fields, hasEdits, revision, target, storeOriginal, name, asCopy, handle, strategy, bytes, thumbnail, original, toUnlocked, unlocked } = c;
    const current = this.#state;
    if (asCopy && current.kind === 'ready') this.#state = { ...current, name };
    const hash = await sha256(bytes).catch(() => '');
    // Only a file written in place keeps its handle. A download or share (a copy, or write access
    // refused) leaves the file behind the handle as it was, so it no longer matches what is stored.
    const written = strategy === 'overwrite' ? handle : null;
    // The file on disk now holds exactly what was saved.
    if (written && this.#handleCheck) this.#handleCheck = [{ size: bytes.byteLength, sha256: hash }];
    if (this.#edits === model) this.#markClean(revision, { objects, fields });
    // Only while the document is still the one being edited: otherwise its edits weren't written now.
    const editsWritten = this.#editsTarget === target ? this.#writeEditsNow() : Promise.resolve(false);
    if (recentId) {
      // An unlocked copy has no password, so its page count is no longer a secret.
      const renamed = asCopy ? (unlocked ? { name, locked: false, pageCount: info.pages.length } : { name }) : {};
      this.#queueHashWrite(recentId, async () => {
        // Another tab edits this document (now, or since this save started): its entry is that tab's.
        if (this.#handedOver.has(docId)) return;
        // Only once the edits are stored: the original alone would lose the saved boxes.
        if (storeOriginal && (await editsWritten)) {
          await updateRecent(recentId, { ...renamed, savedSha256: hash || null, savedSize: bytes.byteLength }, written);
          // The entry keeps the original bytes, so its thumbnail was the original page 1: now the saved one.
          await this.#putPreview(recentId, await thumbnail);
          return;
        }
        const unlockedOriginal = await original;
        if (toUnlocked && (!hasEdits || unlockedOriginal)) {
          // Without boxes the saved file is the unlocked original; with them, the worker's decrypted copy.
          const kept = unlockedOriginal ?? bytes;
          const keptHash = unlockedOriginal ? await sha256(unlockedOriginal).catch(() => '') : hash;
          if (!(await replaceBytes(recentId, kept, keptHash, null))) return;
          await updateRecent(recentId, unlockedOriginal ? { ...renamed, savedSha256: hash || null, savedSize: bytes.byteLength } : renamed);
          await this.#startStoringEdits(recentId, docId);
          return;
        }
        // The entry is about to hold the saved file, boxes drawn in. Any stored edits would draw
        // them a second time: stop storing them, swap the bytes, and only then remove them, so a
        // failed swap (storage full) leaves the original and its edits agreeing.
        const stopped = hasEdits && target !== null && this.#editsTarget === target;
        if (stopped) this.#editsTarget = null;
        if (!(await replaceBytes(recentId, bytes, hash, written))) {
          // The entry still holds the original, so its edits (as saved, not dirty) reopen correctly:
          // keep storing them instead of leaving every later edit unstored.
          if (stopped && target) this.#resumeStoring(target, docId);
          return;
        }
        if (hasEdits) await removeEdits(recentId);
        if (asCopy) await updateRecent(recentId, renamed);
        // replaceBytes dropped the thumbnail. The engine's preview is what was saved; without one (it
        // couldn't render) the page shown now is the best there is.
        if (info.wasEncrypted) return;
        const image = await thumbnail;
        if (image) await this.#putPreview(recentId, image);
        else this.#storeThumbnail(recentId, docId, info);
      });
    }
  }

  /**
   * A save stopped storing the edits (see #saveNow) and then couldn't swap the entry's bytes: start again,
   * with what the document holds now. Not when the document changed, this tab went read-only, lost its edit
   * lock, or something else already started storing meanwhile.
   */
  #resumeStoring(target: { id: string; docId: number }, docId: number): void {
    if (docId !== this.#docCounter || this.#readOnly || this.#editsTarget !== null) return;
    const lock = this.#lock;
    const holds = typeof navigator === 'undefined' || !navigator.locks || (lock !== null && lock.id === target.id && lock.docId === docId);
    if (!holds) return;
    this.#editsTarget = target;
    void this.#writeEditsNow();
  }

  /**
   * Starts storing the open document's edits, for a password document whose entry just became its
   * unlocked original. Not when another tab holds its edit lock (it switched first): then this tab
   * keeps not storing them.
   */
  async #startStoringEdits(id: string, docId: number): Promise<void> {
    if (docId !== this.#docCounter || this.#editsTarget !== null || this.#readOnly) return;
    if (!(await this.#claim(id, docId, 'now')) || docId !== this.#docCounter || this.#readOnly) return;
    this.#editsTarget = { id, docId };
    this.#editsFailed = false;
    // Pictures placed while the edits weren't stored are in memory only: store them before the
    // edits that name them (the edits write waits for these).
    for (const hash of imagesFor([...this.#edits.objects])) {
      const blob = images.blob(hash);
      if (blob) this.#storeBlob(hash, blob);
    }
    await this.#writeEditsNow();
  }

  /** Gives up on the file waiting for a password. A file just opened is forgotten again. */
  cancelPassword(): void {
    if (this.#state.kind !== 'password') return;
    const pending = this.#pending;
    this.#pending = null;
    this.#carried = null;
    this.#state = { kind: 'empty' };
    const id = pending?.recentId;
    if (id) {
      if (pending?.created) void this.#queue(id, () => removeRecent(id));
      // Like leave(): Back when the landing page is the entry before, otherwise replace the address.
      if (parseAddress(location.hash)?.id === id) {
        if (isEntryFromLanding(history.state)) history.back();
        else history.replaceState(null, '', landingUrl());
      }
    }
    this.#engine?.close().catch(() => {});
  }

  /**
   * Back to the landing page, keeping the document remembered. Synchronous, so focus can move on
   * straight away; the engine closes the document in the background. With `push`, the address
   * moves to the landing page: Back in history when the document was opened from there (so
   * Forward returns to it), otherwise a new entry. The router passes false when the browser
   * already moved.
   */
  leave({ push = true }: { push?: boolean } = {}): void {
    const kind = this.#state.kind;
    if (kind === 'empty') return;
    this.#carried = null;
    this.flush();
    this.#reset();
    this.#state = { kind: 'empty' };
    if (push) {
      // Like the browser's Back when the landing page is the entry before, so Forward returns here.
      if (isEntryFromLanding(history.state)) history.back();
      else if (location.hash) history.pushState(null, '', landingUrl());
    }
    if (kind !== 'error') this.#engine?.close().catch(() => {});
  }

  /** The topmost page on screen changed (0-based). */
  pageChanged(index: number): void {
    const position = this.#currentPosition();
    if (!position || position.page === index + 1) return;
    position.page = index + 1;
    this.#positionChanged(position);
  }

  /** The zoom changed; null when it is the automatic fit, which a new width should redo. */
  zoomChanged(zoom: number | null): void {
    const position = this.#currentPosition();
    if (!position || position.zoom === zoom) return;
    position.zoom = zoom;
    this.#positionChanged(position);
  }

  /**
   * Writes everything still waiting for a throttle (position and edits). With `hiding`, the tab is
   * going away (or may be discarded while hidden): edits are also stashed synchronously, since an
   * IndexedDB write started now may never land.
   */
  flush({ hiding = false }: { hiding?: boolean } = {}): void {
    // Text still being composed in a box is part of the edits from here on.
    editor.commit();
    this.#flushPosition();
    if (this.#editsTimer !== null) clearTimeout(this.#editsTimer);
    this.#editsTimer = null;
    const target = this.#editsTarget;
    if (hiding && this.#editsTouched && target && target.docId === this.#docCounter) {
      const at = editsStamp();
      // A stash that can't be written (localStorage full: an edited line carries its glyph maps) leaves the
      // asynchronous write as the only copy, which an unloading page may drop, so it counts as a failed write
      // until that write lands (which then clears it).
      if (!stashEdits(target.id, this.#editsBody(), at)) this.#editsFailed = true;
      this.#editsPending = true;
      this.#writeEdits(at);
    } else {
      this.#writeEdits();
    }
  }

  /**
   * Reloads the page for a newer Leaflet (storage went stale): the edits are stashed first, which
   * the newer version reads, so the leave-page warning is skipped when they were stashed.
   */
  reloadForUpdate(): void {
    editor.commit();
    this.#flushPosition();
    const target = this.#editsTarget;
    let safe = !this.dirty;
    if (target && target.docId === this.#docCounter) {
      safe = stashEdits(target.id, this.#editsBody(), editsStamp()) || safe;
    }
    this.#unloadPass = safe;
    location.reload();
  }

  /**
   * Before reloading into a new version: writes the edits now and waits for every storage write, so
   * they come back after the reload. Resolves false when they couldn't be kept (`unsafeToLeave`):
   * then the reload mustn't happen.
   */
  async prepareForUpdate(): Promise<boolean> {
    // A picture's write still running makes leaving unsafe only until it lands: wait for it, not give up.
    await Promise.allSettled([...this.#imageWrites]);
    if (this.unsafeToLeave) return false;
    this.flush();
    await this.settled();
    return !this.unsafeToLeave;
  }

  /** True once, right after reloadForUpdate stashed the edits: the leave-page warning isn't needed. */
  takeUnloadPass(): boolean {
    const pass = this.#unloadPass;
    this.#unloadPass = false;
    return pass;
  }

  /** Writes a page or zoom change still waiting for the throttle, for example as the tab goes away. */
  #flushPosition(): void {
    if (this.#positionTimer !== null) clearTimeout(this.#positionTimer);
    this.#positionTimer = null;
    this.#writePosition();
  }

  /** Copy strings for the current document's notices, in order, minus any the user dismissed. */
  notices(): string[] {
    const state = this.#state;
    if (state.kind !== 'ready') return [];
    const { info } = state;
    const all: string[] = [];
    if (info.repaired) all.push(copy.noticeRepaired);
    if (info.signed) all.push(copy.noticeSigned);
    if (info.restricted) all.push(copy.noticeRestricted);
    if (info.wasEncrypted) all.push(copy.noticeUnlocked);
    if (info.xfa === 'hybrid' && info.fields.length > 0) all.push(copy.noticeXfaHybrid);
    if (this.#notRemembered === state.docId) all.push(copy.noticeNotRemembered);
    all.push(...textNotices(this.#edits.objects, (page) => this.peekRuns(page)));
    for (const n of RAISED) if (this.#raised.includes(n)) all.push(n);
    const shown = all.filter((n) => !this.#dismissed.includes(n));
    // A save error comes first: it is the newest and needs action.
    return this.#saveError ? [this.#saveError, ...shown] : shown;
  }

  /** Hides a notice until another document is opened. */
  dismissNotice(notice: string): void {
    if (notice === this.#saveError) {
      // Not remembered: a later failed save shows it again.
      this.#saveError = null;
      return;
    }
    if (this.#raised.includes(notice)) {
      this.#raised = this.#raised.filter((n) => n !== notice);
      return;
    }
    if (!this.#dismissed.includes(notice)) this.#dismissed.push(notice);
  }

  /**
   * Keeps a picture about to be placed: in memory, for the overlay and the save, and, when this
   * document's edits are stored, in storage first, so the object that names it never outlives its
   * bytes after a reload. A write that fails leaves the picture in memory and counts as unsaved work
   * that leaving would lose (`unsafeToLeave`) until a later write of it lands. False when another
   * document was opened meanwhile (nothing should be placed then).
   */
  async storeImage(p: Pick<PreparedImage, 'hash' | 'type' | 'bytes'>): Promise<boolean> {
    const docId = this.#docCounter;
    images.add(p);
    if (this.#editsTarget !== null) {
      const ok = await putImage(p.hash, p.type, new Blob([p.bytes.slice()], { type: p.type }));
      if (docId !== this.#docCounter) return false;
      this.#imageWritten(p.hash, ok);
    }
    return docId === this.#docCounter;
  }

  /** Remembers a picture's write, so the edits' next write waits for it, and what a failure means. */
  #trackImageWrite(hash: string, write: Promise<boolean>): void {
    const docId = this.#docCounter;
    const done = write.then((ok) => {
      if (docId === this.#docCounter) {
        this.#imageWritten(hash, ok);
        this.#imageWritesPending--;
      }
    });
    this.#imageWritesPending++;
    this.#imageWrites.add(done);
    void done.then(() => this.#imageWrites.delete(done));
  }

  /** Writes a picture held in memory (the cache's Blob carries its type) to storage, tracked like the others. */
  #storeBlob(hash: string, blob: Blob): void {
    this.#trackImageWrite(hash, putImage(hash, blob.type as PreparedImage['type'], blob));
  }

  /** A picture's write to storage finished: remember whether a reload would lose it. */
  #imageWritten(hash: string, ok: boolean): void {
    if (ok === this.#failedImages.has(hash)) {
      const next = new Set(this.#failedImages);
      if (ok) next.delete(hash);
      else next.add(hash);
      this.#failedImages = next;
    }
  }

  /** Shows the notice for a picked file that can't be used as an image, until it is dismissed. */
  imageUnreadable(): void {
    this.#raise(copy.errorImageUnreadable);
  }

  /** Shows the notice for a photo of a signature with no ink in it, until it is dismissed. */
  noInkFound(): void {
    this.#raise(copy.noInkFound);
  }

  /** Shows the notice for a page with no text to mark, until it is dismissed. */
  noTextToMark(): void {
    this.#raise(copy.noTextToMark);
  }

  /** Shows the notice for a Copy or Cut the browser refused, until it is dismissed. */
  copyFailed(): void {
    this.#raise(isApple(navigator.platform) ? copy.copyFailedMac : copy.copyFailedOther);
  }

  /** Shows the notice for a Paste the browser refused to read for a button, until it is dismissed. */
  pasteUseKeys(): void {
    this.#raise(isApple(navigator.platform) ? copy.pasteUseKeysMac : copy.pasteUseKeysOther);
  }

  /** Takes the `pasteUseKeys` notice down: a paste has placed something, so the advice is out of date. */
  pasteWorked(): void {
    this.#raised = this.#raised.filter((n) => n !== copy.pasteUseKeysMac && n !== copy.pasteUseKeysOther);
  }

  /** Shows the notice for a picture to copy that this device no longer has, until it is dismissed. */
  imageMissing(): void {
    this.#raise(copy.copyImageMissing);
  }

  /** Shows `text` (one of the editing tools' notices) until it is dismissed, even if it was before. */
  #raise(text: string): void {
    if (!this.#raised.includes(text)) this.#raised = [...this.#raised, text];
    this.#dismissed = this.#dismissed.filter((n) => n !== text);
  }

  /**
   * The characters of page `index` (0-based) and their quads, for marking text. Cached per page (a press and its
   * moves share one read). Null when the page's text couldn't be read (the engine failed, or there is no document):
   * that is not a page with no text, and isn't cached, so the next press asks again.
   */
  pageText(index: number): Promise<PageText | null> {
    const engine = this.#engine;
    if (!engine || this.#state.kind !== 'ready') return Promise.resolve(null);
    const cached = this.#pageTexts.get(index);
    if (cached) return cached;
    const cache = this.#pageTexts;
    const read: Promise<PageText | null> = engine.pageText(index).catch(() => {
      if (cache.peek(index) === read) cache.delete(index);
      return null;
    });
    cache.set(index, read);
    return read;
  }

  /** The form lines of page `index` that added text snaps to. Cached per page; callers fire and forget; a failed read gives none and isn't cached. */
  pageRules(index: number): Promise<Rule[]> {
    const engine = this.#engine;
    if (!engine || this.#state.kind !== 'ready') return Promise.resolve([]);
    const cached = this.#pageRules.get(index);
    if (cached) return cached.promise;
    const cache = this.#pageRules;
    const entry: { promise: Promise<Rule[]>; rules: Rule[] | null } = { promise: Promise.resolve([]), rules: null };
    entry.promise = engine.pageRules(index).then(
      (rules) => {
        // A read that outlived its document (the cache was cleared) is not kept.
        if (cache.peek(index) === entry) entry.rules = rules;
        return rules;
      },
      () => {
        if (cache.peek(index) === entry) cache.delete(index);
        return [];
      },
    );
    cache.set(index, entry);
    return entry.promise;
  }

  /** The rules of page `index` if they have been read, else null: placing never waits for the engine. */
  peekRules(index: number): Rule[] | null {
    return this.#pageRules.peek(index)?.rules ?? null;
  }

  /** The text runs of page `index` that Edit text can pick, and the embedded fonts they can be redrawn in. Cached per page; a failed read gives none and isn't cached. `peekRuns` readers update when a read lands. */
  pageRuns(index: number): Promise<PageRuns> {
    const empty: PageRuns = { runs: [], fonts: {} };
    const engine = this.#engine;
    if (!engine || this.#state.kind !== 'ready') return Promise.resolve(empty);
    const cached = this.#pageRuns.get(index);
    if (cached) return cached.promise;
    const cache = this.#pageRuns;
    const entry: { promise: Promise<PageRuns>; runs: PageRuns | null } = { promise: Promise.resolve(empty), runs: null };
    entry.promise = engine.pageRuns(index).then(
      (runs) => {
        // A read that outlived its document (the cache was cleared) is not kept.
        if (cache.peek(index) === entry) {
          entry.runs = runs;
          this.#runsVersion++;
        }
        return runs;
      },
      () => {
        if (cache.peek(index) === entry) cache.delete(index);
        return empty;
      },
    );
    cache.set(index, entry);
    return entry.promise;
  }

  /** The runs of page `index` if they have been read, else null. Reactive: it changes when a read lands. */
  peekRuns(index: number): PageRuns | null {
    void this.#runsVersion;
    return this.#pageRuns.peek(index)?.runs ?? null;
  }

  /**
   * The glyph outlines loaded so far for embedded font `fontId` (SVG path data in em units, y up; an empty string for a
   * glyph with no outline), by glyph id. Reactive: it grows as `requestGlyphs` answers land. Cleared with each document.
   */
  glyphOutlines(fontId: string): ReadonlyMap<number, string> {
    let map = this.#glyphs.get(fontId);
    if (!map) {
      map = new SvelteMap();
      this.#glyphs.set(fontId, map);
    }
    return map;
  }

  /**
   * Asks the worker for the outlines of those of `gids` of font `fontId` not loaded or asked for yet, batched into one
   * request per font per turn. `page` (0-based) is the line's own, so a font used only past page 300 is found after a
   * reload. A failed request isn't repeated for this document.
   */
  requestGlyphs(fontId: string, gids: readonly number[], page: number): void {
    const engine = this.#engine;
    if (!engine || this.#state.kind !== 'ready') return;
    const have = this.glyphOutlines(fontId);
    const asked = this.#glyphsAsked.get(fontId) ?? new Set<number>();
    this.#glyphsAsked.set(fontId, asked);
    const fresh = [...new Set(gids)].filter((g) => g >= 0 && !have.has(g) && !asked.has(g) && !this.#glyphsFailed.has(`${fontId}:${g}`));
    if (fresh.length === 0) return;
    for (const g of fresh) asked.add(g);
    const queued = this.#glyphsQueued.get(fontId);
    if (queued) for (const g of fresh) queued.gids.add(g);
    else {
      this.#glyphsQueued.set(fontId, { gids: new Set(fresh), page });
      const docId = this.#docCounter;
      queueMicrotask(() => this.#sendGlyphs(engine, docId, fontId));
    }
  }

  /** Sends the glyph ids queued for `fontId` in batches the worker accepts, and stores the answers. */
  #sendGlyphs(engine: EngineClient, docId: number, fontId: string): void {
    const queued = this.#glyphsQueued.get(fontId);
    if (docId !== this.#docCounter || !queued) return;
    this.#glyphsQueued.delete(fontId);
    const map = this.glyphOutlines(fontId) as SvelteMap<number, string>;
    const asked = this.#glyphsAsked.get(fontId);
    const all = [...queued.gids];
    for (let i = 0; i < all.length; i += GLYPHS_PER_REQUEST) {
      const gids = all.slice(i, i + GLYPHS_PER_REQUEST);
      engine.glyphOutlines(fontId, gids, queued.page).then(
        (outlines) => {
          if (docId !== this.#docCounter) return;
          for (const g of gids) {
            map.set(g, outlines[g] ?? '');
            asked?.delete(g);
          }
        },
        () => {
          if (docId !== this.#docCounter) return;
          for (const g of gids) {
            asked?.delete(g);
            this.#glyphsFailed.add(`${fontId}:${g}`);
          }
        },
      );
    }
  }

  /** Reads the pictures the shown objects name from storage (those not in memory already). */
  #loadImages(): void {
    void images.load(imagesFor([...this.#edits.objects]));
  }

  /**
   * Brings the pictures of the pages restored from the saved file into memory and, where edits are
   * stored, into storage (a stored picture under its recorded hash is only refreshed), then reads
   * whatever the shown objects still need.
   */
  #restoreImages(pending: Pending): void {
    for (const image of pending.pictures) {
      images.add(image);
      if (this.#editsTarget === null) continue;
      this.#trackImageWrite(image.hash, putImage(image.hash, image.type, new Blob([image.bytes.slice()], { type: image.type })));
    }
    this.#loadImages();
  }

  /** Whether document `docId` is the one shown (so results for it still count). */
  #isReady(docId: number): boolean {
    return this.#state.kind === 'ready' && this.#state.docId === docId;
  }

  /** Starts a new open: earlier results are dropped from here on. Returns its docId. */
  #begin(name: string, recentId: string | null): number {
    this.flush();
    this.#reset();
    this.#state = { kind: 'loading', name, recentId };
    return this.#docCounter;
  }

  /** Forgets everything about the current document and makes results still in flight stale. */
  #reset(): void {
    // The Save preview of the old document closes with it, writing nothing.
    this.#closePreview(null);
    ++this.#docCounter;
    this.#pending = null;
    this.#opened = null;
    // A cancelled or failed open must not leave the previous file's handle behind.
    this.#fileHandle = null;
    this.#dismissed = [];
    this.#saveError = null;
    this.#raised = [];
    this.#pageTexts.clear();
    this.#pageRules.clear();
    this.#pageRuns.clear();
    this.#glyphs.clear();
    this.#glyphsAsked.clear();
    this.#glyphsQueued.clear();
    this.#glyphsFailed.clear();
    this.#failedImages = new Set();
    // The old document's picture writes finish on their own; they no longer count (see #trackImageWrite).
    this.#imageWritesPending = 0;
    images.reset();
    this.#notRemembered = null;
    this.#position = null;
    this.#handleCheck = null;
    if (this.#editsTimer !== null) clearTimeout(this.#editsTimer);
    this.#editsTimer = null;
    this.#editsPending = false;
    this.#editsTouched = false;
    this.#editsTarget = null;
    this.#editsFailed = false;
    this.#edits = this.#newEdits();
    this.#markCurrentClean();
    this.#savedTarget = null;
    this.#readOnly = false;
    this.#newer = false;
    this.#unreadable = false;
    this.#takingOver = false;
    this.#restored = [];
    this.#namedImages = new Set();
    this.#releaseLock();
    editor.reset();
  }

  /** A fresh, empty edit model whose changes are stored (once the document is ready). */
  #newEdits(): EditModel {
    return new EditModel((model) => {
      if (model === this.#edits) this.#editsChanged();
    });
  }

  /** Writes now if nothing was written in the last EDITS_THROTTLE_MS, otherwise when that ends. */
  #editsChanged(): void {
    if (!this.#editsTarget) return;
    this.#editsPending = true;
    this.#editsTouched = true;
    if (this.#editsTimer !== null) return;
    this.#writeEdits();
    this.#editsTimer = setTimeout(this.#editsTick, EDITS_THROTTLE_MS);
  }

  #editsTick = (): void => {
    this.#editsTimer = null;
    if (!this.#editsPending) return;
    this.#writeEdits();
    this.#editsTimer = setTimeout(this.#editsTick, EDITS_THROTTLE_MS);
  };

  /** Writes the edits and whether they are saved straight away (after a save, the flag changed). */
  #writeEditsNow(): Promise<boolean> {
    if (!this.#editsTarget) return Promise.resolve(false);
    this.#editsPending = true;
    this.#editsTouched = true;
    return this.#writeEdits();
  }

  /**
   * Stores again each picture in memory that `objects` name and the last write didn't: a picture
   * whose object was deleted may be swept from storage by another tab (after the grace period)
   * before Undo brings the object back, and edits must never name a picture storage lacks. The
   * write refreshes a picture still stored. The edits' write waits for these (see #writeEdits).
   */
  #storeReturnedImages(objects: readonly PageObject[]): void {
    const named = new Set(imagesFor([...objects]));
    for (const hash of named) {
      if (this.#namedImages.has(hash)) continue;
      const blob = images.blob(hash);
      if (blob) this.#storeBlob(hash, blob);
    }
    this.#namedImages = named;
  }

  /** What a write of the open document's edits holds. */
  #editsBody(): EditsBody {
    const dirty = this.dirty;
    // While unsaved, the stored edits also carry the document as last saved, so Reset still works after a reload.
    const saved = dirty && this.#savedTarget ? { saved: this.#savedTarget } : {};
    return { objects: this.#edits.objects, fields: this.#edits.fields, dirty, restored: this.#restored, ...saved };
  }

  /** Writes the edits if a write is pending. Resolves whether it landed (false when nothing was written). */
  #writeEdits(at?: number): Promise<boolean> {
    const target = this.#editsTarget;
    if (!this.#editsPending || !target || target.docId !== this.#docCounter) return Promise.resolve(false);
    this.#editsPending = false;
    const body = this.#editsBody();
    // Stamped now, with the body: a write that waits for pictures must not outrank a later hiding flush's.
    const stamp = at ?? editsStamp();
    this.#storeReturnedImages(body.objects);
    // Edits name pictures by hash: they land only once the pictures they name are stored (or failed),
    // so a reload right after can't find edits whose pictures are still being written.
    const result =
      this.#imageWrites.size > 0
        ? Promise.allSettled([...this.#imageWrites]).then(() => putEdits(target.id, body, stamp))
        : putEdits(target.id, body, stamp);
    const write = result.then((ok) => {
      if (this.#editsTarget === target) this.#editsFailed = !ok;
    });
    this.#editWrites.add(write);
    void write.then(() => this.#editWrites.delete(write));
    return result;
  }

  /** Opens `bytes` (transferred) in the engine. Null when the open failed or became stale. */
  async #openInEngine(bytes: Uint8Array, docId: number): Promise<Exclude<OpenOutcome, { status: 'unsupported' }> | null> {
    // A crashed worker rejects everything forever, so start a fresh one.
    if (!this.#engine?.alive) this.#engine = this.#startEngine();
    let outcome: OpenOutcome;
    try {
      outcome = await this.#engine.open(bytes);
    } catch {
      if (docId === this.#docCounter) this.#engineFailed();
      return null;
    }
    if (docId !== this.#docCounter) return null;
    if (outcome.status === 'unsupported') {
      this.#state = { kind: 'error', message: outcome.reason === 'xfa' ? copy.errorXfa : copy.errorNotPdf };
      return null;
    }
    return outcome;
  }

  /** Asks for the password, or unlocks silently with one this tab already used for the document. */
  async #askPassword(pending: Pending): Promise<void> {
    const known = pending.recentId ? this.#passwords.get(pending.recentId) : undefined;
    const engine = this.#engine;
    if (known !== undefined && engine) {
      let info: DocInfo | null;
      try {
        info = await engine.unlock(known);
      } catch {
        if (pending.docId === this.#docCounter) this.#engineFailed();
        return;
      }
      if (pending.docId !== this.#docCounter) return;
      if (info) {
        await this.#unlocked(pending, info, () => pending.docId === this.#docCounter);
        return;
      }
    }
    this.#pending = pending;
    this.#state = { kind: 'password', name: pending.name, wrong: false, recentId: pending.recentId };
  }

  /**
   * Shows an unlocked document. `isCurrent` says whether this open is still the one wanted, checked
   * again after every wait: the password dialog's Cancel can land while the engine is restoring.
   */
  async #unlocked(pending: Pending, info: DocInfo, isCurrent: () => boolean): Promise<void> {
    if (info.xfa === 'dynamic') {
      // Only visible once decrypted: the same Adobe-only format openFile turns away.
      this.#pending = null;
      this.#state = { kind: 'error', message: copy.errorXfa };
      this.#engine?.close().catch(() => {});
    } else {
      if (!(await this.#restore(pending, info, isCurrent))) return;
      this.#ready(pending, info);
    }
  }

  /**
   * Chooses the pages to bring their saved boxes back on (see choosePages) and has the engine take
   * them out of the page content, so the boxes show once. False when the engine failed or the open
   * became stale (`isCurrent` false, by default when another document opened): then nothing is shown
   * and no error either.
   */
  async #restore(pending: Pending, info: DocInfo, isCurrent: () => boolean = () => pending.docId === this.#docCounter): Promise<boolean> {
    const engine = this.#engine;
    if (!engine) return false;
    let chosen = choosePages(info.restorable, pending.edits);
    let pictures: RestoredImage[] = [];
    if (chosen.pages.length > 0) {
      let result;
      try {
        result = await engine.restore(chosen.pages);
      } catch {
        if (isCurrent()) this.#engineFailed();
        return false;
      }
      pictures = result.pictures;
      // A page whose picture couldn't be read stays ordinary content: it is no longer restorable, for
      // this open and for every later choice (claims and takeovers choose again from `info`), so the
      // boxes shown are those of the pages actually restored (stored edits still show what they hold).
      const done = new Set(result.pages);
      if (chosen.pages.some((page) => !done.has(page))) {
        info.restorable = info.restorable.filter((r) => done.has(r.page) || !chosen.pages.includes(r.page));
        chosen = choosePages(info.restorable, pending.edits);
        chosen = { pages: chosen.pages.filter((page) => done.has(page)), objects: chosen.objects && chosen.objects.filter((o) => done.has(o.page)) };
      }
    }
    if (!isCurrent()) return false;
    pending.restore = chosen;
    pending.pictures = pictures;
    return true;
  }

  #ready(pending: Pending, info: DocInfo): void {
    const { docId, name, handle, recentId, initialZoom } = pending;
    const initialPage = Math.max(0, Math.min(pending.initialPage, info.pages.length - 1));
    this.#pending = null;
    this.#opened = null;
    this.#fileHandle = handle;
    this.#restored = pending.restore.pages;
    // The boxes the pages held (restored, none stored for them), else the stored edits.
    const shown = pending.restore.objects ?? pending.edits?.objects;
    // Values come only with stored edits: a record holds none.
    if (shown) this.#edits.load(shown, pending.restore.objects ? [] : (pending.edits?.fields ?? []));
    this.#namedImages = new Set(imagesFor([...this.#edits.objects]));
    // Edits stored before a reload were unsaved if they were then; boxes brought back from the file are saved.
    if (pending.restore.objects === null && pending.edits?.dirty) {
      this.#markClean(UNSAVED, pending.edits.saved ?? this.#fallbackTarget(info, pending.keepsSaved === true));
    } else {
      this.#markCurrentClean();
    }
    // Never for a document that needed a password: its edits are its content.
    const storable = recentId !== null && pending.storeEdits && !info.wasEncrypted && this.#notRemembered !== docId;
    // A read-only tab stores nothing: the tab editing the document does.
    this.#newer = pending.newer === true;
    this.#unreadable = pending.unreadable === true;
    this.#readOnly = pending.readOnly === true;
    if (this.#readOnly) {
      this.#handedOver.add(docId);
      // The editing tab owns the edits and whether they are saved: a read-only tab is never dirty.
      this.#markCurrentClean();
    }
    this.#editsTarget = storable && !this.#readOnly ? { id: recentId, docId } : null;
    this.#position = recentId ? { id: recentId, page: initialPage + 1, zoom: initialZoom, dirty: false } : null;
    this.#restoreImages(pending);
    const carried = this.#applyCarried(recentId, info, pending.keepsSaved === true);
    this.#state = { kind: 'ready', name, info, docId, recentId, initialPage, initialZoom };
    carried?.();
    // Not for a document that needed a password: its first page is content of a protected file.
    if (recentId && pending.needsThumbnail && !info.wasEncrypted) this.#storeThumbnail(recentId, docId, info, pending.thumbnail);
  }

  /**
   * Try again after the stored edits couldn't be read: opens the document again from storage (the
   * address already names it), so a failure that has passed shows the edits, editable.
   */
  retryEdits(): Promise<void> {
    const state = this.#state;
    if (state.kind !== 'ready' || !this.#unreadable || !state.recentId) return Promise.resolve();
    const position = this.#position;
    const page = position && position.id === state.recentId ? position.page - 1 : state.initialPage;
    this.flush();
    return this.openRecent(state.recentId, page);
  }

  /**
   * Restarts the engine after it stopped answering (`engineStalled`): the old worker is stopped and the
   * document is opened again from where it came from, so nothing is lost that could be kept. Edits stored
   * with the entry come back through storage as on any reopen; edits the session couldn't store (a password
   * document's, or after a failed write) are carried over in memory with their pictures and shown again,
   * still unsaved if they were. A file chosen this session whose open was in progress is opened again from
   * the `File`; a remembered document is reopened at the page it was on. A document that isn't remembered
   * has its bytes only in the stuck worker: after a confirmation when it has unsaved changes, it becomes the
   * engine error. A save in flight is lost (the worker is gone) and shows the failed save notice.
   */
  async restartEngine(): Promise<void> {
    const state = this.#state;
    const old = this.#engine;
    if (!old || !this.engineStalled) return;
    if (state.kind !== 'loading' && state.kind !== 'password' && state.kind !== 'ready') return;
    const { name, recentId } = state;
    const ready = state.kind === 'ready' ? state : null;
    const opened = this.#opened;
    // Not stored (too large, storage off: the address was dropped) or storage unusable: there is no entry to reopen.
    const remembered =
      recentId !== null && !this.#stale && (ready === null || (this.#notRemembered !== ready.docId && parseAddress(location.hash)?.id === recentId));
    let page: number | undefined;
    if (ready) {
      const position = this.#position;
      page = position && position.id === recentId ? position.page - 1 : ready.initialPage;
    }
    let reopen: (() => Promise<void>) | null = null;
    if (state.kind === 'loading' && opened) reopen = () => this.openFile(opened.file, opened.handle ?? undefined);
    else if (remembered) reopen = () => this.openRecent(recentId, page);
    else if (opened) reopen = () => this.openFile(opened.file, opened.handle ?? undefined);

    if (!reopen) {
      if (ready && this.dirty && !window.confirm(copy.confirmRestartUnsaved)) return;
      this.#carried = null;
      this.flush();
      this.#engine = null;
      this.#stalled = false;
      old.stop(STOPPED);
      this.#reset();
      this.#crashed();
      return;
    }

    // Kept as it is while an earlier restart's snapshot is still waiting (a second restart during the reopen).
    const carry = ready && recentId !== null ? this.#carryOver(recentId) : null;
    if (carry && !this.#carried) this.#carried = carry;
    const savedInFlight = ready !== null && this.saving;
    // Forgets the document first (this also writes the edits, and drops what requests still in flight
    // answer), then stops the engine: the old engine's own failures are then nobody's business.
    const docId = this.#begin(name, ready || state.kind === 'password' ? recentId : null);
    this.#engine = null;
    this.#stalled = false;
    old.stop(STOPPED);
    // Stopping also lets queued writes that waited on the engine (a thumbnail's render) finish.
    await this.settled();
    if (docId !== this.#docCounter) return;
    // openFile and openRecent clear what a restart carried unless they know it is the restart opening: read synchronously.
    this.#restarting = true;
    const reopening = reopen();
    this.#restarting = false;
    const reopenedDoc = this.#docCounter;
    await reopening;
    // Still the open this restart started, and showing the document.
    const after = this.#state;
    if (savedInFlight && this.#docCounter === reopenedDoc && after.kind === 'ready' && after.recentId === recentId) this.#saveError = copy.saveFailed;
  }

  /**
   * Puts what a restart carried back into the document being shown, when it is that document (`recentId`) and
   * this tab edits it: the pictures into the cache, the objects and values into the model, unsaved if they were.
   * Returns what to do once the state is ready (store the pictures and the edits where the document stores them).
   * Otherwise the snapshot stays, for a later open of the same document in this tab.
   */
  #applyCarried(recentId: string | null, info: DocInfo, keepsSaved: boolean): (() => void) | null {
    const carried = this.#carried;
    if (!carried || carried.recentId !== recentId || this.#readOnly) return null;
    this.#carried = null;
    for (const [hash, blob] of carried.pictures) images.addBlob(hash, blob);
    this.#edits.load([...carried.objects], [...carried.fields]);
    this.#namedImages = new Set(imagesFor([...this.#edits.objects]));
    // The restore read the stored objects' pictures; the carried ones may name others.
    this.#loadImages();
    if (carried.dirty) this.#markClean(UNSAVED, carried.saved ?? this.#fallbackTarget(info, keepsSaved));
    else this.#markCurrentClean();
    return () => {
      if (this.#editsTarget === null) return;
      // The document stores its edits: the carried pictures first, then the edits that name them.
      for (const [hash, blob] of carried.pictures) this.#storeBlob(hash, blob);
      void this.#writeEditsNow();
    };
  }

  /**
   * What a restart has to keep in memory: the open document's objects, values and unsaved flag, with the
   * bytes of the pictures they name, when storage doesn't hold them (not stored at all, a failed write,
   * stale storage) and this tab is the one editing. Null when storage has it all (it comes back with the
   * reopen) or there is nothing.
   */
  #carryOver(recentId: string): Carried | null {
    if (this.#readOnly) return null;
    const model = this.#edits;
    // Edits still waiting for the throttle aren't in storage yet either: their write could still fail.
    const stored = this.#editsTarget !== null && !this.#editsFailed && !this.#editsPending && !this.#stale && this.#failedImages.size === 0;
    if (stored || !(this.dirty || model.objects.length > 0 || model.fields.length > 0)) return null;
    const pictures = new Map<string, Blob>();
    // The target's pictures too: a Reset after the restart shows them, and storage may not hold them either.
    for (const hash of imagesFor([...model.objects, ...(this.#savedTarget?.objects ?? [])])) {
      const blob = images.blob(hash);
      if (blob) pictures.set(hash, blob);
    }
    return { recentId, objects: model.objects, fields: model.fields, dirty: this.dirty, saved: this.#savedTarget, pictures };
  }

  /** Test hook: stops the current engine as if its worker had died (the real crash path: `onCrash`). */
  simulateEngineCrash(): void {
    this.#engine?.stop('The PDF engine stopped working');
  }

  /** Test hook: marks the current engine stalled, since a test can't hang a real worker. */
  simulateEngineStall(): void {
    this.#engine?.simulateStall();
  }

  /**
   * Takes the open document over from the tab editing it: asks that tab to store its edits and let
   * go, takes the edit lock (from a tab that doesn't answer within HANDOVER_TIMEOUT_MS too), then
   * shows the stored edits and edits from here.
   */
  async editHere(): Promise<void> {
    const state = this.#state;
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (state.kind !== 'ready' || !this.#readOnly || this.#newer || this.#unreadable || this.#takingOver || !state.recentId || !locks) return;
    const { docId, recentId: id } = state;
    const isCurrent = () => this.#isReady(docId);
    this.#takingOver = true;
    try {
      // Look before taking over: a tab running a newer Leaflet keeps editing its own edits.
      const peek = await getEdits(id);
      if (!isCurrent()) return;
      if (peek === 'unreadable') {
        // Taking over would store over edits this tab can't see: stay read-only until a read works.
        this.#unreadable = true;
        return;
      }
      if (peek && fromNewer(peek)) {
        this.#newer = true;
        return;
      }
      let held = false;
      try {
        held = (await locks.query()).held?.some((lock) => lock.name === lockName(id)) ?? false;
      } catch {
        held = true;
      }
      if (held) {
        const released = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, HANDOVER_TIMEOUT_MS);
          this.#releaseWaiters.set(id, () => {
            clearTimeout(timer);
            resolve();
          });
        });
        this.#post({ type: 'release', id });
        await released;
        this.#releaseWaiters.delete(id);
      }
      if (!isCurrent()) return;
      // Taken even from a tab that never answered; it becomes read-only once it runs again.
      if (!(await this.#claim(id, docId, 'steal'))) return;
      // What the other tab stored as it let go (it may have stashed them).
      const stored = await getEdits(id);
      if (!isCurrent()) return;
      if (stored === 'unreadable') {
        this.#releaseLock();
        this.#unreadable = true;
        return;
      }
      if (stored && fromNewer(stored)) {
        // The other tab runs a newer Leaflet: its edits stay as they are, shown read-only, and it can have the lock back.
        this.#releaseLock();
        this.#newer = true;
        return;
      }
      // Stored edits name the pages they were made on. If those aren't the pages this tab took the
      // boxes out of, the pages can't be put right in memory: reopen the address, which restores them.
      const chosen = choosePages(state.info.restorable, stored);
      if (!samePages(chosen.pages, this.#restored)) {
        location.reload();
        return;
      }
      // Whether the entry keeps the original plus a last save is read now (another tab may have saved since this
      // one opened); a read that fails counts as yes, so no target is guessed.
      let keepsSaved = false;
      if (stored?.dirty && !stored.saved) {
        const meta = await getRecentMeta(id);
        if (!isCurrent()) return;
        keepsSaved = meta === null || meta.savedSha256 !== null;
      }
      editor.reset();
      this.#edits.load(stored?.objects ?? chosen.objects ?? [], stored?.fields ?? []);
      this.#namedImages = new Set(imagesFor([...this.#edits.objects]));
      if (stored?.dirty) this.#markClean(UNSAVED, stored.saved ?? this.#fallbackTarget(state.info, keepsSaved));
      else this.#markCurrentClean();
      this.#editsFailed = false;
      this.#editsTouched = false;
      this.#editsPending = false;
      this.#editsTarget = { id, docId };
      this.#readOnly = false;
      this.#loadImages();
    } finally {
      if (isCurrent()) this.#takingOver = false;
    }
  }

  /**
   * Takes the edit lock for a document about to show, unless it has no edits to store (no recent
   * entry, or a password document). False when the open became stale meanwhile. When another tab
   * holds the lock past CLAIM_WAIT_MS, `pending` becomes read-only; when it lets go sooner, the
   * edits it stored are read again.
   */
  async #claimFor(pending: Pending, info: DocInfo): Promise<boolean> {
    const { recentId: id, docId } = pending;
    if (!id || !pending.storeEdits) return true;
    // Edits from a newer Leaflet take no lock: this tab shows them read-only, so the tab that wrote them can still edit.
    if (pending.readOnly) return true;
    if (await this.#claim(id, docId, 'now')) return docId === this.#docCounter;
    if (docId !== this.#docCounter) return false;
    if (await this.#claim(id, docId, 'wait')) {
      // Let go by a tab that just stored its edits (a reload, or another tab leaving the document).
      const read = await getEdits(id);
      if (docId !== this.#docCounter) return false;
      const unreadable = read === 'unreadable';
      const edits = unreadable ? null : read;
      // Stored for other pages than the ones taken out here: reopen, which restores the right ones.
      const chosen = choosePages(info.restorable, edits);
      if (!samePages(chosen.pages, pending.restore.pages)) {
        location.reload();
        return false;
      }
      pending.edits = edits;
      pending.restore = chosen;
      if (unreadable) {
        // Read-only with none loaded, and no lock: this tab must never store over what it couldn't read.
        this.#releaseLock();
        pending.unreadable = true;
        pending.readOnly = true;
      } else if (edits && fromNewer(edits)) {
        this.#releaseLock();
        this.#markNewer(pending);
      }
      return true;
    }
    if (docId !== this.#docCounter) return false;
    pending.readOnly = true;
    return true;
  }

  /**
   * Asks for document `id`'s edit lock: at once or not at all (`now`), waiting up to CLAIM_WAIT_MS
   * (`wait`), or taken from whichever tab holds it (`steal`). True when held, or when the browser
   * has no Web Locks (then every tab edits; the last write wins). It is held until #releaseLock.
   */
  #claim(id: string, docId: number, mode: 'now' | 'wait' | 'steal'): Promise<boolean> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks) return Promise.resolve(true);
    const options: LockOptions =
      mode === 'now'
        ? { ifAvailable: true }
        : mode === 'steal'
          ? { steal: true }
          : typeof AbortSignal.timeout === 'function'
            ? { signal: AbortSignal.timeout(CLAIM_WAIT_MS) }
            : { ifAvailable: true };
    return new Promise<boolean>((resolve) => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const lock = { id, docId, release };
      locks
        .request(lockName(id), options, (granted) => {
          // Not granted, or no longer wanted: let go at once.
          if (!granted || docId !== this.#docCounter) {
            resolve(false);
            return;
          }
          this.#releaseLock();
          this.#lock = lock;
          resolve(true);
          return held;
        })
        .then(
          () => {},
          () => {
            // Taken by another tab (it waited for this one long enough), or the wait timed out.
            if (this.#lock === lock) this.#lockLost();
            resolve(false);
          },
        );
    });
  }

  #releaseLock(): void {
    const lock = this.#lock;
    this.#lock = null;
    lock?.release();
  }

  #post(message: TabMessage): void {
    try {
      this.#channel?.postMessage(message);
    } catch {
      // A closed channel: the other tab takes the lock after its timeout.
    }
  }

  #tabMessage(message: TabMessage): void {
    if (message?.type === 'released') this.#releaseWaiters.get(message.id)?.();
    else if (message?.type === 'release') void this.#handOver(message.id);
  }

  /**
   * Another tab asked to edit the document this tab is editing: typing ends, the edits are stored
   * (and stashed, in case the write doesn't land), the lock goes, and this tab becomes read-only.
   */
  async #handOver(id: string): Promise<void> {
    let lock = this.#lock;
    if (!lock || lock.id !== id || lock.docId !== this.#docCounter) return;
    // A save waiting on its preview is called off, so it doesn't hold the handover up: nothing is written.
    if (this.#previewPending?.docId === lock.docId) this.cancelPreview();
    // A save in progress finishes first, with its entry write, so the edits handed over are stored
    // as saved and the entry records the saved file. The taker's timeout still bounds the wait.
    const run = this.#saveRun;
    if (run && run.docId === lock.docId) await run.done;
    await this.#writes.get(id);
    lock = this.#lock;
    if (!lock || lock.id !== id || lock.docId !== this.#docCounter) return;
    this.#stopTyping();
    this.flush({ hiding: true });
    this.#becomeReadOnly();
    await Promise.all(this.#editWrites);
    if (this.#lock === lock) this.#releaseLock();
    this.#post({ type: 'released', id });
  }

  /** The lock was taken while this tab didn't answer (frozen in the background): stop editing. */
  #lockLost(): void {
    this.#lock = null;
    // Anything typed since is not stored: the other tab owns the edits now.
    this.#editsTarget = null;
    this.#stopTyping();
    this.#becomeReadOnly();
  }

  /** Ends typing as Escape would (`removeOnLeave`: no empty box left behind, an emptied edited line kept, an unchanged one dropped). */
  #stopTyping(): void {
    editor.commit();
    const id = editor.editing;
    if (id !== null) {
      const obj = this.#edits.objects.find((o) => o.id === id);
      if (obj && (obj.type === 'text' || obj.type === 'comment')) {
        const origin = obj.type === 'text' && obj.source ? originFor(obj, editor.origins, this.peekRuns(obj.page)?.runs) : null;
        if (removeOnLeave(obj, origin)) this.#edits.remove(id, typingKey(id));
      }
    }
    this.#edits.seal();
    editor.reset();
  }

  /** From here on this tab only shows the document: nothing is stored, and leaving loses nothing. */
  #becomeReadOnly(): void {
    // Another tab owns the edits now: a file previewed from here would not be what they hold.
    this.cancelPreview();
    if (this.#editsTimer !== null) clearTimeout(this.#editsTimer);
    this.#editsTimer = null;
    this.#editsPending = false;
    this.#editsTarget = null;
    this.#markCurrentClean();
    this.#readOnly = true;
    this.#handedOver.add(this.#docCounter);
  }

  /** Stores `image` as the entry's thumbnail (the saved page 1 from a save), if the entry is still there. Best effort. */
  async #putPreview(id: string, image: Blob | null): Promise<void> {
    if (!image || !(await hasRecent(id))) return;
    if (await putThumbnail(id, image)) await updateRecent(id, { hasThumbnail: true });
  }

  /** Renders and stores the list's thumbnail for the document now open, and its page count. Best effort. */
  #storeThumbnail(id: string, docId: number, info: DocInfo, requested?: Promise<Blob>): void {
    const engine = this.#engine;
    if (!engine || docId !== this.#docCounter || info.pages.length === 0) return;
    // The render is requested now, while this document is the one open in the engine (or was, before the restore).
    const making = requested ?? makeThumbnail(engine, info.pages[0]);
    making.catch(() => {});
    void this.#queue(id, async () => {
      const image = await making;
      // Removed, or never stored: a thumbnail without its entry would only take up space.
      if (!(await hasRecent(id))) return;
      if (!(await putThumbnail(id, image))) return;
      await updateRecent(id, { hasThumbnail: true, pageCount: info.pages.length });
    });
  }

  /** Points the address at a document: a new history entry, unless the address already names it. */
  #showAddress(address: Address): void {
    const url = formatAddress(address);
    const current = parseAddress(location.hash);
    if (current?.id === address.id) history.replaceState(history.state, '', url);
    else history.pushState(current ? null : FROM_LANDING, '', url);
  }

  #currentPosition(): Position | null {
    const state = this.#state;
    const position = this.#position;
    return state.kind === 'ready' && position && position.id === state.recentId ? position : null;
  }

  /** Writes now if nothing was written in the last POSITION_THROTTLE_MS, otherwise when that ends. */
  #positionChanged(position: Position): void {
    position.dirty = true;
    if (this.#positionTimer !== null) return;
    this.#writePosition();
    this.#positionTimer = setTimeout(this.#positionTick, POSITION_THROTTLE_MS);
  }

  #positionTick = (): void => {
    this.#positionTimer = null;
    if (!this.#position?.dirty) return;
    this.#writePosition();
    this.#positionTimer = setTimeout(this.#positionTick, POSITION_THROTTLE_MS);
  };

  #writePosition(): void {
    const position = this.#position;
    if (!position?.dirty) return;
    position.dirty = false;
    const { id, page, zoom } = position;
    // Only while the address still names this document: after Back it names another entry.
    if (parseAddress(location.hash)?.id === id) {
      try {
        history.replaceState(history.state, '', formatAddress({ id, page }));
      } catch {
        // Safari limits how often the address can change; the next change catches up.
      }
    }
    void this.#queue(id, () => updateRecent(id, { page, zoom }));
  }

  /** Runs `write` after every earlier write for the same document. Never rejects. */
  #queue(id: string, write: () => Promise<unknown>): Promise<void> {
    const previous = this.#writes.get(id) ?? Promise.resolve();
    const next = previous.then(write).then(
      () => {},
      () => {},
    );
    this.#writes.set(id, next);
    void next.then(() => {
      if (this.#writes.get(id) === next) this.#writes.delete(id);
    });
    return next;
  }

  /** Queues a write that changes which bytes are stored, so openFile waits for it before matching. */
  #queueHashWrite(id: string, write: () => Promise<unknown>): void {
    const done = this.#queue(id, write);
    this.#hashWrites.add(done);
    void done.then(() => this.#hashWrites.delete(done));
  }

  /** A new engine that, if it dies while it is the current one, takes the open document with it. */
  #startEngine(): EngineClient {
    const engine = createEngine();
    this.#stalled = false;
    // An engine that was stopped or replaced (restartEngine) is no longer this.#engine: what it says is ignored.
    engine.onStall((stalled) => {
      if (this.#engine === engine) this.#stalled = stalled;
    });
    engine.onCrash(() => {
      if (this.#engine !== engine) return;
      this.#engine = null;
      this.#stalled = false;
      // Whatever it held (a document, or one waiting for a password or still opening) is gone.
      const kind = this.#state.kind;
      if (kind === 'loading' || kind === 'password' || kind === 'ready') this.#crashed();
    });
    return engine;
  }

  #crashed(): void {
    // The state leaves ready without a #reset: a Save preview waiting on the document goes with it, writing nothing.
    this.#closePreview(null);
    this.#pending = null;
    this.#fileHandle = null;
    this.#state = { kind: 'error', message: copy.errorEngine };
  }

  /** The engine rejected a request: the engine died, or (if it is still alive) the file is unusable. */
  #engineFailed(): void {
    if (this.#engine && !this.#engine.alive) this.#engine = null;
    if (this.#engine === null) {
      this.#crashed();
      return;
    }
    this.#closePreview(null);
    this.#pending = null;
    this.#state = { kind: 'error', message: copy.errorNotPdf };
  }
}

/**
 * Notices about the text boxes' and comments' characters: a box drawn in a fallback font names both fonts, and
 * characters no bundled font has get one notice for the whole document. An edited line of the page's own text drawn in
 * a bundled stand-in, though its original font is in the file, gets the substitute font notice (a font the file doesn't
 * have is drawn in a stand-in by every viewer, so that is no substitution), and one that has grown into other text
 * (`runsOf` gives the runs read for a page, if they have been) the overlap notice. Each message once.
 */
function textNotices(objects: readonly PageObject[], runsOf: (page: number) => PageRuns | null): string[] {
  const out = new Set<string>();
  let unsupported = false;
  let substitute = false;
  let overlap = false;
  // The sources of each page's edited lines: their original text is masked, so it is never what a line overlaps.
  const keys = new Map<number, Set<string>>();
  for (const obj of objects) {
    if (obj.type !== 'text' || !obj.source) continue;
    const set = keys.get(obj.page) ?? new Set<string>();
    set.add(obj.source.key);
    keys.set(obj.page, set);
  }
  for (const obj of objects) {
    if (obj.type !== 'text' && obj.type !== 'comment') continue;
    const layout = layoutFor(obj);
    if (layout.missing.length > 0) unsupported = true;
    if (layout.font !== obj.style.font) out.add(copy.noticeFallbackFont(fontInfo(obj.style.font).name, fontInfo(layout.font).name));
    if (obj.type === 'text' && obj.source) {
      if (!layout.embedded && !obj.source.standIn && obj.text.trim() !== '') substitute = true;
      const runs = runsOf(obj.page);
      if (!overlap && runs && overlapsOthers(obj, layout, runs.runs, keys.get(obj.page) ?? new Set())) overlap = true;
    }
  }
  if (substitute) out.add(copy.noticeSubstituteFont);
  if (overlap) out.add(copy.noticeEditOverlap);
  return unsupported ? [...out, copy.noticeUnsupportedScript] : [...out];
}

/** The notice for a failed save: a picture nowhere to be found is something to do, not a reason to try again. */
function saveErrorMessage(err: unknown): string {
  return err instanceof EngineError && err.code === 'missing-image' ? copy.errorImageMissing : copy.saveFailed;
}

/** What the file behind an entry's handle may hold: the stored original, or the last save written in place. */
function fingerprints(meta: RecentMetaV2): Fingerprint[] {
  const known: Fingerprint[] = [{ size: meta.size, sha256: meta.sha256 }];
  if (meta.savedSha256 && meta.savedSize !== null) known.push({ size: meta.savedSize, sha256: meta.savedSha256 });
  return known;
}

/** True when the file behind `handle` still holds what was stored. */
async function handleMatches(handle: FileSystemFileHandle, stored: Fingerprint[]): Promise<boolean> {
  try {
    return await matchesStored(await handle.getFile(), stored);
  } catch {
    return false;
  }
}

/** The Web Lock a tab holds while it edits document `id`. */
function lockName(id: string): string {
  return `leaflet-doc-${id}`;
}

/** History state for a document entry pushed from the landing page, so leaving can go Back to it. */
const FROM_LANDING = { leaflet: 'from-landing' } as const;

function isEntryFromLanding(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as { leaflet?: unknown }).leaflet === FROM_LANDING.leaflet;
}

/** The landing page's address: this page without a fragment. */
function landingUrl(): string {
  return location.pathname + location.search;
}

export const session = new Session();
