// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { captureSaves, currentAddress, openFixture, storedEdits, storedRecentIds } from './helpers';

type Page = import('@playwright/test').Page;

// Stored edits that can't be read (a transaction error, a closed or busy database) are never taken for
// "no edits": the document shows read-only, nothing is written over them, and Try again reads them.
const box = (id: string, text: string) => ({
  id,
  type: 'text',
  page: 0,
  x: 72,
  y: 72,
  width: null,
  text,
  style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
  color: '#2A1E17',
});
const row = { v: 2, objects: [box('k1', 'stored box')], dirty: true, at: 5000, restored: [], fields: [] };
const stash = { v: 2, objects: [box('k2', 'stash box')], dirty: true, at: 9000, restored: [], fields: [] };

const noticeText = "Your earlier changes to this document couldn't be read from this browser's storage, so it's shown read-only to keep them safe.";
const toolbarName = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByText(name);
const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });
type Hooks = { objects(): { id: string }[]; dirty(): boolean; unsafeToLeave(): boolean; editsUnreadable(): boolean };
const hooks = (page: Page) => ({
  ids: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.objects().map((o) => o.id)),
  dirty: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.dirty()),
  unsafeToLeave: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.unsafeToLeave()),
  unreadable: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.editsUnreadable()),
});

/** While `sessionStorage.failEdits` is "1", every read of the `edits` store fails, as a busy database's would. */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      if (this.name === 'edits' && this.transaction?.mode === 'readonly' && sessionStorage.getItem('failEdits') === '1') {
        throw new DOMException('Stubbed failure', 'UnknownError');
      }
      return get.apply(this, args);
    };
  });
});

const setFailing = (page: Page, failing: boolean) =>
  page.evaluate((failing) => (failing ? sessionStorage.setItem('failEdits', '1') : sessionStorage.removeItem('failEdits')), failing);

/** Opens plain.pdf, waits until its entry is stored, and goes back to the landing page. */
async function storedDocument(page: Page): Promise<string> {
  await captureSaves(page);
  await openFixture(page, 'plain.pdf');
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  const id = (await currentAddress(page))!.id;
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  return id;
}

async function seedRow(page: Page, id: string, value: unknown): Promise<void> {
  await page.evaluate(
    ({ id, value }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('leaflet');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction('edits', 'readwrite');
          tx.objectStore('edits').put(value, id);
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { id, value },
  );
}

const stashOf = (page: Page, id: string) => page.evaluate((id) => localStorage.getItem(`leaflet.edits.${id}`), id);

test('stored edits that cannot be read: read-only, nothing written, Try again shows them editable', async ({ page }) => {
  const id = await storedDocument(page);
  await seedRow(page, id, row);
  await page.evaluate(({ id, stash }) => localStorage.setItem(`leaflet.edits.${id}`, JSON.stringify(stash)), { id, stash });
  const stashJson = JSON.stringify(stash);
  await setFailing(page, true);

  await page.goto(`/?load=1#doc=${id}&page=1`);
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect(page.getByText(noticeText)).toBeVisible();
  // Not the other tab's read-only notice, and no takeover: the edits aren't theirs to take.
  await expect(page.getByText('This document is open for editing in another tab.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit here instead' })).toHaveCount(0);
  expect(await hooks(page).unreadable()).toBe(true);
  // None of the unread edits, row or stash, is shown.
  expect(await hooks(page).ids()).toEqual([]);
  await expect(textTool(page)).toHaveAttribute('aria-disabled', 'true');
  expect(await hooks(page).dirty()).toBe(false);
  expect(await hooks(page).unsafeToLeave()).toBe(false);

  // Trying to type changes nothing, and nothing is written: the row and the stash are as they were.
  await page.keyboard.press('t');
  await expect(textTool(page)).not.toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-page="0"]').click({ position: { x: 150, y: 150 } });
  await page.keyboard.type('hello');
  await page.waitForTimeout(800);
  expect(await hooks(page).ids()).toEqual([]);
  expect((await storedEdits(page))[id]).toEqual(row);
  expect(await stashOf(page, id)).toBe(stashJson);

  // Leaving the document flushes everything this tab holds: still nothing is written.
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(800);
  expect((await storedEdits(page))[id]).toEqual(row);
  expect(await stashOf(page, id)).toBe(stashJson);

  // Opening it again from the list, with storage still failing, gives the same.
  await page.getByRole('region', { name: 'Continue where you left off' }).getByRole('button', { name: /^plain\.pdf/ }).click();
  await expect(page.getByText(noticeText)).toBeVisible();

  // Try again while the read still fails: still read-only.
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect(page.getByText(noticeText)).toBeVisible();
  expect((await storedEdits(page))[id]).toEqual(row);

  // The failure passes: Try again reads the edits (the newer stash wins) and the document is editable.
  await setFailing(page, false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(noticeText)).toHaveCount(0);
  await expect.poll(() => hooks(page).ids()).toEqual(['k2']);
  expect(await hooks(page).unreadable()).toBe(false);
  await expect(textTool(page)).not.toHaveAttribute('aria-disabled', 'true');
  expect(await hooks(page).dirty()).toBe(true);
  expect(await currentAddress(page)).toEqual({ id, page: 1 });
});

test('a failed read at open without a stash is not "no edits" either', async ({ page }) => {
  const id = await storedDocument(page);
  await seedRow(page, id, row);
  await setFailing(page, true);
  await page.goto(`/?load=1#doc=${id}&page=1`);
  await expect(page.getByText(noticeText)).toBeVisible();
  await page.waitForTimeout(800);
  expect((await storedEdits(page))[id]).toEqual(row);
  await setFailing(page, false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => hooks(page).ids()).toEqual(['k1']);
  await expect(page.getByText(noticeText)).toHaveCount(0);
});
