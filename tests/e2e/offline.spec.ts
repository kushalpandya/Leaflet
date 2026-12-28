// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from '@playwright/test';
import { openFixture } from './helpers';

test.use({ serviceWorkers: 'allow' });
test.skip(({ browserName }) => browserName !== 'chromium', "Playwright's service worker support is Chromium-only");

/**
 * Precaches this version, then installs a "newer" one waiting behind it: "Update available". Playwright
 * can't route a service worker's own script, so the same worker is registered under another URL,
 * which the browser installs as an update (Workbox sees an external one).
 */
async function waitingUpdate(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByText('Ready to work offline')).toBeVisible({ timeout: 30_000 });
  // A returning visit, as when an update arrives: the page starts under the service worker.
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await page.evaluate(() => navigator.serviceWorker.register('./sw.js?next'));
  await expect(page.getByText('Update available')).toBeVisible({ timeout: 30_000 });
}

/** Places a text box on page 1 and types `text`. */
async function addText(page: Page, text: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  await page.mouse.click(rect.x + 80, rect.y + 80);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

test('Reload on an update keeps unsaved edits', async ({ page }) => {
  test.setTimeout(90_000);
  await waitingUpdate(page);
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await addText(page, 'kept through the update');
  const reload = page.getByRole('button', { name: 'Reload' });
  await expect(reload).toBeEnabled();
  // One press is enough: the page reloads into the new version, and the box comes back.
  await Promise.all([page.waitForEvent('load', { timeout: 30_000 }), reload.click()]);
  await expect(page.getByText('kept through the update')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Update available')).toHaveCount(0);
});

test("Reload on an update waits for a save when edits can't be kept", async ({ page }) => {
  test.setTimeout(90_000);
  await waitingUpdate(page);
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await addText(page, 'only in this tab');
  await expect(page.getByText('Update available. Save your document to reload without losing changes.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeDisabled();
});

test('Reload says so when storing the edits takes too long, and can be pressed again', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const w = window as unknown as { __leafletTestHooks: boolean; __leafletUpdateTimeoutMs: number };
    w.__leafletTestHooks = true;
    w.__leafletUpdateTimeoutMs = 1500;
  });
  await waitingUpdate(page);
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await addText(page, 'kept through a slow update');
  // Writes of the edits now hang until the test lets them go: each read keeps its transaction open.
  await page.evaluate(() => {
    const w = window as unknown as { __hang: boolean };
    w.__hang = true;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      const request = get.apply(this, args);
      if (this.name !== 'edits' || !w.__hang) return request;
      const store = this;
      Object.defineProperty(request, 'onsuccess', {
        configurable: true,
        set(handler: (this: IDBRequest, event: Event) => void) {
          request.addEventListener('success', function wait(event) {
            if (!w.__hang) {
              request.removeEventListener('success', wait);
              handler.call(request, event);
              return;
            }
            store.count().addEventListener('success', () => request.dispatchEvent(new Event('success')));
          });
        },
      });
      return request;
    };
  });
  // A change the edits' throttle holds back: Reload has a write to wait for.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Redo' }).click();
  const reload = page.getByRole('button', { name: 'Reload' });
  await reload.click();
  await expect(page.getByText('Your changes are taking a while to store on this device. Try Reload again, or save the document first.')).toBeVisible({
    timeout: 5000,
  });
  await expect(reload).toBeEnabled();
  // Storage answers again: pressing Reload retries and goes through.
  await page.evaluate(() => ((window as unknown as { __hang: boolean }).__hang = false));
  await Promise.all([page.waitForEvent('load', { timeout: 30_000 }), reload.click()]);
  await expect(page.getByText('kept through a slow update')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Update available')).toHaveCount(0);
  await expect(page.getByText('Your changes are taking a while', { exact: false })).toHaveCount(0);
});

test('works offline after the first visit', async ({ page, context }) => {
  test.setTimeout(60_000); // the first visit downloads and precaches the 10 MB engine
  await page.goto('/');
  await expect(page.getByText('Ready to work offline')).toBeVisible({ timeout: 30_000 });
  await context.setOffline(true);
  await page.reload();
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The bundled fonts are precached too: one loads with FontFace while offline.
  const loaded = await page.evaluate(async () => {
    const face = new FontFace('offline-check', `url("${new URL('fonts/caveat/bold.ttf', document.baseURI).href}")`);
    return (await face.load()).status;
  });
  expect(loaded).toBe('loaded');
});
