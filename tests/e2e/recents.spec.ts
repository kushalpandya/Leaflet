// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { currentAddress, openFixture, scrollToPage } from './helpers';

type Page = import('@playwright/test').Page;

const landingHeading = (page: Page) => page.getByRole('heading', { level: 1 });
const toolbarName = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByText(name);

/**
 * The stored entries, read straight from IndexedDB. Only call once the app has opened the database:
 * opening it first from here would create it without its stores.
 */
async function storedRecents(page: Page): Promise<{ id: string; name: string; locked: boolean; pageCount: number | null; page: number }[]> {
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
            resolve(all.result.map(({ id, name, locked, pageCount, page }) => ({ id, name, locked, pageCount, page })));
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
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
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
  const percent = page.locator('output');
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  const wide = await percent.textContent();
  await page.waitForTimeout(600);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(percent).not.toHaveText(wide!);
  // A zoom the user chose is kept.
  await page.getByRole('button', { name: 'Zoom in' }).click();
  const chosen = await percent.textContent();
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(percent).toHaveText(chosen!);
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
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('recents', { create: true });
        try {
          await dir.getFileHandle('orphan');
          return true;
        } catch {
          return false;
        }
      }),
    )
    .toBe(false);
});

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
    await expect.poll(async () => (await storedRecents(page)).length).toBe(1);
    await page.waitForTimeout(600);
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
    await page.waitForTimeout(300);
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
    expect(await storedRecents(page)).toEqual([]);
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
