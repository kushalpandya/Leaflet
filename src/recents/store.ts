// SPDX-License-Identifier: AGPL-3.0-only
// Recent documents kept in this browser: the original bytes in the Origin Private File System, and
// the metadata, thumbnail and file handle in IndexedDB. Storage is best effort: nothing here throws.
// Reads resolve null or an empty list and writes resolve false when the browser refuses.
import type { FormValue, PageObject } from '../engine/types';
import { sha256 } from './hash';
import {
  fitsAfter,
  imagesInUse,
  imagesToSweep,
  oldEnoughToSweep,
  pickEvictions,
  signaturesToDrop,
  writeThenEvict,
  type RememberedSignature,
} from './policy';

export { sha256 };
export type { RememberedSignature };

/** One remembered document as version 1 stored it. `page` is the 1-based page last read. */
export type RecentMetaV1 = {
  v: 1;
  id: string;
  name: string;
  size: number;
  /** Hex SHA-256 of the stored bytes, or '' when the browser can't hash (an insecure context). */
  sha256: string;
  locked: boolean;
  pageCount: number | null;
  openedAt: number;
  page: number;
  zoom: number | null;
  hasThumbnail: boolean;
};

/**
 * Version 2: a document saved with edits keeps its original bytes (the edits are stored
 * beside it, see StoredEdits), and remembers the last saved file's hash and size, so opening either
 * file from disk finds the entry. Both null when the stored bytes are what was last saved.
 */
export type RecentMetaV2 = Omit<RecentMetaV1, 'v'> & {
  v: 2;
  savedSha256: string | null;
  savedSize: number | null;
};

/** Any stored version. Read through `toCurrent`; every function here returns the current version. */
export type RecentMeta = RecentMetaV1 | RecentMetaV2;

/** A listed document, with whether its stored edits are unsaved. */
export type RecentListing = RecentMetaV2 & { unsaved: boolean };

/**
 * A document's edits, kept in their own store (key: the document's id) so writing them is one put
 * that needs no read first. `dirty` is true when they differ from what was last saved. `at` orders
 * writes, so the newer of the stored copy and the stash (see stashEdits) wins.
 */
export type StoredEdits = {
  v: 2;
  objects: PageObject[];
  dirty: boolean;
  at: number;
  /** The pages whose saved boxes were brought back as boxes when these edits began. Absent: none. */
  restored?: number[];
  /** The values typed into the document's form fields. Absent: none (older versions never wrote it). */
  fields?: FormValue[];
  /**
   * The document as of its last save (what Reset to original goes back to), written only while `dirty` and when
   * known. Absent: the session works it out from the saved file (see "Edits" in AGENTS.md). A row carrying it also
   * carries `needs: 2` (or 3, see `needs`).
   */
  saved?: ResetTarget;
  /**
   * The lowest edits level (EDITS_LEVEL) that can edit these without losing anything. Absent: 1. Written as 3 when
   * an object (of `objects` or `saved`) is an edited line with a Type 3 candidate font, else as 2 exactly when `saved`
   * is; a newer version that stores something this version would drop on write does too.
   */
  needs?: number;
};

/** What Reset to original puts back: the objects and form values of a document as last saved. */
export type ResetTarget = { objects: readonly PageObject[]; fields: readonly FormValue[] };

/** The edits level this version reads and writes in full. */
export const EDITS_LEVEL = 3;
/** The `needs` of a row that carries `saved`: a version before it drops `saved` on write. */
const SAVED_LEVEL = 2;
/** The `needs` of a row holding an edited line with a Type 3 candidate font: an older version's `parseSource` drops such a line. */
const TYPE3_LEVEL = 3;
/** Every key of StoredEdits any version of this code has written, and `needs`. */
const EDITS_KEYS = new Set(['v', 'objects', 'dirty', 'at', 'restored', 'fields', 'needs', 'saved']);
/** Every object type this version reads and writes in full. */
const KNOWN_TYPES = new Set(['text', 'image', 'ink', 'shape', 'line', 'pen', 'markup', 'comment', 'redact']);

/**
 * True when `edits` were written by a newer Leaflet with something this version would drop on write: a
 * higher `needs`, a top-level key or an object type it doesn't know. Such edits are shown read-only and
 * never written over. A version that stores something an older one would change on write without being
 * caught by these checks (a new field on an existing type, or a changed meaning) writes `needs` and raises
 * EDITS_LEVEL. Never remove a check.
 */
export function fromNewer(edits: StoredEdits): boolean {
  if (typeof edits.needs === 'number' && edits.needs > EDITS_LEVEL) return true;
  if (edits.needs !== undefined && typeof edits.needs !== 'number') return true;
  if (Object.keys(edits).some((key) => !EDITS_KEYS.has(key))) return true;
  const unknown = (o: unknown) => typeof o !== 'object' || o === null || !KNOWN_TYPES.has((o as { type?: unknown }).type as string);
  // The target holds objects and values and nothing else: another key is something a newer version added.
  if (edits.saved && typeof edits.saved === 'object' && Object.keys(edits.saved).some((key) => key !== 'objects' && key !== 'fields')) return true;
  return edits.objects.some(unknown) || (Array.isArray(edits.saved?.objects) && edits.saved.objects.some(unknown));
}

/** What a write of edits carries, besides the write order stamp. */
export type EditsBody = { objects: PageObject[]; dirty: boolean; restored: number[]; fields: FormValue[]; saved?: ResetTarget };

