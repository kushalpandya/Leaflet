// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { captureSaves, currentAddress, openFixture, storedEdits, storedRecentIds } from './helpers';

type Page = import('@playwright/test').Page;

// Edits written by a newer Leaflet: a level this version can't edit, a type it doesn't know and a
// top-level key it never wrote. This version shows what it knows, read-only, and never writes over them.
const known = { id: 'k1', type: 'text', page: 0, x: 72, y: 72, width: null, text: 'known box', style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false }, color: '#2A1E17' };
const unknown = { id: 'u1', type: 'sticker', page: 0, x: 100, y: 100, emoji: 'leaf' };
const newer = { v: 2, objects: [known, unknown], dirty: true, at: 5000, needs: 99, layers: [{ name: 'future' }] };

const noticeText = 'These changes were made in a newer version of Leaflet, so they open read-only here. Update Leaflet, or open it where you made them, to keep editing.';
const toolbarName = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByText(name);
const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });
type Hooks = { objects(): { id: string }[]; dirty(): boolean; unsafeToLeave(): boolean };
const hooks = (page: Page) => ({
  ids: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.objects().map((o) => o.id)),
  dirty: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.dirty()),
  unsafeToLeave: () => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.unsafeToLeave()),
});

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

async function seedRow(page: Page, id: string, row: unknown): Promise<void> {
  await page.evaluate(
    ({ id, row }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('leaflet');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction('edits', 'readwrite');
          tx.objectStore('edits').put(row, id);
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { id, row },
  );
}

/** Reopens the document in a fresh load and expects it to be shown read-only for being from a newer version. */
async function reopenNewer(page: Page, id: string, load: number): Promise<void> {
  await page.goto(`/?load=${load}#doc=${id}&page=1`);
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect(page.getByText(noticeText)).toBeVisible();
}

async function expectReadOnlyAndNotSavable(page: Page): Promise<void> {
  // The other read-only notice, and the way to take the document over, are not offered.
  await expect(page.getByText('This document is open for editing in another tab.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit here instead' })).toHaveCount(0);
  await expect(textTool(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveAttribute('aria-disabled', 'true');
  // What this version knows shows; what it doesn't is left out of view (and out of reach of an edit).
  expect(await hooks(page).ids()).toEqual(['k1']);
  expect(await hooks(page).dirty()).toBe(false);
  expect(await hooks(page).unsafeToLeave()).toBe(false);
  // Save does nothing: no file is written.
  // Forced: Playwright never clicks an aria-disabled button on its own.
  await page.getByRole('button', { name: 'Save', exact: true }).click({ force: true });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length)).toBe(0);
  // The editing shortcuts do nothing either.
  await page.keyboard.press('t');
  await expect(textTool(page)).not.toHaveAttribute('aria-pressed', 'true');
}

test('edits from a newer version open read-only and are never written over', async ({ page }) => {
  const id = await storedDocument(page);
  await seedRow(page, id, newer);
  await reopenNewer(page, id, 1);
  await expectReadOnlyAndNotSavable(page);
  expect((await storedEdits(page))[id]).toEqual(newer);

  // Leaving the document flushes everything this tab holds: the stored row still isn't touched.
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(500);
  expect((await storedEdits(page))[id]).toEqual(newer);

  // Opening it again from the list gives the same.
  await page.getByRole('region', { name: 'Continue where you left off' }).getByRole('button', { name: /^plain\.pdf/ }).click();
  await expect(page.getByText(noticeText)).toBeVisible();
  await page.waitForTimeout(500);
  expect((await storedEdits(page))[id]).toEqual(newer);
});

test('a stash from a newer version is moved into storage as it is', async ({ page }) => {
  const id = await storedDocument(page);
  await page.evaluate(({ id, stash }) => localStorage.setItem(`leaflet.edits.${id}`, JSON.stringify(stash)), { id, stash: newer });
  await reopenNewer(page, id, 1);
  await expectReadOnlyAndNotSavable(page);
  // Every key it held (its level, the one this version doesn't know) is kept, and the stash goes.
  await expect.poll(async () => (await storedEdits(page))[id]).toEqual(newer);
  await expect.poll(() => page.evaluate((id) => localStorage.getItem(`leaflet.edits.${id}`), id)).toBeNull();
});

test('edits of this version are unaffected: the document is editable', async ({ page }) => {
  const id = await storedDocument(page);
  await seedRow(page, id, { v: 2, objects: [known], dirty: true, at: 5000, restored: [], fields: [] });
  await page.goto(`/?load=1#doc=${id}&page=1`);
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect.poll(() => hooks(page).ids()).toEqual(['k1']);
  await expect(page.getByText(noticeText)).toHaveCount(0);
  await expect(textTool(page)).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
});
