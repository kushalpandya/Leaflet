// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import { currentAddress, openBytes, openFixture, scrollToPage, zoomBy, zoomButton, zoomPercent } from './helpers';
import { saveWithObjects } from '../../src/engine/document';
import type { ShapeObject } from '../../src/engine/types';

type Page = import('@playwright/test').Page;
type BrowserContext = import('@playwright/test').BrowserContext;

/**
 * Saves the open document and expects `text` to be on its pages exactly once: a box that is live
 * and also still drawn into the page content would extract twice.
 */
async function expectTextOnceInSave(page: Page, text: string): Promise<void> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save', exact: true }).click()]);
  const doc = new PDFDocument(new Uint8Array(readFileSync(await download.path())));
  let extracted = '';
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const loaded = doc.loadPage(i);
      const stext = loaded.toStructuredText('preserve-whitespace');
      try {
        stext.walk({ onChar: (c) => (extracted += c) });
      } finally {
        stext.destroy();
        loaded.destroy();
      }
    }
  } finally {
    doc.destroy();
  }
  expect(extracted.split(text).length - 1).toBe(1);
}

const landingHeading = (page: Page) => page.getByRole('heading', { level: 1 });
const toolbarName = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByText(name);

/**
 * The stored entries, read straight from IndexedDB. Only call once the app has opened the database:
 * opening it first from here would create it without its stores.
 */
async function storedRecents(
  page: Page,
): Promise<{ id: string; name: string; locked: boolean; pageCount: number | null; page: number; zoom: number | null; hasThumbnail: boolean }[]> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('leaflet');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const all = db.transaction('recents').objectStore('recents').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            resolve(
              all.result.map(({ id, name, locked, pageCount, page, zoom, hasThumbnail }) => ({
                id,
                name,
                locked,
                pageCount,
                page,
                zoom,
                hasThumbnail,
              })),
            );
          };
        };
      }),
  );
}

/**
 * Everything Leaflet keeps in this origin's storage, as text: every row of every IndexedDB store
 * (bytes and Blobs decoded as Latin-1, so any text inside them shows), with localStorage and
 * sessionStorage. For checking a secret is in none of it.
 */
async function rawStorage(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const text = (buffer: ArrayBuffer) => new TextDecoder('latin1').decode(buffer);
    const flatten = async (value: unknown): Promise<unknown> => {
      if (value instanceof ArrayBuffer) return text(value);
      if (ArrayBuffer.isView(value)) return text(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
      if (value instanceof Blob) return text(await value.arrayBuffer());
      if (typeof FileSystemHandle !== 'undefined' && value instanceof FileSystemHandle) return `handle:${value.name}`;
      if (Array.isArray(value)) return Promise.all(value.map(flatten));
      if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(value)) out[key] = await flatten(inner);
        return out;
      }
      return value;
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('leaflet');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const stores: Record<string, unknown> = {};
    for (const name of ['recents', 'thumbnails', 'files']) {
      const rows = await new Promise<{ keys: IDBValidKey[]; values: unknown[] }>((resolve, reject) => {
        const store = db.transaction(name).objectStore(name);
        const keys = store.getAllKeys();
        const values = store.getAll();
        values.onerror = () => reject(values.error);
        values.onsuccess = () => resolve({ keys: keys.result, values: values.result });
      });
      stores[name] = { keys: rows.keys, values: await flatten(rows.values) };
    }
    db.close();
    const dump = (storage: Storage) => Object.fromEntries(Object.keys(storage).map((key) => [key, storage.getItem(key)]));
    return JSON.stringify({ stores, localStorage: dump(localStorage), sessionStorage: dump(sessionStorage) });
  });
}

async function unlock(page: Page, password = 'open1'): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill(password);
  await dialog.getByRole('button', { name: 'Open' }).click();
}

test('reload brings back the open document at the same page', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await scrollToPage(page, 5);
  await expect(page).toHaveURL(/#doc=[a-km-np-z2-9]{10}&page=5$/);
  await page.reload();
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('large.pdf')).toBeVisible();
  await expect(page.locator('[data-page="4"][data-rendered="true"]')).toBeInViewport();
  await expect(page).toHaveURL(/&page=5$/);
});

test('back goes to the landing page and forward returns', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  await page.goBack();
  await expect(landingHeading(page)).toBeVisible();
  await page.goForward();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('plain.pdf')).toBeVisible();
});

test('Back to start keeps the document for Forward', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  const address = await currentAddress(page);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(landingHeading(page)).toBeVisible();
  expect(await currentAddress(page)).toBeNull();
  await page.goForward();
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('plain.pdf')).toBeVisible();
  expect((await currentAddress(page))?.id).toBe(address?.id);
});

test('opening the same file twice reuses its address', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  const first = await currentAddress(page);
  await page.goBack();
  await expect(landingHeading(page)).toBeVisible();
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  expect((await currentAddress(page))?.id).toBe(first?.id);
});

test('opening another file gives it its own address, and Back returns to the first', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  const first = await currentAddress(page);
  await openFixture(page, 'rotated.pdf');
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('rotated.pdf')).toBeVisible();
  const second = await currentAddress(page);
  expect(second?.id).not.toBe(first?.id);
  await page.goBack();
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('plain.pdf')).toBeVisible();
  expect((await currentAddress(page))?.id).toBe(first?.id);
});

test('an address that is not on this device shows the landing page with an error', async ({ page }) => {
  await page.goto('/#doc=abcdefghjk&page=3');
  await expect(page.getByText("That document isn't on this device anymore. Open it again.")).toBeVisible();
  await expect(landingHeading(page)).toBeVisible();
});

test('opening works when storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    if (typeof StorageManager !== 'undefined') {
      StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException('blocked', 'SecurityError'));
    }
  });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // Not being able to remember a document isn't the user's problem: no notice about size.
  await expect(page.getByText('This PDF is too large to remember after you close the tab.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();
  // Nothing was stored, so the address doesn't name it and reload shows the landing page, no error.
  await expect(page).not.toHaveURL(/#doc=/);
  // The entry still knows it came from the landing page, so Back to start goes Back to it instead of
  // leaving a second landing entry that Back would seem to do nothing on.
  expect(await page.evaluate(() => history.state)).toEqual({ leaflet: 'from-landing' });
  await page.reload();
  await expect(landingHeading(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText("That document isn't on this device anymore. Open it again.")).toHaveCount(0);
});

test('a PDF too large to remember opens with a notice', async ({ page }) => {
  await page.addInitScript(() => {
    // On the prototype: WebKit may recreate navigator.storage, dropping a property set on it.
    if (typeof StorageManager !== 'undefined') StorageManager.prototype.estimate = () => Promise.resolve({ usage: 0, quota: 1000 });
  });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(page.getByText('This PDF is too large to remember after you close the tab.')).toBeVisible();
  await expect(page).not.toHaveURL(/#doc=/);
  await page.reload();
  await expect(landingHeading(page)).toBeVisible();
  await expect(page.getByText("That document isn't on this device anymore. Open it again.")).toHaveCount(0);
});

test('opening a file right after Back to start keeps it open', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openFixture(page, 'rotated.pdf');
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('rotated.pdf')).toBeVisible();
  await expect(page).toHaveURL(/#doc=/);
  await page.waitForTimeout(300);
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' }).getByText('rotated.pdf')).toBeVisible();
});

test('a landing popstate while a chosen file loads keeps it opening', async ({ page }) => {
  await page.goto('/');
  const bytes = [...readFileSync(fileURLToPath(new URL('../fixtures/out/rotated.pdf', import.meta.url)))];
  // The late Back that Back to start started, arriving while the next file is already loading.
  await page.evaluate((bytes) => {
    const input = document.querySelector<HTMLInputElement>('input.file-input')!;
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'rotated.pdf', { type: 'application/pdf' }));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    dispatchEvent(new PopStateEvent('popstate'));
  }, bytes);
  await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
  await expect(page).toHaveURL(/#doc=/);
});

test('cancelling the password goes back to the landing address', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await expect(page).toHaveURL(/#doc=/);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(landingHeading(page)).toBeVisible();
  await expect(page).not.toHaveURL(/#doc=/);
  // Gone Back, like Back to start, so the document's entry is still Forward; cancelling forgot it.
  await page.goForward();
  await expect(page).toHaveURL(/#doc=/);
  await expect(page.getByText("That document isn't on this device anymore. Open it again.")).toBeVisible();
});

test('cancelling the password removes it from recents', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page).toHaveURL(/#doc=/);
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await storedRecents(page)).map((r) => r.name).sort()).toEqual(['plain.pdf', 'user-password.pdf']);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(async () => (await storedRecents(page)).map((r) => r.name)).toEqual(['plain.pdf']);
  await page.goto('/');
  await expect(landingHeading(page)).toBeVisible();
  expect((await storedRecents(page)).map((r) => r.name)).toEqual(['plain.pdf']);
});

test('cancelling the password for a document remembered earlier keeps it', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
  await page.reload();
  await page.getByRole('dialog', { name: 'This PDF is password protected' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(landingHeading(page)).toBeVisible();
  await page.waitForTimeout(200);
  expect((await storedRecents(page)).map((r) => r.name)).toEqual(['user-password.pdf']);
});

test('reload during the password prompt asks again', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page).toHaveURL(/#doc=/);
  // Stored before the reload, so the reload finds it.
  await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
  await page.reload();
  await expect(page.getByRole('dialog')).toBeVisible();
  await unlock(page);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The password itself is never stored, and the entry stays locked with no page count.
  const [entry] = await storedRecents(page);
  expect(entry).toMatchObject({ name: 'user-password.pdf', locked: true, pageCount: null });
  await page.waitForTimeout(300);
  const stored = await rawStorage(page);
  // The dump really holds the entry, so not finding the password in it means something.
  expect(stored).toContain('user-password.pdf');
  expect(stored).not.toContain('open1');
});