/** True when `o` is an edited line one of whose candidate fonts is a Type 3 face (`kind: 'type3'`). */
function hasType3Source(o: unknown): boolean {
  const fonts = (o as { source?: { fonts?: unknown } } | null)?.source?.fonts;
  return Array.isArray(fonts) && fonts.some((f) => typeof f === 'object' && f !== null && (f as { kind?: unknown }).kind === 'type3');
}

/**
 * The `needs` a body must carry: `TYPE3_LEVEL` when an object of `objects` or of `saved.objects` is an edited
 * line with a Type 3 candidate font (an older version's `parseSource` rejects it and would drop the line),
 * else `SAVED_LEVEL` with `saved` (a version before it drops `saved` on write), else none. Worked out from
 * the body as written, so the stash's retry without `saved` still carries the Type 3 level of its objects.
 */
export function editsNeed(body: EditsBody): number | undefined {
  if (body.objects.some(hasType3Source) || (body.saved && body.saved.objects.some(hasType3Source))) return TYPE3_LEVEL;
  return body.saved ? SAVED_LEVEL : undefined;
}

/** A row for `body`, with its `needs` (see editsNeed). */
function rowOf(body: EditsBody, at: number): StoredEdits {
  const needs = editsNeed(body);
  return { v: 2, ...body, at, ...(needs === undefined ? {} : { needs }) };
}

/** An entry of any version as the current version. Only a version 1 row is upgraded (when it is next written); a newer one is left as it is. */
function toCurrent(meta: RecentMeta): RecentMetaV2 {
  if (meta.v !== 1) return meta as RecentMetaV2;
  return { ...meta, v: 2, savedSha256: null, savedSize: null };
}

/** What IndexedDB holds per document: the metadata plus the file handle, where the browser has one. */
type Row = RecentMeta & { handle: FileSystemFileHandle | null };
type CurrentRow = RecentMetaV2 & { handle: FileSystemFileHandle | null };
type Patch = Partial<Omit<RecentMetaV2, 'v' | 'id'>>;

const DB_NAME = 'leaflet';
const DB_VERSION = 3;
const RECENTS = 'recents';
const THUMBNAILS = 'thumbnails';
/** Edits per document (StoredEdits). New in version 2. */
const EDITS = 'edits';
/** Bytes for browsers whose Origin Private File System can't write (Safari before 26, some private modes). */
const FILES = 'files';
/** Pictures placed on pages, by the SHA-256 of their bytes (StoredImage). New in version 3. */
const IMAGES = 'images';
/** Remembered signatures, key `id` (RememberedSignature). New in version 3. Not tied to any document. */
const SIGNATURES = 'signatures';
const DIRECTORY = 'recents';

/** Ids whose bytes are being written before their row exists, so the orphan sweep leaves them alone. */
const writing = new Set<string>();

/** Whether a document could be remembered: stored, short of space, or storage failed (or is off). */
export type PutResult = 'stored' | 'full' | 'failed';

let opening: Promise<IDBDatabase> | null = null;
/**
 * The open connection, once there is one, so a transaction can start in the same task as the
 * caller: a write made while the tab is going away (pagehide) must not wait for a promise to settle.
 */
let connected: IDBDatabase | null = null;

/** How long to wait for another tab's turn with the recents before going ahead without it. */
const LOCK_TIMEOUT_MS = 3000;

/**
 * Runs `body` while no other tab of this origin is adding a document, sweeping or clearing, so one
 * tab's sweep never deletes another's bytes mid-write and two tabs adding at once still keep at
 * most MAX_RECENTS. A tab stalled holding the lock (frozen in the background) can't hold up opening:
 * after LOCK_TIMEOUT_MS this runs anyway. Without the Web Locks API it just runs.
 */
async function exclusive<T>(body: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks || typeof locks.request !== 'function') return body();
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(LOCK_TIMEOUT_MS) : undefined;
  let result!: T;
  let ran = false;
  try {
    await locks.request('leaflet-recents', signal ? { signal } : {}, async () => {
      ran = true;
      result = await body();
    });
  } catch (err) {
    // Only a lock that never came is run without it; a failing body is the caller's to handle.
    if (ran) throw err;
    return body();
  }
  return result;
}

/** Set once another tab upgraded the database past this version: this tab can't store anything now. */
let stale = false;
const staleListeners = new Set<() => void>();

/** True once a newer Leaflet in another tab upgraded storage, so this tab's changes can't be stored. */
export function storageStale(): boolean {
  return stale;
}

/** Calls `listener` when storage goes stale (see storageStale). Returns a function that stops listening. */
export function onStorageStale(listener: () => void): () => void {
  staleListeners.add(listener);
  return () => staleListeners.delete(listener);
}

function markStale(): void {
  if (stale) return;
  stale = true;
  for (const listener of staleListeners) listener();
}

/** How long an open may stay blocked (another tab, perhaps frozen, holding an older connection) before it fails. */
const BLOCKED_TIMEOUT_MS = 3000;

/**
 * Set while an open has been blocked longer than BLOCKED_TIMEOUT_MS. That open stays pending (a
 * second open would only queue behind it and never hear `blocked`), and every call fails at once
 * until it settles: a late success is adopted as the connection.
 */
let blocked = false;

/** True while another tab is holding up storage (see `blocked`). */
export function storageBusy(): boolean {
  return blocked;
}

function busyError(): DOMException {
  return new DOMException('Another tab is holding the database', 'TimeoutError');
}

