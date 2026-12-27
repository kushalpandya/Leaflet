// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { openFixture } from './helpers';

test.skip(({ browserName }) => browserName !== 'chromium', "Playwright's service worker support is Chromium-only");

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