test('back and forward within a tab reopen a locked PDF without asking', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  await unlock(page);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.goBack();
  await expect(landingHeading(page)).toBeVisible();
  await page.goForward();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(toolbarName(page, 'user-password.pdf')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
  // Remembered in this tab's memory only.
  expect(await rawStorage(page)).not.toContain('open1');
  // A reload forgets the password.
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'This PDF is password protected' })).toBeVisible();
});

test('back and forward land on the named document', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await openFixture(page, 'rotated.pdf');
  await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
  const first = await page.evaluate(() => history.length);
  // No waiting between moves, so earlier opens are still in flight when later ones start.
  await page.evaluate(async () => {
    const moved = () => new Promise((resolve) => addEventListener('popstate', resolve, { once: true }));
    for (const step of [-1, 1, -1, 1, -1]) {
      const done = moved();
      history.go(step);
      await done;
    }
  });
  expect(await page.evaluate(() => history.length)).toBe(first);
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect(page.locator('[data-page]')).toHaveCount(2);
  await page.waitForTimeout(300);
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  // The same with the browser's own buttons.
  await page.goForward();
  await page.goBack();
  await page.goForward();
  await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
});

test('opening the same file again while it is still being stored keeps one entry', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', "Playwright's WebKit stores bytes in IndexedDB, not through a writable stream");
  // Writing the bytes takes a second, so the second open certainly starts before the first is stored.
  await page.addInitScript(() => {
    const close = FileSystemWritableFileStream.prototype.close;
    FileSystemWritableFileStream.prototype.close = async function (this: FileSystemWritableFileStream) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return close.call(this);
    };
  });
  await openFixture(page, 'large.pdf');
  // The address is set as soon as the store is queued, before it is written.
  await expect(page).toHaveURL(/#doc=/);
  const first = await currentAddress(page);
  expect(await storedRecents(page).catch(() => [])).toEqual([]);
  await openFixture(page, 'large.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  expect((await currentAddress(page))?.id).toBe(first?.id);
  await expect.poll(async () => (await storedRecents(page)).length).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect((await storedRecents(page)).map((r) => r.id)).toEqual([first?.id]);
});

test('a tab opening while another stores a document leaves it stored', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', "Playwright's WebKit stores bytes in IndexedDB, not through a writable stream");
  // Writing the bytes in this tab takes a while, so the other tab starts mid-write.
  await page.addInitScript(() => {
    const close = FileSystemWritableFileStream.prototype.close;
    FileSystemWritableFileStream.prototype.close = async function (this: FileSystemWritableFileStream) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return close.call(this);
    };
  });
  await openFixture(page, 'large.pdf');
  await expect(page).toHaveURL(/#doc=/);
  const other = await context.newPage();
  await other.goto('/');
  await expect(landingHeading(other)).toBeVisible();
  await expect.poll(async () => (await storedRecents(page)).length, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(300);
  await page.reload();
  await expect(toolbarName(page, 'large.pdf')).toBeVisible();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});

test('two tabs remembering documents at once keep at most five', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', "Playwright's WebKit stores bytes in IndexedDB, not through a writable stream");
  for (const name of ['plain.pdf', 'rotated.pdf', 'signed.pdf', 'revised.pdf']) {
    await openFixture(page, name);
    await expect(toolbarName(page, name)).toBeVisible();
    await page.waitForTimeout(20);
  }
  await expect.poll(async () => (await storedRecents(page)).length).toBe(4);
  // From here every write takes a while, so both tabs decide what to keep before either has written.
  await context.addInitScript(() => {
    const close = FileSystemWritableFileStream.prototype.close;
    FileSystemWritableFileStream.prototype.close = async function (this: FileSystemWritableFileStream) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      return close.call(this);
    };
  });
  await page.reload();
  await expect(toolbarName(page, 'revised.pdf')).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await expect(landingHeading(other)).toBeVisible();
  await Promise.all([openFixture(page, 'owner-restricted.pdf'), openFixture(other, 'large.pdf')]);
  await expect(toolbarName(page, 'owner-restricted.pdf')).toBeVisible();
  await expect(toolbarName(other, 'large.pdf')).toBeVisible();
  await expect
    .poll(async () => (await storedRecents(page)).map((r) => r.name), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(['owner-restricted.pdf', 'large.pdf']));
  await page.waitForTimeout(500);
  expect((await storedRecents(page)).length).toBe(5);
});

test('hiding the tab writes the latest page at once', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await scrollToPage(page, 3);
  await expect(page).toHaveURL(/&page=3$/);
  await page.locator('[data-page="4"]').waitFor({ state: 'attached' });
  // Two quick scrolls: page 4 is written at once (or waits out page 3's throttle window), and page 5
  // then waits for the window, so only hiding the tab can write it straight away.
  const { before, after } = await page.evaluate(async () => {
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const show = (n: number) => {
      const el = document.querySelector<HTMLElement>(`[data-page="${n - 1}"]`)!;
      el.closest<HTMLElement>('[role="region"]')!.scrollTop = el.offsetTop - 4;
    };
    show(4);
    await frames();
    show(5);
    await frames();
    const before = location.hash;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    return { before, after: location.hash };
  });
  // Not yet written before hiding, or the test would pass without the flush.
  expect(before).toMatch(/&page=[34]$/);
  expect(after).toMatch(/&page=5$/);
  await expect.poll(async () => (await storedRecents(page))[0]?.page).toBe(5);
});

test.describe('saving', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'WebKit downloads are flaky in Playwright');

  test('saving a copy updates the remembered document', async ({ page }) => {
    await openFixture(page, 'signed.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    const address = await currentAddress(page);
    await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
    await expect(toolbarName(page, 'signed (copy).pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).map((r) => r.name)).toEqual(['signed (copy).pdf']);
    await page.reload();
    await expect(toolbarName(page, 'signed (copy).pdf')).toBeVisible();
    expect((await currentAddress(page))?.id).toBe(address?.id);
  });

  test('saving an unlocked copy remembers it unlocked', async ({ page }) => {
    await openFixture(page, 'user-password.pdf');
    await unlock(page);
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
    await expect
      .poll(async () => (await storedRecents(page))[0])
      .toMatchObject({ name: 'user-password (unlocked).pdf', locked: false, pageCount: expect.any(Number) });
    // The stored bytes are the unlocked copy now, so a reload opens it without asking.
    await page.reload();
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(toolbarName(page, 'user-password (unlocked).pdf')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a save that cannot be stored keeps the remembered document', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
    const before = await rawStorage(page);
    // Every way of storing the saved bytes now fails, as when the disk is full.
    await page.evaluate(() => {
      const full = () => new DOMException('full', 'QuotaExceededError');
      if (typeof FileSystemWritableFileStream !== 'undefined') {
        FileSystemWritableFileStream.prototype.write = () => Promise.reject(full());
      }
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'files') throw full();
        return put.apply(this, args);
      };
    });
    await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
    await page.waitForTimeout(500);
    // The entry still describes the original bytes, which are still there.
    expect(JSON.parse(await rawStorage(page)).stores.recents).toEqual(JSON.parse(before).stores.recents);
    await page.reload();
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  });

  test('a save that downloads instead of overwriting forgets the file handle', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'needs showOpenFilePicker and storable file handles');
    await page.goto('/');
    const bytes = [...readFileSync(fileURLToPath(new URL('../fixtures/out/plain.pdf', import.meta.url)))];
    // A real file handle (from the private file system) standing in for one the picker returned,
    // whose write permission the user then refuses.
    await page.evaluate(async (bytes) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked', { create: true });
      const handle = await dir.getFileHandle('picked.pdf', { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array(bytes));
      await writable.close();
      const denied = async () => 'denied' as PermissionState;
      Object.assign(FileSystemHandle.prototype, { queryPermission: denied, requestPermission: denied });
      Object.assign(window, { showOpenFilePicker: async () => [handle] });
    }, bytes);
    await page.getByRole('button', { name: 'Open PDF' }).click();
    await expect(toolbarName(page, 'picked.pdf')).toBeVisible();
    await expect.poll(() => rawStorage(page)).toContain('handle:picked.pdf');
    await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
    // The file behind the handle wasn't written, so it no longer matches the stored bytes.
    await expect.poll(() => rawStorage(page)).not.toContain('handle:picked.pdf');
  });
});

test('reload refits the width unless the zoom was changed', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'fixed device viewports');
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  const wide = await zoomPercent(page);
  // Stored before the reload, so the reload finds it.
  await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(zoomButton(page)).not.toHaveAttribute('aria-label', `Zoom, ${wide}%`);
  // A zoom the user chose is kept.
  await zoomBy(page, 'Zoom in');
  const chosen = await zoomPercent(page);
  await expect.poll(async () => (await storedRecents(page))[0]?.zoom).toEqual(expect.any(Number));
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(zoomButton(page)).toHaveAttribute('aria-label', `Zoom, ${chosen}%`);
});

test('stored bytes without an entry are cleared away', async ({ page }) => {
  await page.goto('/');
  const ok = await page.evaluate(async () => {
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('recents', { create: true });
      const file = await dir.getFileHandle('orphan', { create: true });
      const w = await file.createWritable();
      await w.write('x');
      await w.close();
      return true;
    } catch {
      return false;
    }
  });
  test.skip(!ok, 'this browser has no writable private file system here');
  const orphanThere = () =>
    page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('recents', { create: true });
      try {
        await dir.getFileHandle('orphan');
        return true;
      } catch {
        return false;
      }
    });
  // Just written: another tab may be storing it, so the sweep leaves it for now.
  await page.reload();
  await expect(landingHeading(page)).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await orphanThere()).toBe(true);
  // Two minutes later it is fair game.
  await laterClock(page);
  await page.reload();
  await expect.poll(orphanThere).toBe(false);
});

/** From the next load on, the page's clock runs two minutes ahead, past the sweep's grace period. */
async function laterClock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + 120_000;
  });
}