/** Makes `db` the connection: reopened next time if another tab upgrades past it or it is lost. */
function adopt(db: IDBDatabase): void {
  // An upgrade past this version means this (older) tab can no longer open it at all.
  db.onversionchange = (event) => {
    db.close();
    opening = null;
    connected = null;
    if (event.newVersion !== null && event.newVersion > DB_VERSION) markStale();
  };
  db.onclose = () => {
    opening = null;
    connected = null;
  };
  connected = db;
}

function database(): Promise<IDBDatabase> {
  if (blocked) return Promise.reject(busyError());
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      let timer: ReturnType<typeof setTimeout> | undefined;
      // An upgrade waits until every other tab closes its connection. A frozen tab never does, so
      // after a while callers stop waiting (they store nothing) while this open stays pending.
      request.onblocked = () => {
        timer ??= setTimeout(() => {
          blocked = true;
          reject(busyError());
        }, BLOCKED_TIMEOUT_MS);
      };
      request.onupgradeneeded = (event) => {
        const db = request.result;
        // Only what each version added, so existing stores and rows are kept.
        if (event.oldVersion < 1) {
          db.createObjectStore(RECENTS, { keyPath: 'id' }).createIndex('sha256', 'sha256');
          db.createObjectStore(THUMBNAILS);
          db.createObjectStore(FILES);
        }
        if (event.oldVersion < 2) {
          // Rows are upgraded lazily (toCurrent); rows without a saved hash are simply not in the index.
          request.transaction!.objectStore(RECENTS).createIndex('savedSha256', 'savedSha256');
          db.createObjectStore(EDITS);
        }
        if (event.oldVersion < 3) {
          db.createObjectStore(IMAGES);
          db.createObjectStore(SIGNATURES, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        adopt(db);
        if (blocked) {
          // Unblocked after callers gave up: from now on they use this connection.
          blocked = false;
          opening = Promise.resolve(db);
        }
        resolve(db);
      };
      request.onerror = () => {
        clearTimeout(timer);
        blocked = false;
        // The database is at a newer version than this code knows: a newer Leaflet upgraded it.
        if (request.error?.name === 'VersionError') markStale();
        reject(request.error);
      };
    });
    const attempt = opening;
    attempt.catch(() => {
      if (opening === attempt) opening = null;
    });
  }
  return opening;
}

/** Runs `body` in one transaction and resolves with its last request's result once the transaction commits. */
async function transact<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = connected ?? (await database());
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let request: IDBRequest<T> | void;
    try {
      request = body(tx);
    } catch (err) {
      tx.abort();
      reject(err);
      return;
    }
    tx.oncomplete = () => resolve(request ? request.result : (undefined as T));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** The `at` time of a stored value, or null when it has none. */
const timeOf = (value: { at?: unknown } | undefined): number | null => (typeof value?.at === 'number' ? value.at : null);

/** Calls `visit` with every key and value of `store`, in one read transaction. */
function eachRow(store: string, visit: (key: IDBValidKey, value: unknown) => void): Promise<void> {
  return transact(store, 'readonly', (tx) => {
    const cursor = tx.objectStore(store).openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      visit(at.key, at.value);
      at.continue();
    };
  });
}

function withoutHandle(row: Row): RecentMetaV2 {
  const { handle: _, ...meta } = row;
  return toCurrent(meta);
}

async function allRows(): Promise<Row[]> {
  return transact<Row[]>(RECENTS, 'readonly', (tx) => tx.objectStore(RECENTS).getAll());
}

async function getRow(id: string): Promise<Row | undefined> {
  return transact<Row | undefined>(RECENTS, 'readonly', (tx) => tx.objectStore(RECENTS).get(id));
}

/** Writes a row; a handle the browser can't store is dropped rather than losing the row. */
async function putRow(row: CurrentRow): Promise<void> {
  try {
    await transact(RECENTS, 'readwrite', (tx) => void tx.objectStore(RECENTS).put(row));
  } catch (err) {
    if (row.handle === null) throw err;
    await transact(RECENTS, 'readwrite', (tx) => void tx.objectStore(RECENTS).put({ ...row, handle: null }));
  }
}

async function directory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIRECTORY, { create: true });
}

/** A copy of `data` in its own ArrayBuffer, which every browser's IndexedDB can store. */
async function toBuffer(data: Uint8Array | Blob): Promise<ArrayBuffer> {
  if (data instanceof Blob) return data.arrayBuffer();
  return data.slice().buffer as ArrayBuffer;
}

/**
 * Stores a document's bytes in the private file system, or in IndexedDB where that can't write.
 * Bytes stored earlier for the same id stay as they were unless the new ones are written: a write
 * that fails only discards its own temporary copy, and the old copy is removed only once the new one
 * is safely in IndexedDB.
 */
