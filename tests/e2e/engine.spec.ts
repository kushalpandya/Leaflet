// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { captureSaves, currentAddress, openFixture, scrollToPage } from './helpers';

type Page = import('@playwright/test').Page;

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

// An engine that stops answering is only ever reported (never restarted by itself); Restart opens the
// document again and keeps whatever could be kept. A real hung worker can't be made on demand, so
// `__leafletTest.stallEngine()` marks the engine stalled.
type Hooks = {
  objects(): { id: string; type: string; text?: string; image?: string }[];
  dirty(): boolean;
  unsafeToLeave(): boolean;
  stallEngine(): void;
};
const objects = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.objects());
const dirty = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.dirty());
const unsafe = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.unsafeToLeave());
const stall = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.stallEngine());

const toolbarName = (page: Page, name: string) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByText(name);
const stalledNotice = (page: Page) => page.getByRole('alert').filter({ hasText: "The PDF engine isn't responding. You can keep waiting, or restart it." });
const restart = (page: Page) => page.getByRole('button', { name: 'Restart engine' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
});

// A render still in flight when the stall is simulated can answer and clear it (as a real reply would),
// taking the notice away under the click, so the stall is made again until Restart is pressed.
async function stallAndRestart(page: Page): Promise<void> {
  await expect(async () => {
    await stall(page);
    await expect(stalledNotice(page)).toBeVisible({ timeout: 500 });
    await restart(page).click({ timeout: 1000 });
  }).toPass();
}

async function addText(page: Page, text: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  const target = page.locator('[data-page="0"]');
  const scale = Number(await target.locator('[data-scale]').getAttribute('data-scale'));
  const rect = (await target.boundingBox())!;
  await page.mouse.click(rect.x + 72 * scale, rect.y + 72 * scale);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await expect(box).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
}

test('a stored document reopens on the same page with its box, and not dirty unless it was', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await expect(toolbarName(page, 'large.pdf')).toBeVisible();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await scrollToPage(page, 4);
  await expect(page).toHaveURL(/&page=4$/);
  // Nothing says it is stuck while the engine answers.
  await expect(stalledNotice(page)).toHaveCount(0);

  await stallAndRestart(page);
  await expect(stalledNotice(page)).toHaveCount(0);
  await expect(toolbarName(page, 'large.pdf')).toBeVisible();
  await expect(page.locator('[data-page="3"][data-rendered="true"]')).toBeInViewport();
  expect((await currentAddress(page))?.page).toBe(4);
  expect(await dirty(page)).toBe(false);

  // With a box (unsaved), a restart keeps it, still unsaved.
  await scrollToPage(page, 1);
  await addText(page, 'kept through a restart');
  expect(await dirty(page)).toBe(true);
  await stallAndRestart(page);
  await expect(stalledNotice(page)).toHaveCount(0);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['kept through a restart']);
  expect(await dirty(page)).toBe(true);
  expect(await unsafe(page)).toBe(false);
});

test('a password document keeps its unsaved box and picture, still unsaved, without asking for the password again', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await addText(page, 'secret box');
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Image', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + 'alpha.png');
  await expect.poll(async () => (await objects(page)).length).toBe(2);
  const before = await objects(page);
  expect(await dirty(page)).toBe(true);
  expect(await unsafe(page)).toBe(true);

  await stallAndRestart(page);
  await expect(stalledNotice(page)).toHaveCount(0);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await objects(page)).length).toBe(2);
  expect(await objects(page)).toEqual(before);
  expect(await dirty(page)).toBe(true);
  expect(await unsafe(page)).toBe(true);
  // The picture is shown, not a placeholder for one that is nowhere.
  await expect(page.locator('[data-item-type="image"] img')).toBeVisible();
  await expect(page.getByText('Image not found on this device')).toHaveCount(0);
});

test('a stall while a file is opening offers a restart on the landing page, and Restart opens it', async ({ page }) => {
  // The first open request never reaches the worker, as if the engine hung inside it.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    let held = false;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      if (!held && (message as { op?: string } | null)?.op === 'open') {
        held = true;
        return;
      }
      return (post as (...args: unknown[]) => void).call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
  await page.goto('/');
  await openFixture(page, 'plain.pdf');
  await expect(page.getByRole('status').filter({ hasText: 'Opening PDF' })).toBeAttached();
  // The engine exists once the open has been sent; keep marking it until the notice shows.
  await expect(async () => {
    await stall(page);
    await expect(stalledNotice(page)).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' })).toHaveCount(0);
  await restart(page).click();
  await expect(toolbarName(page, 'plain.pdf')).toBeVisible();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(stalledNotice(page)).toHaveCount(0);
});

test('a document that was never remembered asks before it is given up, then shows the engine error', async ({ page }) => {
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
  await expect(page).not.toHaveURL(/#doc=/);
  await addText(page, 'only in memory');
  await stall(page);
  await expect(stalledNotice(page)).toBeVisible();

  // Declined: nothing happens.
  const messages: string[] = [];
  page.once('dialog', (dialog) => {
    messages.push(dialog.message());
    void dialog.dismiss();
  });
  await restart(page).click();
  await expect.poll(() => messages).toEqual([
    "Restarting the engine closes this document, and changes that couldn't be kept on this device will be lost. Restart anyway?",
  ]);
  await expect(stalledNotice(page)).toBeVisible();
  expect(await objects(page)).toHaveLength(1);

  page.once('dialog', (dialog) => void dialog.accept());
  await restart(page).click();
  await expect(page.getByText("Leaflet's PDF engine stopped. Open the file again.")).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

/** Holds back the worker messages of `op` whose 1-based position among them is in `which`, as if the engine hung inside them. */
async function holdMessages(page: Page, op: string, which: number[]): Promise<void> {
  await page.addInitScript(
    ({ op, which }) => {
      const post = Worker.prototype.postMessage;
      let seen = 0;
      Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
        if ((message as { op?: string } | null)?.op === op && which.includes(++seen)) return;
        return (post as (...args: unknown[]) => void).call(this, message, ...rest);
      } as typeof Worker.prototype.postMessage;
    },
    { op, which },
  );
}

test('a second restart, while the reopen is stuck too, still keeps the unsaved box of a password document', async ({ page }) => {
  // The 1st open is the file's own; the 2nd is the first restart's reopen, which hangs as well.
  await holdMessages(page, 'open', [2]);
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await addText(page, 'survives two restarts');
  const before = await objects(page);

  await stall(page);
  await restart(page).click();
  // Stuck again while loading: the landing page offers the restart.
  await expect(page.getByRole('toolbar', { name: 'Document toolbar' })).toHaveCount(0);
  await expect(async () => {
    await stall(page);
    await expect(stalledNotice(page)).toBeVisible({ timeout: 500 });
  }).toPass();
  await restart(page).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  expect(await objects(page)).toEqual(before);
  expect(await dirty(page)).toBe(true);
});

test('a stall while the password is being checked shows the notice inside the dialog, and Restart asks again', async ({ page }) => {
  await holdMessages(page, 'unlock', [1]);
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await stall(page);
  await expect(dialog.getByRole('alert').filter({ hasText: "The PDF engine isn't responding" })).toBeVisible();
  await dialog.getByRole('button', { name: 'Restart engine' }).click();
  // The password that was being checked was never confirmed, so it is asked for again.
  await expect(stalledNotice(page)).toHaveCount(0);
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});
