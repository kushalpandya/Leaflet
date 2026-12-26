// SPDX-License-Identifier: AGPL-3.0-only
// Recent documents kept in this browser: the original bytes in the Origin Private File System, and
// the metadata, thumbnail and file handle in IndexedDB. Storage is best effort: nothing here throws.
// Reads resolve null or an empty list and writes resolve false when the browser refuses.
import { sha256 } from './hash';
import { fitsAfter, pickEvictions, writeThenEvict } from './policy';

export { sha256 };

/** One remembered document. `page` is the 1-based page last read, as in its address. */
export type RecentMeta = {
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

/** What IndexedDB holds per document: the metadata plus the file handle, where the browser has one. */
type Row = RecentMeta & { handle: FileSystemFileHandle | null };
type Patch = Partial<Omit<RecentMeta, 'v' | 'id'>>;

const DB_NAME = 'leaflet';
const DB_VERSION = 1;
const RECENTS = 'recents';
const THUMBNAILS = 'thumbnails';
/** Bytes for browsers whose Origin Private File System can't write (Safari before 26, some private modes). */
const FILES = 'files';
const DIRECTORY = 'recents';

/** Ids whose bytes are being written before their row exists, so the orphan sweep leaves them alone. */
const writing = new Set<string>();

/** Whether a document could be remembered: stored, short of space, or storage failed (or is off). */
export type PutResult = 'stored' | 'full' | 'failed';

let opening: Promise<IDBDatabase> | null = null;

/**
 * Runs `body` while no other tab of this origin is adding a document or sweeping, so one tab's
 * sweep never deletes another's bytes mid-write and two tabs adding at once still keep at most
 * MAX_RECENTS. Without the Web Locks API it just runs.
 */
async function exclusive<T>(body: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks || typeof locks.request !== 'function') return body();
  let result!: T;
  await locks.request('leaflet-recents', async () => {
    result = await body();
  });
  return result;
}

function database(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(RECENTS, { keyPath: 'id' }).createIndex('sha256', 'sha256');
        db.createObjectStore(THUMBNAILS);
        db.createObjectStore(FILES);
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another tab upgrading the schema, or the browser dropping the connection: reopen next time.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        db.onclose = () => (opening = null);
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    });
    opening.catch(() => (opening = null));
  }
  return opening;
}

/** Runs `body` in one transaction and resolves with its last request's result once the transaction commits. */
async function transact<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = await database();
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

function withoutHandle(row: Row): RecentMeta {
  const { handle: _, ...meta } = row;
  return meta;
}

async function allRows(): Promise<Row[]> {
  return transact<Row[]>(RECENTS, 'readonly', (tx) => tx.objectStore(RECENTS).getAll());
}

async function getRow(id: string): Promise<Row | undefined> {
  return transact<Row | undefined>(RECENTS, 'readonly', (tx) => tx.objectStore(RECENTS).get(id));
}

