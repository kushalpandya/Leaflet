// SPDX-License-Identifier: AGPL-3.0-only
// The open document's lifecycle: empty, loading, asking for a password, ready, or failed. Every
// open document also has an address (`#doc=<id>&page=<n>`) and, where the browser allows, a
// stored copy, so reload and Back/Forward bring it back.
import copy from './copy';
import { createEngine, type EngineClient } from '../engine/client';
import type { DocInfo, OpenOutcome } from '../engine/types';
import {
  canShareFiles,
  canWriteHandle,
  chooseSaveStrategy,
  copyName,
  isTouchApple,
  saveFile,
  unlockedName,
} from '../files/save';
import { formatAddress, newDocId, parseAddress, type Address } from '../recents/address';
import { matchesStored, sha256 } from '../recents/hash';
import {
  clearRecents,
  findBySha,
  getRecent,
  hasRecent,
  putRecent,
  putThumbnail,
  removeRecent,
  replaceBytes,
  updateRecent,
  type RecentMeta,
} from '../recents/store';
import { makeThumbnail } from '../recents/thumbnail';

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
};

/** Where the reader is in a document; written to the address and the stored entry. */
type Position = { id: string; page: number; zoom: number | null; dirty: boolean };

/** Page and zoom are written to the address and storage at most this often. */
const POSITION_THROTTLE_MS = 500;

class Session {
  #state = $state<SessionState>({ kind: 'empty' });
  #fileHandle = $state.raw<FileSystemFileHandle | null>(null);
  #engine = $state.raw<EngineClient | null>(null);
  #dismissed = $state<string[]>([]);
  /** The document a save is in progress for, or null. */
  #savingDocId = $state<number | null>(null);
  #saveFailed = $state(false);
  /** The document that couldn't be stored for lack of space, or null. */
  #notRemembered = $state<number | null>(null);
  /** Bumped by every open; results for an older value are dropped. */
  #docCounter = 0;
  #pending: Pending | null = null;
  /**
   * What the open document's file held when it was stored, for a file handle restored from
   * storage: the file may have been changed by another app since, and then isn't overwritten.
   */
  #handleCheck: { size: number; sha256: string } | null = null;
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

  get state(): SessionState {
    return this.#state;
  }

  get fileHandle(): FileSystemFileHandle | null {
    return this.#fileHandle;
  }

  /** Always false in plan 1; later plans set it when the document is edited. */
  get dirty(): boolean {
    return false;
  }

  /**
   * True while a save of the open document is in progress; saving again is ignored until it
   * finishes. A save left running by a closed or replaced document doesn't count.
   */
  get saving(): boolean {
    const state = this.#state;
    return state.kind === 'ready' && state.docId === this.#savingDocId;
  }

  /** The engine holding the open document, for rendering. */
  get engine(): EngineClient | null {
    return this.#engine;
  }