test('thumbnails without an entry are cleared away', async ({ page }) => {
  await page.goto('/');
  await expect(landingHeading(page)).toBeVisible();
  // The app opens (and creates) the database on startup; wait for it before writing to it.
  await expect.poll(() => page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'leaflet'))).toBe(true);
  const thumbnailKeys = () =>
    page.evaluate(
      () =>
        new Promise<IDBValidKey[]>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const keys = db.transaction('thumbnails').objectStore('thumbnails').getAllKeys();
            keys.onsuccess = () => {
              db.close();
              resolve(keys.result);
            };
            keys.onerror = () => reject(keys.error);
          };
        }),
    );
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('leaflet');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('thumbnails', 'readwrite');
          tx.objectStore('thumbnails').put({ type: 'image/png', data: new ArrayBuffer(4) }, 'orphanthmb');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  expect(await thumbnailKeys()).toEqual(['orphanthmb']);
  await page.reload();
  await expect.poll(thumbnailKeys).toEqual([]);
});

/** Ids of the documents whose bytes are stored: files in the private file system and rows of the `files` store. */
async function storedByteIds(page: Page): Promise<{ opfs: string[]; idb: string[] }> {
  return page.evaluate(async () => {
    const opfs: string[] = [];
    try {
      const dir = (await (await navigator.storage.getDirectory()).getDirectoryHandle('recents')) as FileSystemDirectoryHandle & {
        keys(): AsyncIterable<string>;
      };
      for await (const name of dir.keys()) opfs.push(name);
    } catch {
      // No private file system here, or nothing stored in it.
    }
    const idb = await new Promise<string[]>((resolve, reject) => {
      const request = indexedDB.open('leaflet');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const keys = db.transaction('files').objectStore('files').getAllKeys();
        keys.onsuccess = () => {
          db.close();
          resolve(keys.result.map(String));
        };
        keys.onerror = () => reject(keys.error);
      };
    });
    return { opfs: opfs.sort(), idb: idb.sort() };
  });
}

test.describe('recent documents on the landing page', () => {
  const recentList = (page: Page) => page.getByRole('region', { name: 'Continue where you left off' });

  /** Removes an entry as a person would: with a mouse the remove button only takes clicks once its card is pointed at. */
  async function removeEntry(page: Page, name: string): Promise<void> {
    const list = recentList(page);
    await list.getByRole('listitem').filter({ hasText: name }).hover();
    await list.getByRole('button', { name: `Remove ${name}` }).click();
  }

  test('landing lists recent documents and reopens one', async ({ page }) => {
    await openFixture(page, 'large.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await scrollToPage(page, 4);
    await expect(page).toHaveURL(/&page=4$/);
    // The thumbnail is written after the document is ready; wait for it so the list shows it.
    await expect.poll(async () => (await storedRecents(page))[0]?.hasThumbnail).toBe(true);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByText('large.pdf')).toBeVisible();
    await expect(list.getByText('Opened just now')).toBeVisible();
    await expect(list.getByText('300 pages')).toBeVisible();
    await expect(list.locator('img')).toHaveCount(1);
    await list.getByRole('button', { name: /^large\.pdf/ }).click();
    await expect(toolbarName(page, 'large.pdf')).toBeVisible();
    // Opens at the page last read, with an address Back returns from.
    await expect(page.locator('[data-page="3"][data-rendered="true"]')).toBeInViewport();
    await expect(page).toHaveURL(/#doc=[a-km-np-z2-9]{10}&page=4$/);
    await page.goBack();
    await expect(recentList(page)).toBeVisible();
    await page.goForward();
    await expect(toolbarName(page, 'large.pdf')).toBeVisible();
  });

  test('the landing page has no recent documents section when there are none', async ({ page }) => {
    await page.goto('/');
    await expect(landingHeading(page)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(recentList(page)).toHaveCount(0);
  });

  test('locked documents show a lock, not a thumbnail', async ({ page }) => {
    await openFixture(page, 'user-password.pdf');
    await unlock(page);
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    // Stored before leaving, so the list's first read already finds it.
    await expect.poll(async () => (await storedRecents(page)).map((r) => r.name)).toEqual(['user-password.pdf']);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByText('user-password.pdf')).toBeVisible();
    await expect(list.getByText('Password protected')).toBeVisible();
    await expect(list.locator('img')).toHaveCount(0);
    await expect(list.getByText(/pages?$/)).toHaveCount(0);
    // Nothing of the protected file's pages is stored either.
    expect(JSON.parse(await rawStorage(page)).stores.thumbnails.keys).toEqual([]);
  });

  test('removing a middle entry moves focus to the next one', async ({ page }) => {
    for (const name of ['plain.pdf', 'rotated.pdf', 'revised.pdf']) {
      await openFixture(page, name);
      await expect(toolbarName(page, name)).toBeVisible();
      await page.waitForTimeout(20);
    }
    await expect.poll(async () => (await storedRecents(page)).length).toBe(3);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByRole('listitem')).toHaveCount(3);
    // Newest first: revised, rotated, plain.
    await removeEntry(page, 'rotated.pdf');
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('button', { name: /^plain\.pdf/ })).toBeFocused();
  });

  test('the list is disabled while a file opens', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByRole('button', { name: /^plain\.pdf/ })).toBeEnabled();
    // Hold every open in the engine for a moment, so the landing page stays busy.
    await page.evaluate(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
        const send = () => (post as (...args: unknown[]) => void).call(this, message, ...rest);
        if ((message as { op?: string })?.op === 'open') setTimeout(send, 1500);
        else send();
      } as Worker['postMessage'];
    });
    await openFixture(page, 'rotated.pdf');
    await expect(list.getByRole('button', { name: /^plain\.pdf/ })).toBeDisabled();
    await expect(list.getByRole('button', { name: 'Remove plain.pdf' })).toBeDisabled();
    await expect(list.getByRole('button', { name: 'Clear all' })).toBeDisabled();
    await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
  });

  test('remove and clear all', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await openFixture(page, 'rotated.pdf');
    await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(2);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByRole('listitem')).toHaveCount(2);
    // Most recently opened first.
    await expect(list.getByRole('listitem').first()).toContainText('rotated.pdf');
    await removeEntry(page, 'plain.pdf');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByText('plain.pdf')).toHaveCount(0);
    expect((await storedRecents(page)).map((r) => r.name)).toEqual(['rotated.pdf']);
    await list.getByRole('button', { name: 'Clear all' }).click();
    await expect(recentList(page)).toHaveCount(0);
    // The list empties at once; storage follows once the cross-tab lock is free.
    await expect.poll(() => storedRecents(page)).toEqual([]);
    // Focus doesn't fall off the page when the section goes.
    await expect(page.getByRole('button', { name: /Open PDF/ })).toBeFocused();
  });

  test('forward to a removed document shows not on this device', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await page.goBack();
    await removeEntry(page, 'plain.pdf');
    await expect(recentList(page)).toHaveCount(0);
    await page.goForward();
    await expect(page.getByRole('alert')).toHaveText("That document isn't on this device anymore. Open it again.");
  });

  test('only five recent documents are kept', async ({ page, browserName }) => {
    const names = ['plain.pdf', 'rotated.pdf', 'signed.pdf', 'revised.pdf', 'owner-restricted.pdf', 'large.pdf'];
    for (const [i, name] of names.entries()) {
      await openFixture(page, name);
      await expect(toolbarName(page, name)).toBeVisible();
      await expect.poll(async () => (await storedRecents(page)).length).toBe(Math.min(i + 1, 5));
      // Distinct opened times, so the oldest is unambiguous.
      await page.waitForTimeout(20);
    }
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = recentList(page);
    await expect(list.getByRole('listitem')).toHaveCount(5);
    await expect(list.getByText('plain.pdf', { exact: true })).toHaveCount(0);
    await expect(list.getByRole('listitem').first()).toContainText('large.pdf');
    const kept = await storedRecents(page);
    expect(kept.map((r) => r.name).sort()).toEqual(names.slice(1).sort());
    // The oldest document's bytes went with its entry: exactly the five kept documents' bytes remain.
    const ids = kept.map((r) => r.id).sort();
    await expect.poll(async () => {
      const { opfs, idb } = await storedByteIds(page);
      return [...new Set([...opfs, ...idb])].sort();
    }).toEqual(ids);
    const { opfs, idb } = await storedByteIds(page);
    if (browserName === 'chromium') expect(opfs).toEqual(ids);
    expect(idb.length).toBeLessThanOrEqual(5);
  });
});