async function writeBytes(id: string, data: Uint8Array | Blob): Promise<void> {
  try {
    const file = await (await directory()).getFileHandle(id, { create: true });
    const writable = await file.createWritable();
    try {
      await writable.write(data as Uint8Array<ArrayBuffer> | Blob);
      await writable.close();
    } catch (err) {
      // The file keeps its old contents: the write went to a temporary copy, now discarded.
      await writable.abort().catch(() => {});
      throw err;
    }
    await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).delete(id)).catch(() => {});
    return;
  } catch {
    // Fall back to IndexedDB below.
  }
  // A Blob first: Safari keeps it on disk, without reading the file into memory here. Some
  // IndexedDB implementations (Playwright's WebKit) refuse Blobs, so then the bytes themselves.
  // Wrapped with the time written, so the orphan sweep can leave bytes another tab is still storing.
  const blob = data instanceof Blob ? data : new Blob([data as Uint8Array<ArrayBuffer>]);
  try {
    const stored: StoredBytes = { at: Date.now(), data: blob };
    await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).put(stored, id));
  } catch (err) {
    if (isQuotaError(err)) throw err;
    const stored: StoredBytes = { at: Date.now(), data: await toBuffer(data) };
    await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).put(stored, id));
  }
  // The new bytes are in IndexedDB; reading prefers the private file system, so its old copy goes.
  // If it won't go, undo the new copy instead, so reading never returns bytes the entry doesn't describe.
  try {
    await (await directory()).removeEntry(id);
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotFoundError') && (await hasFile(id))) {
      await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).delete(id)).catch(() => {});
      throw err;
    }
  }
}

/** Whether the private file system holds bytes for `id`. False when it can't be read at all. */
async function hasFile(id: string): Promise<boolean> {
  try {
    await (await directory()).getFileHandle(id);
    return true;
  } catch {
    return false;
  }
}

function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'QuotaExceededError';
}

/**
 * Bytes in the `files` store: `{ at, data }` with the time written. Version 1 stored the Blob or
 * ArrayBuffer bare, which reading still accepts (with no time, so the sweep treats it as old).
 */
type StoredBytes = { at: number; data: Blob | ArrayBuffer };
type AnyStoredBytes = StoredBytes | Blob | ArrayBuffer;

function unwrapBytes(stored: AnyStoredBytes): { at: number | null; data: Blob | ArrayBuffer } {
  if (stored instanceof Blob || stored instanceof ArrayBuffer) return { at: null, data: stored };
  return { at: timeOf(stored), data: stored.data };
}

async function readBytes(id: string): Promise<Uint8Array | null> {
  try {
    const file = await (await directory()).getFileHandle(id);
    return new Uint8Array(await (await file.getFile()).arrayBuffer());
  } catch {
    // Not in the private file system: perhaps stored in IndexedDB instead.
  }
  try {
    const stored = await transact<AnyStoredBytes | undefined>(FILES, 'readonly', (tx) => tx.objectStore(FILES).get(id));
    if (!stored) return null;
    const { data } = unwrapBytes(stored);
    return new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  } catch {
    return null;
  }
}

async function removeFile(id: string): Promise<void> {
  try {
    await (await directory()).removeEntry(id);
  } catch {
    // Already gone, or never written.
  }
}

/**
 * The newest `dirty` flag per document, from stored edits and stashes. When the stored edits can't be read
 * only the stashes are known: `strict` throws then instead (an eviction plan must not treat edits it
 * couldn't read as "none unsaved").
 */
async function unsavedFlags(strict = false): Promise<Map<string, boolean>> {
  const latest = new Map<string, { dirty: boolean; at: number }>();
  try {
    await eachRow(EDITS, (key, value) => {
      const edits = asEdits(value);
      if (edits) latest.set(String(key), { dirty: edits.dirty, at: edits.at });
    });
  } catch (err) {
    if (strict) throw err;
    // Only the stashes are known.
  }
  for (const id of stashedIds()) {
    const stash = readStash(id);
    if (stash && stash.at > (latest.get(id)?.at ?? -Infinity)) latest.set(id, stash);
  }
  return new Map([...latest].map(([id, { dirty }]) => [id, dirty]));
}

