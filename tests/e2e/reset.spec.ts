// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import type { FormValue, PageObject } from '../../src/engine/types';
import { captureSaves, currentAddress, openFixture, savedBytes, storedEdits, storedRecentIds } from './helpers';

// Reset to original: the bar's button, its dialog, and what it goes back to. Reading the model goes through
// the test-only hook; every action is the UI.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

type Hooks = { objects(): PageObject[]; fields(): FormValue[]; dirty(): boolean; canReset(): boolean; settled(): Promise<void> };
const hook = <K extends keyof Hooks>(page: Page, name: K): Promise<Awaited<ReturnType<Hooks[K]>>> =>
  page.evaluate((name) => (window as unknown as { __leafletTest: Record<string, () => unknown> }).__leafletTest[name](), name) as Promise<
    Awaited<ReturnType<Hooks[K]>>
  >;
const objects = (page: Page) => hook(page, 'objects');
const texts = async (page: Page) => (await objects(page)).map((o) => ('text' in o ? o.text : o.type));
const fieldValues = async (page: Page) => Object.fromEntries((await hook(page, 'fields')).map((f) => [f.name, f.value]));
const settled = (page: Page) => hook(page, 'settled');
const dirty = (page: Page) => hook(page, 'dirty');

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
const noTab = (info: TestInfo) => !!info.project.use.isMobile || info.project.name === 'ipad';

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const resetButton = (page: Page) => bar(page).getByRole('button', { name: 'Reset to original', exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Reset to original?' });
const undoButton = (page: Page) => bar(page).getByRole('button', { name: 'Undo', exact: true });
const redoButton = (page: Page) => bar(page).getByRole('button', { name: 'Redo', exact: true });
const textTool = (page: Page) => bar(page).getByRole('button', { name: 'Text', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Text box' });
const control = (page: Page, name: string) => page.locator(`[data-field="${name}"] [data-form-field]`).first();

async function openDoc(page: Page, name: string): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Clicks (taps on touch devices) view-space point `at` on page 0. */
async function clickPage(page: Page, at: { x: number; y: number }, info: TestInfo): Promise<void> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const x = rect.x + at.x * scale;
  const y = rect.y + at.y * scale;
  if (isTouch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/** Places a box with the Text tool at `at` and types `text`; with `end`, typing ends and the box stays selected. */
async function addBox(page: Page, at: { x: number; y: number }, text: string, info: TestInfo, end = true): Promise<void> {
  await textTool(page).click();
  await clickPage(page, at, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(editor(page)).toHaveText(text);
  if (end) {
    await page.keyboard.press('Escape');
    await expect(editor(page)).toHaveCount(0);
  }
}

/** Presses the bar's Reset (a tap on touch projects). */
const pressReset = async (page: Page, info: TestInfo) => {
  if (isTouch(info)) await resetButton(page).tap();
  else await resetButton(page).click();
};

/** The stored edits row of the open document. */
async function storedRow(page: Page) {
  const { id } = (await currentAddress(page))!;
  await settled(page);
  return (await storedEdits(page))[id];
}

test('Reset is disabled until something changes', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const button = resetButton(page);
  await expect(button).toHaveAttribute('title', 'Reset to original');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  // Pressing it does nothing.
  await button.click({ force: true });
  await expect(dialog(page)).toHaveCount(0);
  await addBox(page, { x: 100, y: 100 }, 'hello', info);
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
});

test('Reset asks, then removes everything as one step', async ({ page }, info) => {
  await openDoc(page, 'form.pdf');
  await control(page, 'name').fill('Ada Lovelace');
  await addBox(page, { x: 450, y: 160 }, 'a note', info);
  expect(await texts(page)).toEqual(['a note']);
  expect(await fieldValues(page)).toEqual({ name: 'Ada Lovelace' });

  await pressReset(page, info);
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("Everything you've added or filled in since this document was last saved is removed.");
  await expect(d).toHaveAccessibleDescription("Everything you've added or filled in since this document was last saved is removed.");
  await expect(d.getByRole('button')).toHaveText(['Cancel', 'Reset']);
  await expect(d.getByRole('button', { name: 'Cancel' })).toBeFocused();
  for (const b of await d.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
  // Nothing has changed yet.
  expect(await texts(page)).toEqual(['a note']);

  await d.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(d).toHaveCount(0);
  expect(await objects(page)).toEqual([]);
  expect(await fieldValues(page)).toEqual({});
  await expect(control(page, 'name')).toHaveValue('Old name');
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(resetButton(page)).toBeFocused();

  // One undo brings back the box and the value together, and the document has changes again.
  await undoButton(page).click();
  expect(await texts(page)).toEqual(['a note']);
  expect(await fieldValues(page)).toEqual({ name: 'Ada Lovelace' });
  await expect(control(page, 'name')).toHaveValue('Ada Lovelace');
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');

  // Undo past the reset to before it, then redo up to it: back at the saved document, so Reset is disabled again.
  await undoButton(page).click();
  await redoButton(page).click();
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');
  await redoButton(page).click();
  expect(await objects(page)).toEqual([]);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
});

test('Cancel, Escape and the backdrop keep everything', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'keep me', info);
  const before = await objects(page);
  const d = dialog(page);

  await pressReset(page, info);
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Cancel' }).click();
  await expect(d).toHaveCount(0);
  await expect(resetButton(page)).toBeFocused();
  expect(await objects(page)).toEqual(before);

  await pressReset(page, info);
  await expect(d).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(resetButton(page)).toBeFocused();
  expect(await objects(page)).toEqual(before);

  await pressReset(page, info);
  await expect(d).toBeVisible();
  await page.mouse.click(3, 3);
  await expect(d).toHaveCount(0);
  await expect(resetButton(page)).toBeFocused();
  expect(await objects(page)).toEqual(before);
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');
});

test('keys stay in the dialog', async ({ page }, info) => {
  test.skip(noTab(info), 'no keyboard on touch devices');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'stay', info);
  await pressReset(page, info);
  const d = dialog(page);
  await expect(d.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(d.getByRole('button', { name: 'Reset', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(d.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(d.getByRole('button', { name: 'Reset', exact: true })).toBeFocused();
  // These would remove, rotate or undo the selected box if they reached the page.
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(d).toBeVisible();
  expect(await texts(page)).toEqual(['stay']);
});

test('Reset while typing takes the text in, resets, and Undo brings the box back with its text', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'half typed', info, false);
  await pressReset(page, info);
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await objects(page)).toEqual([]);
  await expect(page.locator('[data-object-id]')).toHaveCount(0);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await undoButton(page).click();
  expect(await texts(page)).toEqual(['half typed']);
  await expect(page.locator('[data-object-id]')).toHaveCount(1);
});

test('Reset goes back to the last save', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'box A', info);
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await addBox(page, { x: 100, y: 250 }, 'box B', info);
  expect(await texts(page)).toEqual(['box A', 'box B']);
  await pressReset(page, info);
  await dialog(page).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await texts(page)).toEqual(['box A']);
  await expect(page.locator('[data-object-id]')).toHaveCount(1);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
});

test('Reset clears the stored edits as saved, and a reload goes back to the last save', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'reloading onto stored edits is covered once, in Chromium');
  await openDoc(page, 'plain.pdf');
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await addBox(page, { x: 100, y: 100 }, 'box A', info);
  // A picture placed before the save and deleted after it: it exists only in the saved target.
  await bar(page).getByRole('button', { name: 'Image', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(new URL('../fixtures/out/alpha.png', import.meta.url).pathname);
  await expect(page.locator('[data-item-type="image"]')).toHaveCount(1);
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-item-type="image"]')).toHaveCount(0);
  await addBox(page, { x: 100, y: 250 }, 'box B', info);
  expect(await texts(page)).toEqual(['box A', 'box B']);

  // The stored row carries the saved document, and says an older version can't edit it.
  await expect.poll(async () => (await storedRow(page))?.saved?.objects.length).toBe(2);
  const row = (await storedRow(page))!;
  expect(row.dirty).toBe(true);
  expect(row.needs).toBe(2);

  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect.poll(() => hook(page, 'canReset')).toBe(true);
  expect(await texts(page)).toEqual(['box A', 'box B']);
  await pressReset(page, info);
  await dialog(page).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  // Back to the last save, not to what the reload showed: A and the picture, never B.
  expect((await objects(page)).map((o) => o.type)).toEqual(['text', 'image']);
  expect(await texts(page)).toEqual(['box A', 'image']);
  await expect(page.locator('[data-item-type="image"] img')).toBeVisible();
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');

  // The stored row is clean again and no longer carries a saved copy.
  await expect.poll(async () => (await storedRow(page))?.dirty).toBe(false);
  const after = (await storedRow(page))!;
  expect(after.dirty).toBe(false);
  expect('saved' in after).toBe(false);
});

/**
 * Opens a document, places box A, saves (so the entry keeps the original and its last save), places box B and
 * waits for it to be stored. Returns the document's id.
 */
async function savedWithAThenB(page: Page, info: TestInfo): Promise<string> {
  await openDoc(page, 'plain.pdf');
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await addBox(page, { x: 100, y: 100 }, 'box A', info);
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  await addBox(page, { x: 100, y: 250 }, 'box B', info);
  await expect.poll(async () => (await storedRow(page))?.dirty).toBe(true);
  expect(await texts(page)).toEqual(['box A', 'box B']);
  return (await currentAddress(page))!.id;
}

test('with no known last save (a row from an older version), Reset waits for the next clean point and never drops saved work', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'rewriting the stored row and reloading is covered once, in Chromium');
  const id = await savedWithAThenB(page, info);
  await expect.poll(async () => (await storedRow(page))?.saved?.objects.length).toBe(1);
  const url = page.url();

  // Leave the page (it stashes its edits as it goes), then rewrite the stored row as a version without `saved`
  // would have written it, with no stash left to bring `saved` back.
  await page.goto('about:blank');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.evaluate(async (id) => {
    localStorage.removeItem(`leaflet.edits.${id}`);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('leaflet');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('edits', 'readwrite');
      const store = tx.objectStore('edits');
      const get = store.get(id);
      get.onsuccess = () => {
        const { saved: _saved, needs: _needs, ...older } = get.result as Record<string, unknown>;
        store.put(older, id);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, id);
  const row = (await storedEdits(page))[id];
  expect(row.dirty).toBe(true);
  expect('saved' in row).toBe(false);
  expect('needs' in row).toBe(false);
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

  // Both boxes are back, unsaved, and the target is unknown: the record describes the original, not the last save.
  await expect.poll(async () => (await texts(page)).join()).toBe('box A,box B');
  expect(await dirty(page)).toBe(true);
  expect(await hook(page, 'canReset')).toBe(false);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await resetButton(page).click({ force: true });
  await expect(dialog(page)).toHaveCount(0);

  // The next save is a clean point, and from there Reset works, and keeps A and B.
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  await expect(resetButton(page)).toHaveAttribute('aria-disabled', 'true');
  await addBox(page, { x: 100, y: 400 }, 'box C', info);
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');
  expect(await hook(page, 'canReset')).toBe(true);
  await pressReset(page, info);
  await dialog(page).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await texts(page)).toEqual(['box A', 'box B']);
});

