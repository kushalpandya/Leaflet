// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { captureSaves, openFixture } from './helpers';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

// The service worker's own fetches are part of what this checks.
test.use({ serviceWorkers: 'allow' });

test('makes no third-party requests and no CSP violations', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  // On the context, so requests from the service worker are seen too, not only the page's.
  context.on('request', (r) => {
    const url = r.url();
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    if (new URL(url).origin !== origin) foreign.push(url);
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp?: string[] };
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp = [...(w.__csp ?? []), `${e.violatedDirective} ${e.blockedURI}`];
    });
  });

  const response = await page.goto('/');
  // The preview server sends the production headers from public/_headers.
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

  const save = page.getByRole('button', { name: 'Save' });
  await save.click();
  // Save is disabled while saving; enabled again once the copy has been handed over.
  await expect(save).toBeEnabled();

  expect(foreign).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([]);
});

test('placing and saving an image makes no cross-origin request', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  context.on('request', (r) => {
    const url = r.url();
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    if (new URL(url).origin !== origin) foreign.push(url);
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp?: string[] };
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp = [...(w.__csp ?? []), `${e.violatedDirective} ${e.blockedURI}`];
    });
  });
  await captureSaves(page);
  await page.goto('/');
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Image', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + 'alpha.png');
  await expect(page.locator('[data-item-type="image"] img')).toBeVisible();
  const save = page.getByRole('button', { name: 'Save' });
  await save.click();
  await expect(save).toBeEnabled();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length)).toBe(1);
  expect(foreign).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([]);
});