test.describe('edits', () => {
  // Boxes are added with the Text tool; the test-only hook reads the model and the session's flags.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
    });
  });

  type Box = { id: string; text: string; page: number; x: number; y: number };
  const placed = new WeakMap<Page, number>();
  /** Places a box with the Text tool on page 1 (each lower than the last), types `text` and leaves it. */
  async function addText(page: Page, { text }: { text: string }): Promise<void> {
    const n = placed.get(page) ?? 0;
    placed.set(page, n + 1);
    await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
    const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
    const rect = (await page.locator('[data-page="0"]').boundingBox())!;
    await page.mouse.click(rect.x + 72 * scale, rect.y + (72 + n * 30) * scale);
    const box = page.getByRole('textbox', { name: 'Text box' });
    await expect(box).toBeFocused();
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
  }
  const objects = (page: Page) =>
    page.evaluate(() => (window as unknown as { __leafletTest: { objects(): Box[] } }).__leafletTest.objects());
  const dirty = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: { dirty(): boolean } }).__leafletTest.dirty());

  /** Opens a fixture and waits until its entry is stored, so a reload finds it. */
  async function openStored(page: Page, name: string): Promise<void> {
    await openFixture(page, name);
    await expect(toolbarName(page, name)).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
  }

  /** The raw `recents` row for the only stored document. */
  const storedRow = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const all = db.transaction('recents').objectStore('recents').getAll();
            all.onsuccess = () => {
              db.close();
              const { handle: _, ...row } = all.result[0];
              resolve(row);
            };
            all.onerror = () => reject(all.error);
          };
        }),
    );

  test('edits survive reload', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    expect(await dirty(page)).toBe(false);
    await addText(page, { text: 'Hello box' });
    expect(await dirty(page)).toBe(true);
    await expect.poll(() => storedTexts(page)).toEqual(['Hello box']);
    await page.reload();
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect.poll(() => objects(page)).toEqual([expect.objectContaining({ text: 'Hello box', page: 0 })]);
    // Still unsaved after the reload.
    expect(await dirty(page)).toBe(true);
  });

  test('edits survive reload while typing', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'first' });
    await page.waitForTimeout(100);
    // Within the throttle window, so only the flush as the page goes away can write it.
    await addText(page, { text: 'second' });
    await page.reload();
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['first', 'second']);
  });

  test('edits survive Back to start and Forward', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'kept' });
    await addText(page, { text: 'also kept' });
    await page.getByRole('button', { name: 'Back to start' }).click();
    await expect(landingHeading(page)).toBeVisible();
    await page.goForward();
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['kept', 'also kept']);
  });

  test('removing a document with unsaved edits asks first', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'unsaved' });
    // The unsaved row is stored before leaving, so the list never reads the entry as saved.
    const { id } = (await currentAddress(page))!;
    await expect.poll(async () => (await storedEdits(page))[id]?.dirty).toBe(true);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = page.getByRole('region', { name: 'Continue where you left off' });
    const entry = list.getByRole('listitem').filter({ hasText: 'plain.pdf' });
    await expect(entry).toBeVisible();
    const messages: string[] = [];
    page.once('dialog', (dialog) => {
      messages.push(dialog.message());
      void dialog.dismiss();
    });
    await entry.hover();
    await list.getByRole('button', { name: 'Remove plain.pdf' }).click();
    await expect.poll(() => messages).toEqual(['This document has unsaved changes. Remove it anyway?']);
    await expect(entry).toBeVisible();
    expect(await storedRecents(page)).toHaveLength(1);
    page.once('dialog', (dialog) => void dialog.accept());
    await entry.hover();
    await list.getByRole('button', { name: 'Remove plain.pdf' }).click();
    await expect(list).toHaveCount(0);
    await expect.poll(() => storedRecents(page)).toEqual([]);
  });

  test('clearing documents with unsaved edits asks first', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'unsaved' });
    // The unsaved row is stored before leaving, so the list never reads the entry as saved.
    const { id } = (await currentAddress(page))!;
    await expect.poll(async () => (await storedEdits(page))[id]?.dirty).toBe(true);
    await page.getByRole('button', { name: 'Back to start' }).click();
    const list = page.getByRole('region', { name: 'Continue where you left off' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    let message = '';
    page.once('dialog', (dialog) => {
      message = dialog.message();
      void dialog.dismiss();
    });
    await list.getByRole('button', { name: 'Clear all' }).click();
    await expect.poll(() => message).toBe('Some documents have unsaved changes. Clear all anyway?');
    await expect(list.getByRole('listitem')).toHaveCount(1);
  });

  test('edits to a password document are not stored', async ({ page }) => {
    await openFixture(page, 'user-password.pdf');
    await unlock(page);
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await addText(page, { text: 'secret-box-text' });
    expect(await dirty(page)).toBe(true);
    await page.waitForTimeout(700);
    await page.getByRole('button', { name: 'Back to start' }).click();
    await expect(landingHeading(page)).toBeVisible();
    await page.waitForTimeout(300);
    const stored = await rawStorage(page);
    expect(stored).toContain('user-password.pdf');
    expect(stored).not.toContain('secret-box-text');
  });

  test.describe('two tabs', () => {
    const readOnlyNotice = (page: Page) => page.getByText('This document is open for editing in another tab.');
    const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });
    const editTextTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Edit text', exact: true });
    const editHere = (page: Page) => page.getByRole('button', { name: 'Edit here instead' });

    /** A second tab in the same browser, with the test hooks. */
    async function secondTab(context: BrowserContext, url: string): Promise<Page> {
      const other = await context.newPage();
      await other.addInitScript(() => {
        (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
      });
      await other.goto(url);
      await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      return other;
    }

    test('a second tab opens read-only and can take over', async ({ page, context }) => {
      await openStored(page, 'plain.pdf');
      const b = await secondTab(context, page.url());
      await expect(readOnlyNotice(b)).toBeVisible();
      await expect(textTool(b)).toHaveAttribute('aria-disabled', 'true');
      await expect(editTextTool(b)).toHaveAttribute('aria-disabled', 'true');
      await expect(b.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-disabled', 'true');
      // The shortcut does nothing there either.
      await b.keyboard.press('e');
      await expect(editTextTool(b)).toHaveAttribute('aria-pressed', 'false');
      // Nothing can be selected there, so there is no format bar; the boxes themselves are inert.
      await expect(b.getByRole('toolbar', { name: 'Text format' })).toHaveCount(0);
      await expect(b.locator('.layer').first()).toHaveAttribute('inert');
      await expect(readOnlyNotice(page)).toHaveCount(0);
      await editHere(b).click();
      await expect(readOnlyNotice(page)).toBeVisible();
      await expect(textTool(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(readOnlyNotice(b)).toHaveCount(0);
      await expect(textTool(b)).not.toHaveAttribute('aria-disabled', 'true');
      // And back again.
      await editHere(page).click();
      await expect(readOnlyNotice(b)).toBeVisible();
      await expect(textTool(page)).not.toHaveAttribute('aria-disabled', 'true');
    });

    for (const [tool, pick] of [
      ['Redact', 'Redact'],
      ['Shapes', 'Rectangle'],
      ['Pen', null],
    ] as const) {
      test(`a ${tool} drag in progress leaves no preview when the other tab takes over`, async ({ page, context }, info) => {
        test.skip(!!info.project.use.hasTouch, 'a mouse drag');
        await openStored(page, 'plain.pdf');
        const topBar = page.getByRole('toolbar', { name: 'Document toolbar' });
        await topBar.getByRole('button', { name: tool, exact: true }).click();
        if (pick) await page.getByRole('menuitem', { name: pick, exact: true }).click();
        const rect = (await page.locator('[data-page="0"]').boundingBox())!;
        const at = (fx: number, fy: number) => ({ x: rect.x + rect.width * fx, y: rect.y + rect.height * fy });
        const from = at(0.3, 0.3);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        for (const t of [0.2, 0.5, 0.8, 1]) await page.mouse.move(from.x + 120 * t, from.y + 80 * t);
        const preview = page.locator('[data-page="0"] .layer .preview');
        await expect(preview).toHaveCount(1);
        const b = await secondTab(context, page.url());
        await expect(readOnlyNotice(b)).toBeVisible();
        await editHere(b).click();
        await expect(readOnlyNotice(page)).toBeVisible();
        await expect(preview).toHaveCount(0);
        // The release that follows draws nothing.
        await page.mouse.up();
        await expect(page.locator('[data-page="0"] [data-item-type]')).toHaveCount(0);
        await expect(preview).toHaveCount(0);
      });
    }

    test('every editing button is disabled in a read-only tab, and pressing one does nothing', async ({ page, context }) => {
      await openStored(page, 'plain.pdf');
      const b = await secondTab(context, page.url());
      await expect(readOnlyNotice(b)).toBeVisible();
      const tool = (p: Page, name: string) => p.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name, exact: true });
      const names = ['Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact', 'Undo', 'Redo'];
      for (const name of names) await expect(tool(b, name), name).toHaveAttribute('aria-disabled', 'true');
      // Playwright waits for an aria-disabled button to be enabled: press each anyway. Nothing arms, no menu opens.
      for (const name of ['Image', 'Shapes', 'Markup', 'Redact', 'Pen', 'Highlighter', 'Comment']) {
        await tool(b, name).click({ force: true });
        await expect(b.getByRole('menu'), name).toHaveCount(0);
      }
      for (const name of ['Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact']) {
        await expect(tool(b, name), name).toHaveAttribute('aria-pressed', 'false');
      }
      await expect(b.getByRole('toolbar', { name: /options$/ })).toHaveCount(0);
      // The tab that holds the document still edits.
      for (const name of names.filter((n) => n !== 'Undo' && n !== 'Redo')) {
        await expect(tool(page, name), name).not.toHaveAttribute('aria-disabled', 'true');
      }
    });

    test('an emptied edited line, still being typed in, survives the other tab taking over', async ({ page, context }) => {
      await openStored(page, 'edit.pdf');
      await editTextTool(page).click();
      type Hooks = { runs(index: number): { runs: { text: string; x: number; width: number; baseline: number; size: number }[] } | null };
      await expect.poll(() => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0) !== null)).toBe(true);
      const run = (await page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0)))!.runs.find((r) => r.text === '980.50')!;
      const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
      const rect = (await page.locator('[data-page="0"]').boundingBox())!;
      await page.mouse.click(rect.x + (run.x + run.width - 0.5) * scale, rect.y + (run.baseline - run.size * 0.3) * scale);
      await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      // Typing is still going on in A when B takes over.
      const b = await secondTab(context, page.url());
      await expect(readOnlyNotice(b)).toBeVisible();
      await editHere(b).click();
      await expect(readOnlyNotice(page)).toBeVisible();
      type Edited = Box & { source?: object };
      const emptied = async () =>
        ((await objects(b)) as Edited[]).filter((o) => o.source !== undefined).map((o) => o.text);
      await expect.poll(emptied).toEqual(['']);
      // The original stays hidden: the mask is there, and the line is still outlined for restoring.
      await expect(b.locator('[data-edit-mask]')).toHaveCount(1);
      await expect(b.locator('[data-edited]')).toHaveCount(1);
      await expect(editTextTool(page)).toHaveAttribute('aria-disabled', 'true');
    });

    test("taking over keeps the first tab's edits", async ({ page, context }) => {
      await openStored(page, 'plain.pdf');
      await addText(page, { text: 'first' });
      const b = await secondTab(context, page.url());
      await expect(readOnlyNotice(b)).toBeVisible();
      // The edits are stored unsaved, but they are the other tab's: this one is never dirty.
      expect(await dirty(b)).toBe(false);
      // Added just before taking over, so it may still be waiting to be written.
      await addText(page, { text: 'second' });
      await editHere(b).click();
      await expect(readOnlyNotice(page)).toBeVisible();
      await expect.poll(async () => (await objects(b)).map((o) => o.text)).toEqual(['first', 'second']);
      expect(await dirty(b)).toBe(true);
      // The first tab no longer edits or stores: what the second adds is what is kept.
      expect(await dirty(page)).toBe(false);
      // Below the first tab's two boxes.
      placed.set(b, 2);
      await addText(b, { text: 'third' });
      await expect.poll(() => storedTexts(page)).toEqual(['first', 'second', 'third']);
      await b.close();
      await editHere(page).click();
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['first', 'second', 'third']);
    });

    test('a tab that does not answer loses the document after a while', async ({ page, context }) => {
      // As if frozen in the background: it never hears the other tab ask.
      await page.addInitScript(() => {
        const Channel = BroadcastChannel;
        window.BroadcastChannel = class extends Channel {
          constructor(name: string) {
            super(`${name}-deaf`);
          }
        };
      });
      await page.goto('/');
      await openStored(page, 'plain.pdf');
      await addText(page, { text: 'kept' });
      await expect.poll(() => storedTexts(page)).toEqual(['kept']);
      const b = await secondTab(context, page.url());
      await expect(readOnlyNotice(b)).toBeVisible();
      await editHere(b).click();
      await expect(textTool(b)).not.toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
      await expect(readOnlyNotice(page)).toBeVisible();
      await expect.poll(async () => (await objects(b)).map((o) => o.text)).toEqual(['kept']);
    });
  });

  test('a late edits write never replaces newer stored edits', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const { id } = (await currentAddress(page))!;
    // Edits stored by a newer write (another tab's), stamped later than anything this tab writes.
    const newer = Date.now() + 1_000_000_000;
    await page.evaluate(
      ({ id, newer }) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const tx = request.result.transaction('edits', 'readwrite');
            tx.objectStore('edits').put({ v: 2, objects: [], dirty: false, at: newer }, id);
            tx.oncomplete = () => {
              request.result.close();
              resolve();
            };
          };
        }),
      { id, newer },
    );
    await addText(page, { text: 'late' });
    await page.waitForTimeout(700);
    expect((await storedEdits(page))[id]).toMatchObject({ objects: [], at: newer });
  });

  test.describe('handing over while saving', () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'WebKit downloads are flaky in Playwright');

    test('a save in progress finishes before the other tab takes over', async ({ page, context }) => {
      await openStored(page, 'plain.pdf');
      await addText(page, { text: 'saved' });
      // Hold the save in the engine, so the other tab asks while it runs.
      await page.evaluate(() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
          const send = () => (post as (...args: unknown[]) => void).call(this, message, ...rest);
          if ((message as { op?: string })?.op === 'save') setTimeout(send, 1000);
          else send();
        } as Worker['postMessage'];
      });
      const other = await context.newPage();
      await other.addInitScript(() => {
        (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
      });
      await other.goto(page.url());
      await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await other.getByRole('button', { name: 'Edit here instead' }).click();
      await downloading;
      await expect(page.getByText('This document is open for editing in another tab.')).toBeVisible();
      await expect.poll(async () => (await objects(other)).map((o) => o.text)).toEqual(['saved']);
      // The edits arrived as saved, and the entry knows the saved file.
      expect(await dirty(other)).toBe(false);
      expect(await storedRow(page)).toMatchObject({ savedSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    });
  });

  test.describe('unlocked copies', () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'WebKit downloads are flaky in Playwright');

    test('saving an unlocked copy starts storing edits', async ({ page }) => {
      await openFixture(page, 'user-password.pdf');
      await unlock(page);
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      await addText(page, { text: 'boxed' });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      const saved = createHash('sha256').update(readFileSync(await download.path())).digest('hex');
      await expect
        .poll(() => storedRow(page))
        .toMatchObject({ name: 'user-password (unlocked).pdf', locked: false, savedSha256: saved });
      await expect.poll(async () => Object.values(await storedEdits(page)).map((e) => e.objects.map((o) => o.text))).toEqual([['boxed']]);
      // Edits from now on are stored too.
      await addText(page, { text: 'after' });
      await expect.poll(() => storedTexts(page)).toEqual(['boxed', 'after']);
      await page.reload();
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['boxed', 'after']);
      // The stored bytes are the unlocked original, without the boxes drawn in.
      expect((await storedRow(page)).sha256).not.toBe(saved);
      // Opening the saved file resumes the entry, its box still a box.
      await page.getByRole('button', { name: 'Back to start' }).click();
      await page.locator('input.file-input').setInputFiles({
        name: 'user-password (unlocked).pdf',
        mimeType: 'application/pdf',
        buffer: readFileSync(await download.path()),
      });
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['boxed', 'after']);
      expect(await storedRecents(page)).toHaveLength(1);
    });
  });

  test('a v1 entry still opens after the upgrade', async ({ page }) => {
    // Any page of the site that isn't the app, so the database is made by version 1's code alone.
    await page.goto('/favicon.svg');
    const bytes = [...readFileSync(fileURLToPath(new URL('../fixtures/out/plain.pdf', import.meta.url)))];
    await page.evaluate(
      (bytes) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            db.createObjectStore('recents', { keyPath: 'id' }).createIndex('sha256', 'sha256');
            db.createObjectStore('thumbnails');
            db.createObjectStore('files');
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction(['recents', 'files'], 'readwrite');
            const data = new Uint8Array(bytes);
            tx.objectStore('files').put(data.buffer, 'seedentry2');
            tx.objectStore('recents').put({
              v: 1,
              id: 'seedentry2',
              name: 'old.pdf',
              size: data.byteLength,
              sha256: 'feed',
              locked: false,
              pageCount: 1,
              openedAt: Date.now() - 60_000,
              page: 1,
              zoom: null,
              hasThumbnail: false,
              handle: null,
            });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      bytes,
    );
    await page.goto('/#doc=seedentry2&page=1');
    await expect(toolbarName(page, 'old.pdf')).toBeVisible();
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    // Written back as version 2 once something about it changes.
    await expect.poll(() => storedRow(page)).toMatchObject({ v: 2, id: 'seedentry2', savedSha256: null });
    // And it takes edits like any other.
    await addText(page, { text: 'on an old entry' });
    await expect.poll(() => storedTexts(page)).toEqual(['on an old entry']);
    await page.reload();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['on an old entry']);
  });

  test('a newer version in another tab asks this tab to reload', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'mine' });
    await expect(page.getByText('Leaflet was updated in another tab. Reload to keep saving your changes.')).toHaveCount(0);
    // What a newer Leaflet does on startup: open the database at a higher version.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 99);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
        }),
    );
    await expect(page.getByText('Leaflet was updated in another tab. Reload to keep saving your changes.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  });

  test.describe('saving with edits', () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'WebKit downloads are flaky in Playwright');

    test('saving keeps the original stored with the edits, and the saved file resumes it', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      const before = await storedRow(page);
      await addText(page, { text: 'Drawn once' });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      await expect.poll(() => dirty(page)).toBe(false);
      // The stored bytes are still the original, and the saved file's hash is remembered.
      await expect.poll(() => storedRow(page)).toMatchObject({ sha256: before.sha256, size: before.size, savedSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      const address = await currentAddress(page);
      await page.reload();
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['Drawn once']);
      expect(await dirty(page)).toBe(false);
      // Opening the saved file from disk resumes the entry, with its box still a box.
      await page.getByRole('button', { name: 'Back to start' }).click();
      await page.locator('input.file-input').setInputFiles({
        name: 'plain.pdf',
        mimeType: 'application/pdf',
        buffer: readFileSync(await download.path()),
      });
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['Drawn once']);
      expect((await currentAddress(page))?.id).toBe(address?.id);
      expect(await storedRecents(page)).toHaveLength(1);
    });

    /** Dark pixels (every channel under 64) in the first stored thumbnail, decoded in the page; -1 when there is none. */
    const thumbnailInk = (page: Page) =>
      page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const request = indexedDB.open('leaflet');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const db = request.result;
              const all = db.transaction('thumbnails').objectStore('thumbnails').getAll();
              all.onerror = () => reject(all.error);
              all.onsuccess = async () => {
                db.close();
                const row = all.result[0] as { type: string; data: Blob | ArrayBuffer } | undefined;
                if (!row) return resolve(-1);
                const bitmap = await createImageBitmap(row.data instanceof Blob ? row.data : new Blob([row.data], { type: row.type }));
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const context = canvas.getContext('2d')!;
                context.drawImage(bitmap, 0, 0);
                const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
                let dark = 0;
                for (let i = 0; i < data.length; i += 4) if (data[i] < 64 && data[i + 1] < 64 && data[i + 2] < 64) dark++;
                resolve(dark);
              };
            };
          }),
      );

    /** Draws a large Redact box on page 1 with the mouse. */
    async function drawRedaction(page: Page): Promise<void> {
      const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
      await bar.getByRole('button', { name: 'Redact', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Redact', exact: true }).click();
      const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
      const rect = (await page.locator('[data-page="0"]').boundingBox())!;
      await page.mouse.move(rect.x + 300 * scale, rect.y + 300 * scale);
      await page.mouse.down();
      await page.mouse.move(rect.x + 400 * scale, rect.y + 360 * scale, { steps: 5 });
      await page.mouse.move(rect.x + 500 * scale, rect.y + 420 * scale, { steps: 5 });
      await page.mouse.up();
      await expect(page.locator('[data-item-type="redact"]')).toHaveCount(1);
    }

    async function saveThroughWarning(page: Page): Promise<void> {
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const warning = page.getByRole('dialog', { name: 'Save with redactions?' });
      await warning.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(warning).toHaveCount(0);
    }

    test('after a save that keeps the original, the list thumbnail shows the saved page', async ({ page }, info) => {
      test.skip(!!info.project.use.hasTouch, 'the box is drawn with the mouse');
      await openStored(page, 'plain.pdf');
      await expect.poll(() => thumbnailInk(page)).toBeGreaterThanOrEqual(0);
      const before = await thumbnailInk(page);
      await drawRedaction(page);
      await saveThroughWarning(page);
      await expect.poll(() => dirty(page)).toBe(false);
      // The entry still holds the original bytes (the box is kept as an edit): the thumbnail is the saved page.
      await expect.poll(() => storedRow(page)).toMatchObject({ savedSha256: expect.stringMatching(/^[0-9a-f]{64}$/), hasThumbnail: true });
      await expect.poll(() => thumbnailInk(page)).toBeGreaterThan(before + 300);
    });

    test('after a save that replaces the stored bytes, the list thumbnail shows the saved page', async ({ page }, info) => {
      test.skip(!!info.project.use.hasTouch, 'the box is drawn with the mouse');
      await openStored(page, 'plain.pdf');
      await expect.poll(() => thumbnailInk(page)).toBeGreaterThanOrEqual(0);
      const before = await thumbnailInk(page);
      await breakEditsStore(page);
      await drawRedaction(page);
      await saveThroughWarning(page);
      await expect.poll(() => storedRow(page)).toMatchObject({ savedSha256: null, hasThumbnail: true });
      await expect.poll(() => thumbnailInk(page)).toBeGreaterThan(before + 300);
    });

    test('opening a saved file as a new entry makes its thumbnail with the boxes it holds', async ({ page }) => {
      const box: ShapeObject = {
        id: 'sq',
        type: 'shape',
        kind: 'rectangle',
        page: 0,
        x: 100,
        y: 100,
        width: 300,
        height: 300,
        rotation: 0,
        stroke: '#000000',
        thickness: 2,
        fill: '#000000',
      };
      const original = new Uint8Array(readFileSync(fileURLToPath(new URL('../fixtures/out/plain.pdf', import.meta.url))));
      const saved = saveWithObjects(original, [box], new Map(), [], new Map());
      await openBytes(page, 'plain.pdf', original);
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect.poll(async () => (await storedRecents(page))[0]?.hasThumbnail).toBe(true);
      const plain = await thumbnailInk(page);
      await page.getByRole('button', { name: 'Back to start' }).click();
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(async () => (await storedRecents(page)).length).toBe(0);
      // Its record gives the square back as a box, which the engine takes out of the page: the thumbnail is made before that.
      await openBytes(page, 'plain.pdf', saved);
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect.poll(async () => (await objects(page)).map((o) => o.id)).toHaveLength(1);
      await expect.poll(async () => (await storedRecents(page))[0]?.hasThumbnail).toBe(true);
      await expect.poll(() => thumbnailInk(page)).toBeGreaterThan(plain + 1000);
    });

    test('a save whose edits cannot be stored keeps the saved file instead', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      await breakEditsStore(page);
      await addText(page, { text: 'Drawn in' });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      const saved = createHash('sha256').update(readFileSync(await download.path())).digest('hex');
      // The entry is the saved file, boxes drawn in, with no edits to draw them again.
      await expect.poll(() => storedRow(page)).toMatchObject({ sha256: saved, savedSha256: null });
      expect(await storedEdits(page)).toEqual({});
      await page.reload();
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      // No edits to draw again, and the boxes in the saved file come back from its record: once.
      expect((await objects(page)).map((o) => o.text)).toEqual(['Drawn in']);
      await expectTextOnceInSave(page, 'Drawn in');
    });

    test('a failed swap of the stored bytes after a save keeps storing edits', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      const before = await storedRow(page);
      await page.evaluate(() => {
        (window as unknown as { __put: typeof IDBObjectStore.prototype.put }).__put = IDBObjectStore.prototype.put;
      });
      await breakEditsStore(page);
      await addText(page, { text: 'Drawn in' });
      // The byte swap fails too: no private file system write, and IndexedDB refuses the file.
      await page.evaluate(() => {
        const w = window as unknown as { __createWritable: unknown };
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
          if (this.name === 'files' || this.name === 'edits') throw new DOMException('full', 'QuotaExceededError');
          return put.apply(this, args);
        };
        w.__createWritable = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = () => Promise.reject(new DOMException('full', 'QuotaExceededError'));
      });
      await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      await expect.poll(() => dirty(page)).toBe(false);
      // Let the entry's queued write (and its failed swap) finish, then storage works again.
      await page.evaluate(() => (window as unknown as { __leafletTest: { settled(): Promise<void> } }).__leafletTest.settled());
      await page.evaluate(() => {
        const w = window as unknown as { __put: typeof IDBObjectStore.prototype.put; __createWritable: typeof FileSystemFileHandle.prototype.createWritable };
        IDBObjectStore.prototype.put = w.__put;
        FileSystemFileHandle.prototype.createWritable = w.__createWritable;
      });
      // Still the original bytes in the entry.
      expect(await storedRow(page)).toMatchObject({ sha256: before.sha256, size: before.size });
      await addText(page, { text: 'After the save' });
      await expect.poll(() => storedTexts(page)).toEqual(['Drawn in', 'After the save']);
      const unsafe = () => page.evaluate(() => (window as unknown as { __leafletTest: { unsafeToLeave(): boolean } }).__leafletTest.unsafeToLeave());
      await expect.poll(unsafe).toBe(false);
      // Reloading shows both boxes, from the stored original and its edits.
      await page.reload();
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['Drawn in', 'After the save']);
    });

    test('opening a saved file whose edits are gone starts a new entry', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      const first = (await currentAddress(page))?.id;
      await addText(page, { text: 'Drawn once' });
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      await expect.poll(() => storedRow(page)).toMatchObject({ savedSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      await page.getByRole('button', { name: 'Back to start' }).click();
      await expect(landingHeading(page)).toBeVisible();
      await page.evaluate(
        () =>
          new Promise<void>((resolve, reject) => {
            for (const key of Object.keys(localStorage)) if (key.startsWith('leaflet.edits.')) localStorage.removeItem(key);
            const request = indexedDB.open('leaflet');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const tx = request.result.transaction('edits', 'readwrite');
              tx.objectStore('edits').clear();
              tx.oncomplete = () => {
                request.result.close();
                resolve();
              };
            };
          }),
      );
      await page.locator('input.file-input').setInputFiles({ name: 'plain.pdf', mimeType: 'application/pdf', buffer: readFileSync(await download.path()) });
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      // The saved file's own record brings its box back, once.
      expect((await objects(page)).map((o) => o.text)).toEqual(['Drawn once']);
      await expectTextOnceInSave(page, 'Drawn once');
      await expect.poll(async () => (await storedRecents(page)).length).toBe(2);
      expect((await currentAddress(page))?.id).not.toBe(first);
    });

    test('edits made while saving stay unsaved, and undo back to the save is clean', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      await addText(page, { text: 'saved' });
      // Hold the save in the engine, so another box is added while it runs.
      await page.evaluate(() => {
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
          const send = () => (post as (...args: unknown[]) => void).call(this, message, ...rest);
          if ((message as { op?: string })?.op === 'save') setTimeout(send, 800);
          else send();
        } as Worker['postMessage'];
      });
      const downloading = page.waitForEvent('download');
      // Exact: the box's own name ("saved") would match too.
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await addText(page, { text: 'during the save' });
      await downloading;
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
      expect(await dirty(page)).toBe(true);
      const undo = page.getByRole('button', { name: 'Undo' });
      await undo.click();
      expect(await dirty(page)).toBe(false);
      await undo.click();
      expect(await dirty(page)).toBe(true);
    });
  });

  test.describe('saving then leaving', () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'WebKit downloads are flaky in Playwright');

    test('leaving while a save finishes still shows each box once', async ({ page }) => {
      await openStored(page, 'plain.pdf');
      await addText(page, { text: 'Once only' });
      // Stored before Save is pressed, so the save knows its edits are kept.
      await expect.poll(() => storedTexts(page)).toEqual(['Once only']);
      // Hashing the saved file takes a moment, so leaving lands between writing the file and storing it.
      await page.evaluate(() => {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        crypto.subtle.digest = async (...args: Parameters<SubtleCrypto['digest']>) => {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return digest(...args);
        };
      });
      await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save' }).click()]);
      await page.getByRole('button', { name: 'Back to start' }).click();
      await expect(landingHeading(page)).toBeVisible();
      // The save finishes either with the original kept and the saved file's hash noted, or, having
      // been left meanwhile, with the saved file stored and the edits removed.
      await expect
        .poll(async () => (await storedRow(page)).savedSha256 !== null || (await storedTexts(page)).length === 0)
        .toBe(true);
      await page.goForward();
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
      await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
      await page.waitForTimeout(300);
      const boxes = (await objects(page)).length;
      // Either the original with the box as an edit, or the saved file with it drawn in (and then
      // taken back out as a box by its record): one live box either way, and a save of what is
      // shown draws it once, so the page doesn't also carry it.
      expect(boxes).toBe(1);
      await expectTextOnceInSave(page, 'Once only');
    });
  });

  /** Every row of the `edits` store, by id. */
  const storedEdits = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<Record<string, { objects: Box[]; dirty: boolean; at: number }>>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const store = db.transaction('edits').objectStore('edits');
            const keys = store.getAllKeys();
            const values = store.getAll();
            values.onsuccess = () => {
              db.close();
              resolve(Object.fromEntries(keys.result.map((k, i) => [String(k), values.result[i]])));
            };
            values.onerror = () => reject(values.error);
          };
        }),
    );

  /** The texts of every stored box, for waiting until an edit has been written before a reload or a second tab. */
  const storedTexts = async (page: Page) =>
    Object.values(await storedEdits(page)).flatMap((e) => e.objects.map((o) => o.text));

  /** From now on every write to the `edits` store fails, as when the disk is full. */
  const breakEditsStore = (page: Page) =>
    page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'edits') throw new DOMException('full', 'QuotaExceededError');
        return put.apply(this, args);
      };
    });

  test('a failed edits write warns before leaving', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const unsafe = () => page.evaluate(() => (window as unknown as { __leafletTest: { unsafeToLeave(): boolean } }).__leafletTest.unsafeToLeave());
    const leaveBlocked = () =>
      page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        dispatchEvent(event);
        return event.defaultPrevented;
      });
    await addText(page, { text: 'stored fine' });
    await expect.poll(() => storedTexts(page)).toEqual(['stored fine']);
    expect(await unsafe()).toBe(false);
    expect(await leaveBlocked()).toBe(false);
    await breakEditsStore(page);
    // Past the 500 ms throttle window, so the next box is written at once (and fails).
    await page.waitForTimeout(600);
    await addText(page, { text: 'not stored' });
    await expect.poll(unsafe).toBe(true);
    expect(await leaveBlocked()).toBe(true);
  });

  test('a stash that cannot be written leaves the edits unsafe to leave until their write lands', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const unsafe = () => page.evaluate(() => (window as unknown as { __leafletTest: { unsafeToLeave(): boolean } }).__leafletTest.unsafeToLeave());
    await addText(page, { text: 'stored fine' });
    await expect.poll(async () => (await storedEdits(page))[(await currentAddress(page))!.id]?.objects.length).toBe(1);
    expect(await unsafe()).toBe(false);
    // Hiding the tab with a full localStorage: read straight after the flush, before the write can land.
    const during = await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError');
      };
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      return (window as unknown as { __leafletTest: { unsafeToLeave(): boolean } }).__leafletTest.unsafeToLeave();
    });
    expect(during).toBe(true);
    // The write lands, and the edits are stored: nothing is lost by leaving.
    await expect.poll(unsafe).toBe(false);
  });

  const prepareForUpdate = (page: Page) =>
    page.evaluate(() => (window as unknown as { __leafletTest: { prepareForUpdate(): Promise<boolean> } }).__leafletTest.prepareForUpdate());

  test('an update reload stores unsaved edits first, and they come back', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const id = (await currentAddress(page))!.id;
    await addText(page, { text: 'kept across the update' });
    // A change right after, which the edits' throttle holds back: preparing writes it at once.
    await page.keyboard.press('ArrowRight');
    const moved = (await objects(page))[0].x;
    expect(await prepareForUpdate(page)).toBe(true);
    const stored = (await storedEdits(page))[id];
    expect(stored.dirty).toBe(true);
    expect(stored.objects.map((o) => [o.text, o.x])).toEqual([['kept across the update', moved]]);
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __leafletTest: { objects(): { text?: string }[] } }).__leafletTest.objects().map((o) => o.text)))
      .toEqual(['kept across the update']);
  });

  test('an update reload waits while edits can\'t be stored', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await breakEditsStore(page);
    await addText(page, { text: 'not stored' });
    expect(await prepareForUpdate(page)).toBe(false);
  });

  test('stashed and stored edits: the newer wins, a tie goes to the stored copy', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const id = (await currentAddress(page))!.id;
    await page.getByRole('button', { name: 'Back to start' }).click();
    await expect(landingHeading(page)).toBeVisible();
    const box = (text: string) => ({ id: 'b1', type: 'text', page: 0, x: 72, y: 72, width: null, text, style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left' }, color: '#2A1E17' });
    const seed = (stored: number, stash: number) =>
      page.evaluate(
        ({ id, stored, stash, idbBox, stashBox }) =>
          new Promise<void>((resolve, reject) => {
            localStorage.setItem(`leaflet.edits.${id}`, JSON.stringify({ v: 2, objects: [stashBox], dirty: true, at: stash }));
            const request = indexedDB.open('leaflet');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const tx = request.result.transaction('edits', 'readwrite');
              tx.objectStore('edits').put({ v: 2, objects: [idbBox], dirty: true, at: stored }, id);
              tx.oncomplete = () => {
                request.result.close();
                resolve();
              };
            };
          }),
        { id, stored, stash, idbBox: box('stored'), stashBox: box('stashed') },
      );
    let loads = 0;
    const reopen = async () => {
      // A fresh load each time (a new query), not just a new fragment, so each case opens it once.
      await page.goto(`/?load=${++loads}#doc=${id}&page=1`);
      await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    };
    const stash = () => page.evaluate((id) => localStorage.getItem(`leaflet.edits.${id}`), id);

    // Newer stash: shown, then moved into IndexedDB and removed.
    await seed(1000, 2000);
    await reopen();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['stashed']);
    await expect.poll(async () => (await storedEdits(page))[id]).toMatchObject({ at: 2000, objects: [{ text: 'stashed' }] });
    await expect.poll(stash).toBeNull();

    // A tie goes to IndexedDB.
    await seed(3000, 3000);
    await reopen();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['stored']);

    // An older stash loses too.
    await seed(5000, 4000);
    await reopen();
    await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['stored']);
  });

  test('documents with unsaved edits are never evicted', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await addText(page, { text: 'keep me' });
    for (const [i, name] of ['rotated.pdf', 'signed.pdf', 'revised.pdf', 'owner-restricted.pdf', 'large.pdf'].entries()) {
      await page.waitForTimeout(20);
      await openFixture(page, name);
      await expect(toolbarName(page, name)).toBeVisible();
      await expect.poll(async () => (await storedRecents(page)).length).toBe(Math.min(i + 2, 5));
    }
    await page.waitForTimeout(300);
    const kept = (await storedRecents(page)).map((r) => r.name).sort();
    // The oldest clean one went instead.
    expect(kept).toEqual(['large.pdf', 'owner-restricted.pdf', 'plain.pdf', 'revised.pdf', 'signed.pdf']);
  });

  test('orphaned edits are kept for a while, then swept', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          localStorage.setItem('leaflet.edits.orphanedit', JSON.stringify({ v: 2, objects: [], dirty: true, at: Date.now() }));
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const tx = request.result.transaction('edits', 'readwrite');
            tx.objectStore('edits').put({ v: 2, objects: [], dirty: true, at: Date.now() }, 'orphanedit');
            tx.oncomplete = () => {
              request.result.close();
              resolve();
            };
          };
        }),
    );
    const there = async () => ({
      stored: 'orphanedit' in (await storedEdits(page)),
      stashed: await page.evaluate(() => localStorage.getItem('leaflet.edits.orphanedit') !== null),
    });
    await page.reload();
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await page.waitForTimeout(1000);
    expect(await there()).toEqual({ stored: true, stashed: true });
    await laterClock(page);
    await page.reload();
    await expect.poll(there).toEqual({ stored: false, stashed: false });
  });

  test('an upgrade blocked by another tab does not hold up opening', async ({ page, context }) => {
    // Another tab, frozen or old, holding a version 1 connection that never closes.
    const holder = await context.newPage();
    await holder.goto('/favicon.svg');
    await holder.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            db.createObjectStore('recents', { keyPath: 'id' }).createIndex('sha256', 'sha256');
            db.createObjectStore('thumbnails');
            db.createObjectStore('files');
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            (window as unknown as { held: IDBDatabase }).held = request.result;
            resolve();
          };
        }),
    );
    await openFixture(page, 'plain.pdf');
    // The first open waits out the 3 s the blocked upgrade is given, and then the recents lock.
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    // Once that tab lets go, storing works again: but only when the browser has finished the upgrade
    // the waiting connection was for, which is when the app stops reporting storage as busy.
    await holder.evaluate(() => (window as unknown as { held: IDBDatabase }).held.close());
    await expect.poll(() => page.evaluate(() => window.__leafletTest!.storageBusy())).toBe(false);
    await openFixture(page, 'rotated.pdf');
    await expect(toolbarName(page, 'rotated.pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).map((r) => r.name)).toContain('rotated.pdf');
  });

  test('a database from a newer version marks storage stale', async ({ page }) => {
    await page.goto('/favicon.svg');
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 99);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
        }),
    );
    await page.goto('/');
    await openFixture(page, 'plain.pdf');
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __leafletTest: { storageStale(): boolean } }).__leafletTest.storageStale()))
      .toBe(true);
  });

  test('reloading for a newer version stashes the edits without a leave warning', async ({ page }) => {
    await openStored(page, 'plain.pdf');
    const id = (await currentAddress(page))!.id;
    await addText(page, { text: 'handed over' });
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 99);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
        }),
    );
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload', exact: true }).click()]);
    expect(dialogs).toEqual([]);
    const stash = await page.evaluate((id) => localStorage.getItem(`leaflet.edits.${id}`), id);
    expect(JSON.parse(stash!)).toMatchObject({ v: 2, dirty: true, objects: [{ text: 'handed over' }] });
  });

  test('while another tab holds up storage, opening still works and a stored document says so', async ({ page, context }) => {
    // A stored version 1 document, and a tab holding its version 1 connection open, never closing it.
    const holder = await context.newPage();
    await holder.goto('/favicon.svg');
    const bytes = [...readFileSync(fileURLToPath(new URL('../fixtures/out/plain.pdf', import.meta.url)))];
    await holder.evaluate(
      (bytes) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            db.createObjectStore('recents', { keyPath: 'id' }).createIndex('sha256', 'sha256');
            db.createObjectStore('thumbnails');
            db.createObjectStore('files');
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            (window as unknown as { held: IDBDatabase }).held = db;
            const tx = db.transaction(['recents', 'files'], 'readwrite');
            const data = new Uint8Array(bytes);
            tx.objectStore('files').put(data.buffer, 'seedentry2');
            tx.objectStore('recents').put({
              v: 1, id: 'seedentry2', name: 'old.pdf', size: data.byteLength, sha256: 'feed', locked: false,
              pageCount: 1, openedAt: Date.now(), page: 1, zoom: null, hasThumbnail: false, handle: null,
            });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
        }),
      bytes,
    );
    // The stored document can't be read yet: say why, not that it is gone.
    await page.goto('/#doc=seedentry2&page=1');
    await expect(page.getByText('Another Leaflet tab is holding up storage. Close other Leaflet tabs, then reload.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("That document isn't on this device anymore. Open it again.")).toHaveCount(0);
    // Opening files keeps working, unstored, without waiting again.
    for (const name of ['rotated.pdf', 'signed.pdf']) {
      await openFixture(page, name);
      // Well under the 3 s the first open waited: no second wait.
      await expect(toolbarName(page, name)).toBeVisible({ timeout: 4000 });
    }
    // Once that tab lets go, the waiting connection is used and storing works again.
    await holder.evaluate(() => (window as unknown as { held: IDBDatabase }).held.close());
    await expect.poll(() => page.evaluate(() => window.__leafletTest!.storageBusy())).toBe(false);
    await openFixture(page, 'revised.pdf');
    await expect(toolbarName(page, 'revised.pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).map((r) => r.name).sort()).toEqual(['old.pdf', 'revised.pdf']);
  });
});