  /**
   * Opens a file the user chose, gives it an address and remembers it. A file with the same bytes
   * as a remembered one reuses that entry, its address and its last page.
   */
  async openFile(file: File, handle?: FileSystemFileHandle): Promise<void> {
    const docId = this.#begin(file.name, null);
    const name = file.name;

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      if (docId === this.#docCounter) this.#state = { kind: 'error', message: copy.errorNotPdf };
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
    const existing = await findBySha(hash);
    if (docId !== this.#docCounter) return;

    const id = existing?.id ?? newDocId();
    const own = handle ?? null;
    const locked = outcome.status === 'needs-password';
    if (existing) {
      void this.#queue(id, () => updateRecent(id, { openedAt: Date.now(), name }, own));
    } else {
      const meta: RecentMeta = {
        v: 1,
        id,
        name,
        size: file.size,
        sha256: hash,
        locked,
        // A locked document's page count is content of a protected file, so it isn't stored.
        pageCount: outcome.status === 'ok' ? outcome.info.pages.length : null,
        openedAt: Date.now(),
        page: 1,
        zoom: null,
        hasThumbnail: false,
      };
      // The File itself, so the bytes are written from disk without another copy in memory.
      this.#queueHashWrite(id, async () => {
        const result = await putRecent(meta, file, own);
        if (result === 'stored') return;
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
    };
    if (outcome.status === 'ok') this.#ready(pending, outcome.info);
    else await this.#askPassword(pending);
  }

  /**
   * Opens a remembered document, at `page` (0-based) or where it was last read. The address must
   * already name it: this doesn't add a history entry.
   */
  async openRecent(id: string, page?: number): Promise<void> {
    const docId = this.#begin('', id);
    // A document still being stored (opened a moment ago) is read once it is written.
    await this.#writes.get(id);
    if (docId !== this.#docCounter) return;
    const recent = await getRecent(id);
    if (docId !== this.#docCounter) return;
    if (!recent) {
      this.#state = { kind: 'error', message: copy.errorNotOnDevice };
      return;
    }
    const { meta, bytes, handle } = recent;
    this.#state = { kind: 'loading', name: meta.name, recentId: id };
    this.#handleCheck = handle ? { size: meta.size, sha256: meta.sha256 } : null;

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
    };
    if (outcome.status === 'ok') this.#ready(pending, outcome.info);
    else await this.#askPassword(pending);
  }

  /**
   * Opens a remembered document from the landing page's list at its 1-based `page`, giving it a
   * history entry as opening a file does, so Back returns to the landing page.
   */
  openFromList(id: string, page: number): Promise<void> {
    this.#showAddress({ id, page });
    return this.openRecent(id, page - 1);
  }

  /** Forgets a remembered document and its stored bytes, after any write still queued for it. */
  removeRecent(id: string): Promise<void> {
    this.#passwords.delete(id);
    return this.#queue(id, () => removeRecent(id));
  }

  /** Forgets every remembered document, after every write still queued. */
  async clearRecents(): Promise<void> {
    this.#passwords.clear();
    await this.settled();
    await clearRecents();
  }

  /** Resolves once every queued storage write (documents, thumbnails, positions) has finished. */
  async settled(): Promise<void> {
    while (this.#writes.size > 0) await Promise.all(this.#writes.values());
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
      this.#unlocked(pending, info);
    }
  }

  /**
   * Saves a full rewrite of the open document. Some originals are never overwritten and get a new
   * copy instead: one that had a password or restrictions (`report (unlocked).pdf`), and one that
   * was signed (the rewrite breaks the signature) or repaired (it may have lost content), named
   * `report (copy).pdf`. The stored entry then holds what was saved.
   */
  async save(): Promise<void> {
    const state = this.#state;
    const engine = this.#engine;
    if (state.kind !== 'ready' || !engine || this.#savingDocId === state.docId) return;
    const { docId, recentId } = state;
    const isCurrent = () => this.#state.kind === 'ready' && this.#state.docId === docId;
    this.#savingDocId = docId;
    this.#saveFailed = false;
    try {
      const { info } = state;
      const unlocked = info.wasEncrypted || info.restricted;
      const keepOriginal = unlocked || info.signed || info.repaired;
      let name = unlocked ? unlockedName(state.name) : keepOriginal ? copyName(state.name) : state.name;
      let handle = keepOriginal ? null : this.#fileHandle;
      // Ask for write access first, while the click still counts as a user gesture.
      let writable = handle ? await canWriteHandle(handle) : false;
      let asCopy = keepOriginal;
      const check = this.#handleCheck;
      if (handle && writable && check && !(await handleMatches(handle, check))) {
        // Changed by another app since Leaflet stored it: never overwrite that, save a copy beside it.
        if (!isCurrent()) return;
        name = copyName(state.name);
        handle = null;
        writable = false;
        asCopy = true;
        this.#fileHandle = null;
        this.#handleCheck = null;
      }
      const strategy = chooseSaveStrategy({
        hasFileHandle: handle !== null,
        canWriteHandle: writable,
        canShareFiles: canShareFiles(),
        isTouchApple: isTouchApple(),
      });
      const bytes = await engine.save();
      // Another file was opened meanwhile; these bytes may belong to either, so drop them.
      if (!isCurrent()) return;
      const result = await saveFile(bytes, name, strategy, handle ?? undefined);
      if (result !== 'saved' || !isCurrent() || this.#state.kind !== 'ready') return;
      if (asCopy) this.#state = { ...this.#state, name };
      const hash = await sha256(bytes).catch(() => '');
      // Only a file written in place keeps its handle. A download or share (a copy, or write access
      // refused) leaves the file behind the handle as it was, so it no longer matches what is stored.
      const written = strategy === 'overwrite' ? handle : null;
      // The file on disk now holds exactly what was saved.
      if (written && this.#handleCheck) this.#handleCheck = { size: bytes.byteLength, sha256: hash };
      if (recentId) {
        this.#queueHashWrite(recentId, async () => {
          await replaceBytes(recentId, bytes, hash, written);
          if (!asCopy) return;
          // An unlocked copy has no password, so its page count is no longer a secret.
          await updateRecent(recentId, unlocked ? { name, locked: false, pageCount: info.pages.length } : { name });
        });
      }
    } catch {
      if (isCurrent()) this.#saveFailed = true;
    } finally {
      if (this.#savingDocId === docId) this.#savingDocId = null;
    }
  }

  /** Gives up on the file waiting for a password. A file just opened is forgotten again. */
  cancelPassword(): void {
    if (this.#state.kind !== 'password') return;
    const pending = this.#pending;
    this.#pending = null;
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
    this.flushPosition();
    this.#reset();
    this.#state = { kind: 'empty' };
    if (push) {
      // Like the browser's Back when the landing page is the entry before, so Forward returns here.
      if (isEntryFromLanding(history.state)) history.back();
      else if (location.hash) history.pushState(null, '', landingUrl());
    }
    if (kind !== 'error') this.#engine?.close().catch(() => {});
  }

  /**
   * Closes the open document (or the one waiting for a password) and returns to the landing page.
   * Results still in flight for it are dropped. Safe to call twice.
   */
  async close(): Promise<void> {
    const kind = this.#state.kind;
    if (kind !== 'ready' && kind !== 'password') return;
    this.flushPosition();
    this.#reset();
    this.#state = { kind: 'empty' };
    await this.#engine?.close().catch(() => {});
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

  /** Writes a page or zoom change still waiting for the throttle, for example as the tab goes away. */
  flushPosition(): void {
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
    if (this.#notRemembered === state.docId) all.push(copy.noticeNotRemembered);
    const shown = all.filter((n) => !this.#dismissed.includes(n));
    // A save error comes first: it is the newest and needs action.
    return this.#saveFailed ? [copy.saveFailed, ...shown] : shown;
  }

  /** Hides a notice until another document is opened. */
  dismissNotice(notice: string): void {
    if (notice === copy.saveFailed) {
      // Not remembered: a later failed save shows it again.
      this.#saveFailed = false;
      return;
    }
    if (!this.#dismissed.includes(notice)) this.#dismissed.push(notice);
  }

  /** Starts a new open: earlier results are dropped from here on. Returns its docId. */
  #begin(name: string, recentId: string | null): number {
    this.flushPosition();
    this.#reset();
    this.#state = { kind: 'loading', name, recentId };
    return this.#docCounter;
  }

  /** Forgets everything about the current document and makes results still in flight stale. */
  #reset(): void {
    ++this.#docCounter;
    this.#pending = null;
    // A cancelled or failed open must not leave the previous file's handle behind.
    this.#fileHandle = null;
    this.#dismissed = [];
    this.#saveFailed = false;
    this.#notRemembered = null;
    this.#position = null;
    this.#handleCheck = null;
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
        this.#unlocked(pending, info);
        return;
      }
    }
    this.#pending = pending;
    this.#state = { kind: 'password', name: pending.name, wrong: false, recentId: pending.recentId };
  }

  #unlocked(pending: Pending, info: DocInfo): void {
    if (info.xfa === 'dynamic') {
      // Only visible once decrypted: the same Adobe-only format openFile turns away.
      this.#pending = null;
      this.#state = { kind: 'error', message: copy.errorXfa };
      this.#engine?.close().catch(() => {});
    } else {
      this.#ready(pending, info);
    }
  }

  #ready(pending: Pending, info: DocInfo): void {
    const { docId, name, handle, recentId, initialZoom } = pending;
    const initialPage = Math.max(0, Math.min(pending.initialPage, info.pages.length - 1));
    this.#pending = null;
    this.#fileHandle = handle;
    this.#position = recentId ? { id: recentId, page: initialPage + 1, zoom: initialZoom, dirty: false } : null;
    this.#state = { kind: 'ready', name, info, docId, recentId, initialPage, initialZoom };
    // Not for a document that needed a password: its first page is content of a protected file.
    if (recentId && pending.needsThumbnail && !info.wasEncrypted) this.#storeThumbnail(recentId, docId, info);
  }

  /** Renders and stores the list's thumbnail for the document now open, and its page count. Best effort. */
  #storeThumbnail(id: string, docId: number, info: DocInfo): void {
    const engine = this.#engine;
    if (!engine || docId !== this.#docCounter || info.pages.length === 0) return;
    // The render is requested now, while this document is the one open in the engine.
    const making = makeThumbnail(engine, info.pages[0]);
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
    engine.onCrash(() => {
      if (this.#engine !== engine) return;
      this.#engine = null;
      // Whatever it held (a document, or one waiting for a password or still opening) is gone.
      const kind = this.#state.kind;
      if (kind === 'loading' || kind === 'password' || kind === 'ready') this.#crashed();
    });
    return engine;
  }

  #crashed(): void {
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
    this.#pending = null;
    this.#state = { kind: 'error', message: copy.errorNotPdf };
  }
}

/** True when the file behind `handle` still holds what was stored. */
async function handleMatches(handle: FileSystemFileHandle, stored: { size: number; sha256: string }): Promise<boolean> {
  try {
    return await matchesStored(await handle.getFile(), stored);
  } catch {
    return false;
  }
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
