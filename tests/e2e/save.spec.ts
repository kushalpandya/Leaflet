// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { openPdf } from '../../src/engine/document';
import { openFixture } from './helpers';

test('Save appears, enabled, once a document is ready', async ({ page }) => {
  await page.goto('/');
  const save = page.getByRole('button', { name: 'Save' });
  // The landing page has no toolbar, so nothing to save yet.
  await expect(save).toHaveCount(0);
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(save).toBeEnabled();
});

test.describe('downloads', () => {
  test.skip(
    ({ browserName }) => browserName === 'webkit',
    'WebKit downloads are flaky in Playwright; save strategies are covered by unit tests',
  );

  test('saves an unlocked copy of a password PDF', async ({ page }) => {
    await openFixture(page, 'user-password.pdf');
    const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
    await dialog.getByLabel('Password').fill('open1');
    await dialog.getByRole('button', { name: 'Open' }).click();
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('user-password (unlocked).pdf');
    const bytes = await fs.readFile(await download.path());
    const { doc, outcome } = openPdf(new Uint8Array(bytes));
    try {
      expect(outcome.status).toBe('ok'); // Node-side MuPDF, no password needed
    } finally {
      doc?.destroy();
    }
  });

  test('saves a signed PDF as a new copy', async ({ page }) => {
    await openFixture(page, 'signed.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('signed (copy).pdf');
  });

  test('saves a plain PDF under its own name', async ({ page }) => {
    await openFixture(page, 'plain.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('plain.pdf');
    const bytes = await fs.readFile(await download.path());
    const { doc, outcome } = openPdf(new Uint8Array(bytes));
    try {
      expect(outcome.status === 'ok' && outcome.info.pageCount).toBe(2);
    } finally {
      doc?.destroy();
    }
  });
});
