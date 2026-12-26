// SPDX-License-Identifier: AGPL-3.0-only
// The open document's lifecycle: empty, loading, asking for a password, ready, or failed.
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

export type SessionState =
  | { kind: 'empty' }
  | { kind: 'loading'; name: string }
  | { kind: 'password'; name: string; wrong: boolean }
  | { kind: 'ready'; name: string; info: DocInfo; docId: number }
  | { kind: 'error'; message: string };

/** The file waiting for its password. */
type Pending = { docId: number; name: string; handle: FileSystemFileHandle | null };

class Session {
  #state = $state<SessionState>({ kind: 'empty' });
  #fileHandle = $state.raw<FileSystemFileHandle | null>(null);
  #engine = $state.raw<EngineClient | null>(null);
  #dismissed = $state<string[]>([]);
  /** The document a save is in progress for, or null. */
  #savingDocId = $state<number | null>(null);
  #saveFailed = $state(false);
  /** Bumped by every openFile; results for an older value are dropped. */
  #docCounter = 0;
  #pending: Pending | null = null;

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

  async openFile(file: File, handle?: FileSystemFileHandle): Promise<void> {
    const docId = ++this.#docCounter;
    const name = file.name;
    this.#pending = null;
    // A cancelled or failed open must not leave the previous file's handle behind.
    this.#fileHandle = null;
    this.#dismissed = [];
    this.#saveFailed = false;
    this.#state = { kind: 'loading', name };

    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      if (docId === this.#docCounter) this.#state = { kind: 'error', message: copy.errorNotPdf };
      return;
    }
    if (docId !== this.#docCounter) return;

    // A crashed worker rejects everything forever, so start a fresh one.
    if (!this.#engine?.alive) this.#engine = this.#startEngine();
    const engine = this.#engine;
    let outcome: OpenOutcome;
    try {
      outcome = await engine.open(bytes);
    } catch {
      if (docId === this.#docCounter) this.#engineFailed();
      return;
    }
    if (docId !== this.#docCounter) return;

    if (outcome.status === 'ok') {
      this.#ready(name, outcome.info, docId, handle ?? null);
    } else if (outcome.status === 'needs-password') {
      this.#pending = { docId, name, handle: handle ?? null };
      this.#state = { kind: 'password', name, wrong: false };
    } else {
      this.#state = { kind: 'error', message: outcome.reason === 'xfa' ? copy.errorXfa : copy.errorNotPdf };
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
      this.#state = { kind: 'password', name: pending.name, wrong: true };
    } else if (info.xfa === 'dynamic') {
      // Only visible once decrypted: the same Adobe-only format openFile turns away.
      this.#pending = null;
      this.#state = { kind: 'error', message: copy.errorXfa };
      engine.close().catch(() => {});
    } else {
      this.#ready(pending.name, info, pending.docId, pending.handle);
    }
  }

  /**
   * Saves a full rewrite of the open document. Some originals are never overwritten and get a new
   * copy instead: one that had a password or restrictions (`report (unlocked).pdf`), and one that
   * was signed (the rewrite breaks the signature) or repaired (it may have lost content), named
   * `report (copy).pdf`.
   */
  async save(): Promise<void> {
    const state = this.#state;
    const engine = this.#engine;
    if (state.kind !== 'ready' || !engine || this.#savingDocId === state.docId) return;
    const { docId } = state;
    const isCurrent = () => this.#state.kind === 'ready' && this.#state.docId === docId;
    this.#savingDocId = docId;
    this.#saveFailed = false;
    try {
      const { info } = state;
      const unlocked = info.wasEncrypted || info.restricted;
      const keepOriginal = unlocked || info.signed || info.repaired;
      const name = unlocked ? unlockedName(state.name) : keepOriginal ? copyName(state.name) : state.name;
      const handle = keepOriginal ? null : this.#fileHandle;
      // Ask for write access first, while the click still counts as a user gesture.
      const writable = handle ? await canWriteHandle(handle) : false;
      const strategy = chooseSaveStrategy({
        hasFileHandle: handle !== null,
        canWriteHandle: writable,
        canShareFiles: canShareFiles(),
        isTouchApple: isTouchApple(),
      });
      const bytes = await engine.save();
      // Another file was opened meanwhile; these bytes may belong to either, so drop them.
      if (!isCurrent()) return;
      await saveFile(bytes, name, strategy, handle ?? undefined);
    } catch {
      if (isCurrent()) this.#saveFailed = true;
    } finally {
      if (this.#savingDocId === docId) this.#savingDocId = null;
    }
  }

  /** Gives up on the file waiting for a password. */
  cancelPassword(): void {
    if (this.#state.kind !== 'password') return;
    this.#pending = null;
    this.#state = { kind: 'empty' };
    this.#engine?.close().catch(() => {});
  }

  /**
   * Closes the open document (or the one waiting for a password) and returns to the landing page.
   * Results still in flight for it are dropped. Safe to call twice.
   */
  async close(): Promise<void> {
    const kind = this.#state.kind;
    if (kind !== 'ready' && kind !== 'password') return;
    ++this.#docCounter;
    this.#pending = null;
    this.#fileHandle = null;
    this.#dismissed = [];
    this.#saveFailed = false;
    this.#state = { kind: 'empty' };
    await this.#engine?.close().catch(() => {});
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

  #ready(name: string, info: DocInfo, docId: number, handle: FileSystemFileHandle | null): void {
    this.#pending = null;
    this.#fileHandle = handle;
    this.#state = { kind: 'ready', name, info, docId };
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

export const session = new Session();