/** Every remembered document, most recently opened first. */
export async function listRecents(): Promise<RecentListing[]> {
  try {
    const rows = await allRows();
    const unsaved = await unsavedFlags();
    return rows
      .map((row) => ({ ...withoutHandle(row), unsaved: unsaved.get(row.id) ?? false }))
      .sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

/**
 * A remembered document with its bytes and edits (`'unreadable'` when its edits couldn't be read, see
 * `getEdits`). Null when it isn't stored (or storage fails); 'busy' when another tab is holding up
 * storage, so it may well be stored but can't be read now.
 */
export async function getRecent(
  id: string,
): Promise<{ meta: RecentMetaV2; bytes: Uint8Array; handle: FileSystemFileHandle | null; edits: StoredEdits | null | 'unreadable' } | null | 'busy'> {
  try {
    const row = await getRow(id);
    if (!row) return null;
    const bytes = await readBytes(id);
    if (!bytes) return null;
    return { meta: withoutHandle(row), bytes, handle: row.handle ?? null, edits: await getEdits(id) };
  } catch {
    return blocked ? 'busy' : null;
  }
}

/**
 * A document's edits, or null when it has none (the read worked and nothing is stored or stashed): the
 * stored copy, or the stash when that is newer (then it is stored now, and the stash goes once that
 * lands). `'unreadable'` when the read of IndexedDB failed (a transaction error, a closed or busy
 * database), whether or not a stash exists: a stash can be older than the row that couldn't be read, so
 * it is neither returned nor moved, and stays in localStorage. A caller must never store over it.
 */
export async function getEdits(id: string): Promise<StoredEdits | null | 'unreadable'> {
  let stored: StoredEdits | null = null;
  try {
    const row = await transact<StoredEdits | undefined>(EDITS, 'readonly', (tx) => tx.objectStore(EDITS).get(id));
    stored = asEdits(row);
  } catch {
    return 'unreadable';
  }
  const stash = readStash(id);
  // Later writes must order after anything already written (another tab's clock may run ahead).
  lastStamp = Math.max(lastStamp, stored?.at ?? 0, stash?.at ?? 0);
  if (stash && (!stored || stash.at > stored.at)) {
    // Moved into IndexedDB as it is (its `v`, `needs` and any key this version doesn't know are kept, so a
    // newer version's edits aren't cut down just by opening); the stash goes only once that has landed.
    void storeEdits(id, stash);
    return stash;
  }
  return stored;
}

/** A new write order stamp: the time, but always later than the last one. */
let lastStamp = 0;
export function editsStamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/**
 * Stores a document's edits unless the stored ones are newer (by `at`): read and write share one
 * transaction, so a late write from a frozen tab is dropped and counts as stored. Removes a stash at
 * least as old once it lands. False when the browser refused, and when the stored edits are from a newer
 * Leaflet (`fromNewer`): they are never written over.
 */
export async function putEdits(id: string, body: EditsBody, at = editsStamp()): Promise<boolean> {
  return storeEdits(id, rowOf(body, at));
}

/**
 * Writes a whole row of edits (the one `putEdits` builds, or a stash moved over as it is). A stored row
 * from a newer Leaflet is only replaced by another such row, so this version never cuts one down.
 */
async function storeEdits(id: string, row: StoredEdits): Promise<boolean> {
  let refused = false;
  try {
    await transact(EDITS, 'readwrite', (tx) => {
      const store = tx.objectStore(EDITS);
      const existing = store.get(id);
      existing.onsuccess = () => {
        const stored = asEdits(existing.result);
        if (stored && fromNewer(stored) && !fromNewer(row)) refused = true;
        else if (!(stored && stored.at > row.at)) store.put(row, id);
        tx.commit?.();
      };
    });
  } catch {
    return false;
  }
  if (refused) return false;
  const stash = readStash(id);
  if (stash && stash.at <= row.at) removeStash(id);
  return true;
}

/** Forgets a document's stored and stashed edits. */
export async function removeEdits(id: string): Promise<void> {
  removeStash(id);
  try {
    await transact(EDITS, 'readwrite', (tx) => void tx.objectStore(EDITS).delete(id));
  } catch {
    // Best effort.
  }
}

/** localStorage keys of stashed edits: this plus the document's id. */
const STASH_PREFIX = 'leaflet.edits.';

/**
 * Keeps a document's edits in localStorage, synchronously, for a tab that is going away: browsers
 * (Chromium, WebKit) drop IndexedDB writes started as a page unloads, but keep localStorage. Read
 * back by getEdits, which moves them into IndexedDB. Never for a document that needed a password.
 * The key and JSON format (StoredEdits) are a contract: newer versions must keep reading them, since
 * a tab reloading onto a newer Leaflet hands its edits over this way. True when stashed.
 */
export function stashEdits(id: string, body: EditsBody, at: number): boolean {
  try {
    try {
      localStorage.setItem(STASH_PREFIX + id, JSON.stringify(rowOf(body, at)));
      return true;
    } catch (error) {
      if (!body.saved) throw error;
    }
    // Full, perhaps because of `saved`: once more without it (the reset target is then worked out from the saved file).
    const { saved: _saved, ...rest } = body;
    localStorage.setItem(STASH_PREFIX + id, JSON.stringify(rowOf(rest, at)));
    return true;
  } catch {
    // Blocked or full: the IndexedDB write may still land.
    return false;
  }
}

function readStash(id: string): StoredEdits | null {
  try {
    const text = localStorage.getItem(STASH_PREFIX + id);
    const stash: unknown = text === null ? null : JSON.parse(text);
    return asEdits(stash);
  } catch {
    return null;
  }
}

function removeStash(id: string): void {
  try {
    localStorage.removeItem(STASH_PREFIX + id);
  } catch {
    // Blocked: nothing could be stashed either.
  }
}

/** Ids with stashed edits. */
function stashedIds(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(STASH_PREFIX))
      .map((key) => key.slice(STASH_PREFIX.length));
  } catch {
    return [];
  }
}

/**
 * The stored edits `value` holds, or null if it isn't one. A `restored` that isn't a list of page
 * numbers counts as absent, and so does a `fields` that isn't an array (its entries are checked when
 * the model loads them) and a `saved` that isn't an object with a list of objects (its `fields`, when
 * missing, read as none; its entries are checked when the model replaces them).
 */
export function asEdits(value: unknown): StoredEdits | null {
  if (typeof value !== 'object' || value === null) return null;
  let edits = value as StoredEdits;
  if (!Array.isArray(edits.objects) || typeof edits.at !== 'number') return null;
  const ok = Array.isArray(edits.restored) && edits.restored.every((p) => Number.isInteger(p) && p >= 0);
  if (edits.restored !== undefined && !ok) {
    const { restored: _, ...rest } = edits;
    edits = rest;
  }
  if (edits.fields !== undefined && !Array.isArray(edits.fields)) {
    const { fields: _, ...rest } = edits;
    edits = rest;
  }
  if (edits.saved !== undefined) {
    const saved = edits.saved as unknown;
    if (typeof saved !== 'object' || saved === null || !Array.isArray((saved as ResetTarget).objects)) {
      const { saved: _, ...rest } = edits;
      edits = rest;
    } else {
      const { objects, fields } = saved as { objects: PageObject[]; fields?: unknown };
      if (fields === undefined) edits = { ...edits, saved: { ...(saved as ResetTarget), fields: [] } };
      else if (!Array.isArray(fields)) {
        const { saved: _, ...rest } = edits;
        edits = rest;
      }
    }
  }
  return edits;
}

