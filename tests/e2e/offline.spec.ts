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