test.describe('images and signatures', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
    });
  });

  type Sig = { id: string; kind: 'ink' | 'image'; aspect: number; at: number; image?: string };
  type Store = {
    putImage(hash: string, type: 'image/jpeg' | 'image/png', data: Blob): Promise<boolean>;
    getImage(hash: string): Promise<Blob | null>;
    rememberSignature(sig: object): Promise<boolean>;
    listSignatures(): Promise<Sig[]>;
    forgetSignature(id: string): Promise<void>;
    sweep(): Promise<void>;
    deleteImageIfOld(hash: string): Promise<boolean>;
  };
  const hashOf = (c: string) => c.repeat(64);

  /** The landing page with the app's database open (the hook's store opens it on first use). */
  async function ready(page: Page): Promise<void> {
    await page.goto('/');
    await expect(landingHeading(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __leafletTest?: unknown }).__leafletTest)).toBe('object');
  }

  /** Keys of one store, read straight from IndexedDB. */
  const keysOf = (page: Page, store: string) =>
    page.evaluate(
      (store) =>
        new Promise<string[]>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const keys = db.transaction(store).objectStore(store).getAllKeys();
            keys.onsuccess = () => {
              db.close();
              resolve(keys.result.map(String).sort());
            };
            keys.onerror = () => reject(keys.error);
          };
        }),
      store,
    );

  test('images are stored once by hash, and placing one again refreshes its time', async ({ page }) => {
    await ready(page);
    const result = await page.evaluate(async (hash) => {
      const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
      const first = await store.putImage(hash, 'image/png', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
      const between = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = await store.putImage(hash, 'image/png', new Blob([new Uint8Array([9, 9, 9, 9])], { type: 'image/png' }));
      const blob = await store.getImage(hash);
      const missing = await store.getImage('f'.repeat(64));
      const at = await new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('leaflet');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const get = request.result.transaction('images').objectStore('images').get(hash);
          get.onsuccess = () => {
            request.result.close();
            resolve(get.result.at);
          };
        };
      });
      return { first, second, bytes: blob ? [...new Uint8Array(await blob.arrayBuffer())] : null, type: blob?.type, missing, laterAt: at > between };
    }, hashOf('a'));
    expect(result).toEqual({ first: true, second: true, bytes: [1, 2, 3], type: 'image/png', missing: null, laterAt: true });
  });

  test('at most three signatures are remembered', async ({ page }) => {
    await ready(page);
    const listed = await page.evaluate(async () => {
      const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
      for (const id of ['a', 'b', 'c', 'd']) {
        await store.rememberSignature({ id, kind: 'ink', strokes: [{ points: [[0.5, 0.5, 0.5]] }], aspect: 3 });
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return (await store.listSignatures()).map((s) => s.id);
    });
    expect(listed).toEqual(['d', 'c', 'b']);
    await page.reload();
    await ready(page);
    const after = await page.evaluate(async () => {
      const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
      await store.forgetSignature('c');
      return (await store.listSignatures()).map((s) => s.id);
    });
    expect(after).toEqual(['d', 'b']);
  });

  test('signatures survive Clear all', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
    await page.getByRole('button', { name: 'Back to start' }).click();
    await page.evaluate(async () => {
      const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
      await store.putImage('b'.repeat(64), 'image/png', new Blob([new Uint8Array([1])], { type: 'image/png' }));
      await store.rememberSignature({ id: 'keep', kind: 'image', image: 'b'.repeat(64), aspect: 2 });
    });
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect.poll(async () => (await storedRecents(page)).length).toBe(0);
    const listed = await page.evaluate(async () => {
      const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
      return (await store.listSignatures()).map((s) => s.id);
    });
    expect(listed).toEqual(['keep']);
  });

  test('the sweep keeps images in use', async ({ page }) => {
    await ready(page);
    const [inEdits, inStash, inSignature, unused, fresh, replaced] = [hashOf('1'), hashOf('2'), hashOf('3'), hashOf('4'), hashOf('5'), hashOf('6')];
    await page.evaluate(
      async ({ hashes, edits }) => {
        const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
        for (const hash of hashes.slice(0, 4).concat(hashes[5])) await store.putImage(hash, 'image/png', new Blob([new Uint8Array([1])], { type: 'image/png' }));
        await store.rememberSignature({ id: 'sig', kind: 'image', image: hashes[2], aspect: 2 });
        // Two minutes later, so the pictures are old enough to be swept; the edits and the stash
        // are written then, so they are recent (the sweep leaves those alone, whatever has a row or not).
        const now = Date.now;
        Date.now = () => now() + 120_000;
        // A picture stored just now and used by nothing yet (about to be placed) is not swept either.
        await store.putImage(hashes[4], 'image/png', new Blob([new Uint8Array([1])], { type: 'image/png' }));
        // An old picture placed again just now: its time is refreshed, so it stays too.
        await store.putImage(hashes[5], 'image/png', new Blob([new Uint8Array([1])], { type: 'image/png' }));
        const item = { page: 0, x: 0, y: 0, width: 50, height: 50, rotation: 0, signature: false };
        const row = { v: 2, dirty: true, at: Date.now(), objects: [{ id: 'i1', type: 'image', image: hashes[0], ...item }] };
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('edits', 'readwrite');
            tx.objectStore('edits').put(row, edits);
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        });
        const stash = { v: 2, dirty: true, at: Date.now(), objects: [{ id: 'i2', type: 'image', image: hashes[1], ...item }] };
        localStorage.setItem('leaflet.edits.stashed', JSON.stringify(stash));
      },
      { hashes: [inEdits, inStash, inSignature, unused, fresh, replaced], edits: 'editsdoc' },
    );
    await page.evaluate(() => (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store.sweep());
    expect(await keysOf(page, 'images')).toEqual([inEdits, inStash, inSignature, fresh, replaced].sort());
  });

  test('the sweep does not delete a picture placed again after it chose it', async ({ page }) => {
    await ready(page);
    const [again, still] = [hashOf('7'), hashOf('8')];
    const result = await page.evaluate(
      async ({ again, still }) => {
        const store = (window as unknown as { __leafletTest: { store: Store } }).__leafletTest.store;
        const blob = () => new Blob([new Uint8Array([1])], { type: 'image/png' });
        // Both pictures were stored two minutes ago (old enough to sweep).
        const now = Date.now;
        Date.now = () => now() - 120_000;
        await store.putImage(again, 'image/png', blob());
        await store.putImage(still, 'image/png', blob());
        Date.now = now;
        // Another tab places one again after the sweep chose both: the delete must look again.
        await store.putImage(again, 'image/png', blob());
        Date.now = () => now() + 1;
        return { again: await store.deleteImageIfOld(again), still: await store.deleteImageIfOld(still) };
      },
      { again, still },
    );
    expect(result).toEqual({ again: false, still: true });
    expect(await keysOf(page, 'images')).toEqual([again]);
  });

  test('a database from version 2 upgrades', async ({ page }) => {
    // A document stored by an earlier Leaflet: raw version 2 database, written before the app loads.
    await page.goto('/favicon.svg');
    const bytes = [...readFileSync(fileURLToPath(new URL('../fixtures/out/plain.pdf', import.meta.url)))];
    await page.evaluate(
      (bytes) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('leaflet', 2);
          request.onupgradeneeded = () => {
            const db = request.result;
            const recents = db.createObjectStore('recents', { keyPath: 'id' });
            recents.createIndex('sha256', 'sha256');
            recents.createIndex('savedSha256', 'savedSha256');
            db.createObjectStore('thumbnails');
            db.createObjectStore('files');
            db.createObjectStore('edits');
          };
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction(['recents', 'files', 'edits'], 'readwrite');
            const data = new Uint8Array(bytes);
            tx.objectStore('files').put({ at: 0, data: data.buffer }, 'seedv2entry');
            tx.objectStore('recents').put({
              v: 2, id: 'seedv2entry', name: 'older.pdf', size: data.byteLength, sha256: 'feed', locked: false, pageCount: 1,
              openedAt: Date.now(), page: 1, zoom: null, hasThumbnail: false, savedSha256: null, savedSize: null, handle: null,
            });
            tx.objectStore('edits').put(
              {
                v: 2, dirty: true, at: Date.now(),
                objects: [{ id: 'old1', type: 'text', page: 0, x: 72, y: 72, width: null, text: 'from version two', color: '#2A1E17',
                  style: { font: 'arimo', size: 12, bold: false, italic: false, underline: false, align: 'left' } }],
              },
              'seedv2entry',
            );
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      bytes,
    );
    await page.goto('/');
    await page.getByRole('button', { name: /^older\.pdf Opened/ }).click();
    await expect(toolbarName(page, 'older.pdf')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __leafletTest: { objects(): { text?: string }[] } }).__leafletTest.objects().map((o) => o.text)))
      .toEqual(['from version two']);
    expect(await keysOf(page, 'images')).toEqual([]);
    expect(await keysOf(page, 'signatures')).toEqual([]);
  });
});