/** A remembered document's metadata alone (no bytes, no edits). Null when it isn't stored or storage fails. */
export async function getRecentMeta(id: string): Promise<RecentMetaV2 | null> {
  try {
    const row = await getRow(id);
    return row ? withoutHandle(row) : null;
  } catch {
    return null;
  }
}

/** Whether a document is remembered. False when storage fails too. */
export async function hasRecent(id: string): Promise<boolean> {
  try {
    return (await getRow(id)) !== undefined;
  } catch {
    return false;
  }
}

/**
 * The document whose stored bytes, or last saved file, have this hash. Compare its `sha256` to tell
 * which: a match on the saved file means the stored bytes are the original, without the edits drawn in.
 */
export async function findBySha(sha256: string): Promise<RecentMetaV2 | null> {
  if (!sha256) return null;
  try {
    for (const index of ['sha256', 'savedSha256']) {
      const row = await transact<Row | undefined>(RECENTS, 'readonly', (tx) => tx.objectStore(RECENTS).index(index).get(sha256));
      if (row) return withoutHandle(row);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Remembers a new document, then removes the oldest ones to stay within MAX_RECENTS and the
 * browser's space. 'full', removing nothing, when it can't fit even with all of them gone. If the
 * browser runs out of space while writing, the planned evictions happen first and the write is
 * tried once more; 'full' when that fails too. `bytes` may be the opened File itself, so it is
 * written without another copy in memory.
 */
export async function putRecent(
  meta: RecentMetaV2,
  bytes: Uint8Array | Blob,
  handle: FileSystemFileHandle | null,
): Promise<PutResult> {
  try {
    return await exclusive(() => putRecentNow(meta, bytes, handle));
  } catch {
    return 'failed';
  }
}

async function putRecentNow(
  meta: RecentMetaV2,
  bytes: Uint8Array | Blob,
  handle: FileSystemFileHandle | null,
): Promise<PutResult> {
  let evictions: string[];
  try {
    const unsaved = await unsavedFlags(true);
    // Documents with unsaved edits are never evicted (pickEvictions).
    const others = (await allRows())
      .filter((row) => row.id !== meta.id)
      .map((row) => ({ id: row.id, openedAt: row.openedAt, size: row.size, unsaved: unsaved.get(row.id) ?? false }));
    const estimate = await storageEstimate();
    evictions = pickEvictions(others, meta.size, estimate);
    if (!fitsAfter(others, evictions, meta.size, estimate)) return 'full';
  } catch {
    return 'failed';
  }
  // The usage estimate can lag, so a write may run out of space that the evictions would free.
  writing.add(meta.id);
  try {
    return await writeThenEvict(evictions, {
      write: async () => {
        await writeBytes(meta.id, bytes);
        await putRow({ ...meta, handle });
      },
      discard: () => removeRecent(meta.id),
      evict: removeRecent,
      isQuota: isQuotaError,
    });
  } finally {
    writing.delete(meta.id);
  }
}

/** Changes some of a document's metadata, and its file handle when `handle` is given. */
export async function updateRecent(id: string, patch: Patch, handle?: FileSystemFileHandle | null): Promise<void> {
  try {
    const row = await getRow(id);
    if (!row) return;
    const { handle: stored, ...meta } = row;
    await putRow({ ...toCurrent(meta), ...patch, handle: handle === undefined ? (stored ?? null) : handle });
  } catch {
    // Best effort.
  }
}

/**
 * Swaps the stored bytes for a document that was saved, so the entry matches what is on disk. Its
 * thumbnail goes too (the save may have changed page 1), so the next open makes a fresh one.
 * Resolves whether the new bytes were stored (false when the entry is gone or the write failed).
 */
export async function replaceBytes(
  id: string,
  bytes: Uint8Array,
  sha256: string,
  handle?: FileSystemFileHandle | null,
): Promise<boolean> {
  try {
    if (!(await getRow(id))) return false;
    await writeBytes(id, bytes);
  } catch {
    return false;
  }
  try {
    await updateRecent(
      id,
      { size: bytes.byteLength, sha256, savedSha256: null, savedSize: null, hasThumbnail: false },
      handle,
    );
    await transact(THUMBNAILS, 'readwrite', (tx) => void tx.objectStore(THUMBNAILS).delete(id));
  } catch {
    // Best effort.
  }
  return true;
}

/** Stored as raw bytes and a type, since some browsers' IndexedDB can't hold a Blob. */
type StoredThumbnail = { type: string; data: ArrayBuffer };

/** Stores a document's thumbnail. False when the browser refused. */
export async function putThumbnail(id: string, image: Blob): Promise<boolean> {
  try {
    const stored: StoredThumbnail = { type: image.type, data: await image.arrayBuffer() };
    await transact(THUMBNAILS, 'readwrite', (tx) => void tx.objectStore(THUMBNAILS).put(stored, id));
    return true;
  } catch {
    return false;
  }
}

export async function getThumbnail(id: string): Promise<Blob | null> {
  try {
    const stored = await transact<StoredThumbnail | undefined>(THUMBNAILS, 'readonly', (tx) =>
      tx.objectStore(THUMBNAILS).get(id),
    );
    return stored ? new Blob([stored.data], { type: stored.type }) : null;
  } catch {
    return null;
  }
}

/**
 * A picture placed on a page, in the `images` store under the hash of its encoded bytes. `data` is
 * the Blob itself first (Safari keeps it on disk); an ArrayBuffer where the browser refuses Blobs.
 * `at` is when it was last placed, so the sweep leaves any picture just placed, new or stored before.
 */
export type StoredImage = { type: 'image/jpeg' | 'image/png'; data: Blob | ArrayBuffer; at: number };

/**
 * Stores a picture under its hash. Content-addressed: a hash that is already stored keeps its bytes
 * and only has `at` refreshed to now (get and put in one transaction), so one picture placed many
 * times, or restored from a saved file under its recorded hash, is kept once, and the sweep's grace
 * period protects it from the moment it is placed again. True when it is stored; false when the
 * browser refused.
 */
export async function putImage(hash: string, type: StoredImage['type'], data: Blob): Promise<boolean> {
  try {
    try {
      await writeImage(hash, type, data);
    } catch (err) {
      if (isQuotaError(err)) throw err;
      // Playwright's WebKit refuses Blobs: the bytes themselves.
      await writeImage(hash, type, await data.arrayBuffer());
    }
    return true;
  } catch {
    return false;
  }
}

/** Refreshes the time of a stored picture, else stores `data`, in one transaction. */
async function writeImage(hash: string, type: StoredImage['type'], data: Blob | ArrayBuffer): Promise<void> {
  await transact(IMAGES, 'readwrite', (tx) => {
    const store = tx.objectStore(IMAGES);
    const existing = store.get(hash);
    existing.onsuccess = () => {
      const row = existing.result as StoredImage | undefined;
      const stored: StoredImage = row ? { ...row, at: Date.now() } : { type, data, at: Date.now() };
      store.put(stored, hash);
      tx.commit?.();
    };
  });
}

/** The stored picture with this hash, as a Blob of its type. Null when it isn't stored (or storage fails). */
export async function getImage(hash: string): Promise<Blob | null> {
  try {
    const stored = await transact<StoredImage | undefined>(IMAGES, 'readonly', (tx) => tx.objectStore(IMAGES).get(hash));
    if (!stored) return null;
    return new Blob([stored.data], { type: stored.type });
  } catch {
    return null;
  }
}

/** Remembered signatures, newest first. Empty when there are none (or storage fails). */
export async function listSignatures(): Promise<RememberedSignature[]> {
  try {
    const rows = await transact<RememberedSignature[]>(SIGNATURES, 'readonly', (tx) => tx.objectStore(SIGNATURES).getAll());
    return rows.sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/**
 * Remembers a signature (replacing one with the same id) with a fresh time, then forgets the oldest
 * beyond MAX_SIGNATURES, in one transaction. Signatures belong to no document: removing or clearing
 * recent documents leaves them. False when the browser refused.
 */
export async function rememberSignature(sig: RememberedSignature extends infer S ? (S extends unknown ? Omit<S, 'at'> : never) : never): Promise<boolean> {
  try {
    await transact(SIGNATURES, 'readwrite', (tx) => {
      const store = tx.objectStore(SIGNATURES);
      store.put({ ...sig, at: Date.now() } as RememberedSignature);
      const all = store.getAll();
      all.onsuccess = () => {
        for (const id of signaturesToDrop(all.result as RememberedSignature[])) store.delete(id);
        tx.commit?.();
      };
    });
    return true;
  } catch {
    return false;
  }
}

/** Forgets one remembered signature. Its picture goes with the next sweep, once nothing else uses it. */
export async function forgetSignature(id: string): Promise<void> {
  try {
    await transact(SIGNATURES, 'readwrite', (tx) => void tx.objectStore(SIGNATURES).delete(id));
  } catch {
    // Best effort.
  }
}

export async function removeRecent(id: string): Promise<void> {
  try {
    await transact([RECENTS, THUMBNAILS, FILES, EDITS], 'readwrite', (tx) => {
      tx.objectStore(RECENTS).delete(id);
      tx.objectStore(THUMBNAILS).delete(id);
      tx.objectStore(FILES).delete(id);
      tx.objectStore(EDITS).delete(id);
    });
  } catch {
    // Best effort.
  }
  removeStash(id);
  await removeFile(id);
}

/** Forgets every document. Under the lock, so it never runs in the middle of another tab adding one. */
export async function clearRecents(): Promise<void> {
  try {
    await exclusive(clearRecentsNow);
  } catch {
    // Best effort.
  }
}

async function clearRecentsNow(): Promise<void> {
  try {
    await transact([RECENTS, THUMBNAILS, FILES, EDITS], 'readwrite', (tx) => {
      tx.objectStore(RECENTS).clear();
      tx.objectStore(THUMBNAILS).clear();
      tx.objectStore(FILES).clear();
      tx.objectStore(EDITS).clear();
    });
  } catch {
    // Best effort.
  }
  for (const id of stashedIds()) removeStash(id);
  try {
    await (await navigator.storage.getDirectory()).removeEntry(DIRECTORY, { recursive: true });
  } catch {
    // Already gone, or never created.
  }
}

/**
 * Deletes stored bytes, thumbnails and edits that have no entry: left behind by a tab closed
 * mid-write, edits written just as their document was removed, or a browser that cleared IndexedDB
 * but not the private file system.
 */
export async function sweepOrphans(): Promise<void> {
  try {
    await exclusive(sweepOrphansNow);
  } catch {
    // Best effort.
  }
}

/**
 * When a sweep runs without the lock (it timed out waiting), another tab may be mid-write: its bytes
 * and edits are there but its row isn't yet. So bytes and edits written in the last SWEEP_GRACE_MS
 * are never swept; thumbnails are only written once their row exists.
 */
async function sweepOrphansNow(): Promise<void> {
  let known: Set<string>;
  try {
    known = new Set((await allRows()).map((row) => row.id));
  } catch {
    return;
  }
  const now = Date.now();
  const orphan = (id: string) => !known.has(id) && !writing.has(id);
  // A document stored while the sweep runs isn't in `known`: check again right before deleting,
  // checking `writing` last, after the await, so a write starting now is seen too.
  const stillOrphan = async (id: string) => !(await getRow(id)) && !writing.has(id);
  for (const id of stashedIds().filter(orphan)) {
    if (oldEnoughToSweep(readStash(id)?.at ?? null, now) && (await stillOrphan(id))) removeStash(id);
  }
  /** When each value of a store was written, or null when unknown. */
  const writtenAt: Record<string, (value: unknown) => number | null> = {
    [FILES]: (value) => unwrapBytes(value as AnyStoredBytes).at,
    [THUMBNAILS]: () => null,
    [EDITS]: (value) => asEdits(value)?.at ?? null,
  };
  for (const store of [FILES, THUMBNAILS, EDITS]) {
    try {
      const keys = await transact<IDBValidKey[]>(store, 'readonly', (tx) => tx.objectStore(store).getAllKeys());
      for (const id of keys.map(String).filter(orphan)) {
        const value = await transact<unknown>(store, 'readonly', (tx) => tx.objectStore(store).get(id));
        if (!oldEnoughToSweep(value === undefined ? null : writtenAt[store](value), now)) continue;
        if (await stillOrphan(id)) await transact(store, 'readwrite', (tx) => void tx.objectStore(store).delete(id));
      }
    } catch {
      // Best effort.
    }
  }
  await sweepImages(now);
  try {
    // Async iteration of directories is missing from TypeScript's DOM types.
    const dir = (await directory()) as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
    const names: string[] = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of names.filter(orphan)) {
      const modified = await dir
        .getFileHandle(name)
        .then((file) => file.getFile())
        .then((file) => file.lastModified)
        .catch(() => null);
      if (!oldEnoughToSweep(modified, now)) continue;
      if (await stillOrphan(name)) await removeFile(name);
    }
  } catch {
    // Best effort.
  }
}

/**
 * Hashes every stored edits row, stash and remembered signature refers to. Null when any edits are from a
 * newer Leaflet (`fromNewer`): what a type this version doesn't know refers to can't be told. Throws when
 * storage can't be read.
 */
async function imagesReferenced(): Promise<Set<string> | null> {
  const objects: PageObject[][] = [];
  let opaque = false;
  const take = (edits: StoredEdits | null) => {
    if (!edits) return;
    if (fromNewer(edits)) opaque = true;
    objects.push(edits.objects);
    // The pictures only the reset target names (placed, saved, then deleted) are still needed by Reset.
    if (edits.saved) objects.push([...edits.saved.objects]);
  };
  await eachRow(EDITS, (_key, value) => take(asEdits(value)));
  for (const id of stashedIds()) take(readStash(id));
  if (opaque) return null;
  const signatures = await transact<RememberedSignature[]>(SIGNATURES, 'readonly', (tx) => tx.objectStore(SIGNATURES).getAll());
  return imagesInUse(objects, signatures);
}

/**
 * Deletes stored pictures that no stored edits, stash or remembered signature refers to and that are
 * older than the grace period. The references are read again just before deleting (another tab may have
 * written edits). Does nothing when storage can't be read, or when any edits are from a newer Leaflet:
 * deleting a picture a document needs is the one mistake it must not make.
 */
async function sweepImages(now: number): Promise<void> {
  try {
    const rows: { hash: string; at: number | null }[] = [];
    await eachRow(IMAGES, (key, value) => rows.push({ hash: String(key), at: timeOf(value as StoredImage | undefined) }));
    const first = await imagesReferenced();
    if (!first) return;
    const candidates = imagesToSweep(rows, first, now);
    if (candidates.length === 0) return;
    const referenced = await imagesReferenced();
    if (!referenced) return;
    for (const hash of candidates.filter((hash) => !referenced.has(hash))) await deleteImageIfOld(hash);
  } catch {
    // Best effort.
  }
}

/**
 * Deletes the stored picture `hash` only if it is still old enough to sweep when the delete runs:
 * the row is read again in the same transaction, since another tab may have placed the picture
 * again (refreshing its `at`) after the sweep chose it.
 */
export async function deleteImageIfOld(hash: string): Promise<boolean> {
  try {
    let deleted = false;
    await transact(IMAGES, 'readwrite', (tx) => {
      const store = tx.objectStore(IMAGES);
      const get = store.get(hash);
      get.onsuccess = () => {
        const value = get.result as StoredImage | undefined;
        if (value === undefined || !oldEnoughToSweep(timeOf(value), Date.now())) return;
        deleted = true;
        store.delete(hash);
      };
    });
    return deleted;
  } catch {
    return false;
  }
}

async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return usage === undefined || quota === undefined ? null : { usage, quota };
  } catch {
    return null;
  }
}