test('a tab that takes over keeps the last save as the target, so Reset leaves only what was saved', async ({ page, context, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'two tabs sharing a context are covered once, in Chromium');
  await savedWithAThenB(page, info);
  const other = await context.newPage();
  await other.addInitScript(() => {
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
  });
  await other.goto(page.url());
  await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
  await other.getByRole('button', { name: 'Edit here instead' }).click();
  await expect(other.getByText('This document is open for editing in another tab.')).toHaveCount(0);
  await expect.poll(async () => (await texts(other)).join()).toBe('box A,box B');
  await expect.poll(() => hook(other, 'canReset')).toBe(true);
  await resetButton(other).click();
  await dialog(other).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(other)).toHaveCount(0);
  expect(await texts(other)).toEqual(['box A']);
});

test('after an engine restart that carries the unsaved box, Reset still goes back to the last save', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'the throttle is held with a patched timer, covered once, in Chromium');
  await openDoc(page, 'plain.pdf');
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await addBox(page, { x: 100, y: 100 }, 'box A', info);
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  // Holds the 500 ms throttle of the edits' write, so box B's typing is still waiting to be stored when the
  // engine is restarted: the restart carries it in memory, with the target.
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    (window as unknown as { __realSetTimeout: typeof real }).__realSetTimeout = real;
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      ms === 500 ? 0 : real(fn, ms, ...args)) as typeof window.setTimeout;
  });
  await addBox(page, { x: 100, y: 250 }, 'box B', info);
  expect(await texts(page)).toEqual(['box A', 'box B']);

  const stalledNotice = page.getByRole('alert').filter({ hasText: "The PDF engine isn't responding" });
  await expect(async () => {
    await page.evaluate(() => (window as unknown as { __leafletTest: { stallEngine(): void } }).__leafletTest.stallEngine());
    await expect(stalledNotice).toBeVisible({ timeout: 500 });
    await page.getByRole('button', { name: 'Restart engine' }).click({ timeout: 1000 });
  }).toPass();
  await expect(stalledNotice).toHaveCount(0);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __realSetTimeout: typeof window.setTimeout };
    window.setTimeout = w.__realSetTimeout;
  });
  await expect.poll(async () => (await texts(page)).join()).toBe('box A,box B');
  expect(await dirty(page)).toBe(true);
  await expect.poll(() => hook(page, 'canReset')).toBe(true);
  await pressReset(page, info);
  await dialog(page).getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await texts(page)).toEqual(['box A']);
});

test('Reset is disabled in a tab that is read-only', async ({ page, context }, info) => {
  await openDoc(page, 'plain.pdf');
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await addBox(page, { x: 100, y: 100 }, 'mine', info);
  await expect(resetButton(page)).not.toHaveAttribute('aria-disabled', 'true');
  await expect.poll(async () => (await storedRow(page))?.dirty).toBe(true);

  const other = await context.newPage();
  await other.addInitScript(() => {
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
  });
  await other.goto(page.url());
  await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
  await expect(resetButton(other)).toHaveAttribute('aria-disabled', 'true');
  await resetButton(other).click({ force: true });
  await expect(dialog(other)).toHaveCount(0);
});
