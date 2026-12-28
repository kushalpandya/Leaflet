// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A minimal IndexedDB: object stores of plain maps, requests and transactions that settle on a later
 * turn. `failing` names the stores whose every transaction aborts, as a closed or busy database does.
 */
export function fakeIndexedDB(data: Record<string, Map<unknown, unknown>>, failing: Set<string>, log: string[]) {
  const db = {
    onversionchange: null as unknown,
    onclose: null as unknown,
    transaction(stores: string | string[]) {
      const names = Array.isArray(stores) ? stores : [stores];
      const tx: Record<string, unknown> = { error: null, oncomplete: null, onerror: null, onabort: null };
      const doomed = names.some((name) => failing.has(name));
      const settle = (run: () => void) => {
        setTimeout(() => {
          if (doomed) {
            tx.error = new DOMException('The database is busy', 'UnknownError');
            (tx.onabort as (() => void) | null)?.();
            return;
          }
          run();
          (tx.oncomplete as (() => void) | null)?.();
        }, 0);
      };
      tx.objectStore = (name: string) => {
        const map = (data[name] ??= new Map());
        return {
          get(key: unknown) {
            const request: Record<string, unknown> = { result: undefined, onsuccess: null };
            settle(() => {
              request.result = map.get(key);
              (request.onsuccess as (() => void) | null)?.();
            });
            return request;
          },
          getAll() {
            const request: Record<string, unknown> = { result: undefined, onsuccess: null };
            settle(() => {
              request.result = [...map.values()];
              (request.onsuccess as (() => void) | null)?.();
            });
            return request;
          },
          openCursor() {
            const request: Record<string, unknown> = { result: null, onsuccess: null };
            const entries = [...map];
            let at = 0;
            const next = (): void => {
              request.result = at < entries.length ? { key: entries[at][0], value: entries[at][1], continue: () => (at++, next()) } : null;
              (request.onsuccess as (() => void) | null)?.();
            };
            settle(next);
            return request;
          },
          put(value: unknown, key?: unknown) {
            log.push(`put ${name}`);
            map.set(key ?? (value as { id: string }).id, value);
            return {};
          },
          delete(key: unknown) {
            log.push(`delete ${name}`);
            map.delete(key);
            return {};
          },
        };
      };
      return tx;
    },
  };
  return {
    open() {
      const request: Record<string, unknown> = { result: db, error: null, onsuccess: null };
      setTimeout(() => (request.onsuccess as () => void)(), 0);
      return request;
    },
  };
}