/** Writes a row; a handle the browser can't store is dropped rather than losing the row. */
async function putRow(row: Row): Promise<void> {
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
  const blob = data instanceof Blob ? data : new Blob([data as Uint8Array<ArrayBuffer>]);
  try {
    await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).put(blob, id));
  } catch (err) {
    if (isQuotaError(err)) throw err;
    const buffer = await toBuffer(data);
    await transact(FILES, 'readwrite', (tx) => void tx.objectStore(FILES).put(buffer, id));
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

async function readBytes(id: string): Promise<Uint8Array | null> {
  try {
    const file = await (await directory()).getFileHandle(id);
    return new Uint8Array(await (await file.getFile()).arrayBuffer());
  } catch {
    // Not in the private file system: perhaps stored in IndexedDB instead.
  }
  try {
    const stored = await transact<Blob | ArrayBuffer | undefined>(FILES, 'readonly', (tx) => tx.objectStore(FILES).get(id));
    if (stored instanceof Blob) return new Uint8Array(await stored.arrayBuffer());
    return stored ? new Uint8Array(stored) : null;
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

/** Every remembered document, most recently opened first. */
export async function listRecents(): Promise<RecentMeta[]> {
  try {
    return (await allRows()).map(withoutHandle).sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

export async function getRecent(
  id: string,
): Promise<{ meta: RecentMeta; bytes: Uint8Array; handle: FileSystemFileHandle | null } | null> {
  try {
    const row = await getRow(id);
    if (!row) return null;
    const bytes = await readBytes(id);
    if (!bytes) return null;
    return { meta: withoutHandle(row), bytes, handle: row.handle ?? null };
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

export async function findBySha(sha256: string): Promise<RecentMeta | null> {
  if (!sha256) return null;
  try {
    const row = await transact<Row | undefined>(RECENTS, 'readonly', (tx) =>
      tx.objectStore(RECENTS).index('sha256').get(sha256),
    );
    return row ? withoutHandle(row) : null;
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
  meta: RecentMeta,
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
  meta: RecentMeta,
  bytes: Uint8Array | Blob,
  handle: FileSystemFileHandle | null,
): Promise<PutResult> {
  let evictions: string[];
  try {
    const others = (await allRows()).filter((row) => row.id !== meta.id);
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
    await putRow({ ...row, ...patch, ...(handle === undefined ? {} : { handle }) });
  } catch {
    // Best effort.
  }
}

/** Swaps the stored bytes for a document that was saved, so the entry matches what is on disk. */
export async function replaceBytes(
  id: string,
  bytes: Uint8Array,
  sha256: string,
  handle?: FileSystemFileHandle | null,
): Promise<void> {
  try {
    if (!(await getRow(id))) return;
    await writeBytes(id, bytes);
    await updateRecent(id, { size: bytes.byteLength, sha256 }, handle);
  } catch {
    // Best effort.
  }
}

/** Stored as raw bytes and a type, since some browsers' IndexedDB can't hold a Blob. */
type StoredImage = { type: string; data: ArrayBuffer };

/** Stores a document's thumbnail. False when the browser refused. */
export async function putThumbnail(id: string, image: Blob): Promise<boolean> {
  try {
    const stored: StoredImage = { type: image.type, data: await image.arrayBuffer() };
    await transact(THUMBNAILS, 'readwrite', (tx) => void tx.objectStore(THUMBNAILS).put(stored, id));
    return true;
  } catch {
    return false;
  }
}

export async function getThumbnail(id: string): Promise<Blob | null> {
  try {
    const stored = await transact<StoredImage | undefined>(THUMBNAILS, 'readonly', (tx) =>
      tx.objectStore(THUMBNAILS).get(id),
    );
    return stored ? new Blob([stored.data], { type: stored.type }) : null;
  } catch {
    return null;
  }
}

export async function removeRecent(id: string): Promise<void> {
  try {
    await transact([RECENTS, THUMBNAILS, FILES], 'readwrite', (tx) => {
      tx.objectStore(RECENTS).delete(id);
      tx.objectStore(THUMBNAILS).delete(id);
      tx.objectStore(FILES).delete(id);
    });
  } catch {
    // Best effort.
  }
  await removeFile(id);
}

export async function clearRecents(): Promise<void> {
  try {
    await transact([RECENTS, THUMBNAILS, FILES], 'readwrite', (tx) => {
      tx.objectStore(RECENTS).clear();
      tx.objectStore(THUMBNAILS).clear();
      tx.objectStore(FILES).clear();
    });
  } catch {
    // Best effort.
  }
  try {
    await (await navigator.storage.getDirectory()).removeEntry(DIRECTORY, { recursive: true });
  } catch {
    // Already gone, or never created.
  }
}

/**
 * Deletes stored bytes and thumbnails that have no entry: left behind by a tab closed mid-write,
 * or by a browser that cleared IndexedDB but not the private file system.
 */
export async function sweepOrphans(): Promise<void> {
  try {
    await exclusive(sweepOrphansNow);
  } catch {
    // Best effort.
  }
}

async function sweepOrphansNow(): Promise<void> {
  let known: Set<string>;
  try {
    known = new Set((await allRows()).map((row) => row.id));
  } catch {
    return;
  }
  const orphan = (id: string) => !known.has(id) && !writing.has(id);
  // A document stored while the sweep runs isn't in `known`: check again right before deleting,
  // checking `writing` last, after the await, so a write starting now is seen too.
  const stillOrphan = async (id: string) => !(await getRow(id)) && !writing.has(id);
  for (const store of [FILES, THUMBNAILS]) {
    try {
      const keys = await transact<IDBValidKey[]>(store, 'readonly', (tx) => tx.objectStore(store).getAllKeys());
      for (const id of keys.map(String).filter(orphan)) {
        if (await stillOrphan(id)) await transact(store, 'readwrite', (tx) => void tx.objectStore(store).delete(id));
      }
    } catch {
      // Best effort.
    }
  }
  try {
    // Async iteration of directories is missing from TypeScript's DOM types.
    const dir = (await directory()) as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
    const names: string[] = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of names.filter(orphan)) {
      if (await stillOrphan(name)) await removeFile(name);
    }
  } catch {
    // Best effort.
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
