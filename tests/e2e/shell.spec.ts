// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';

test('shows the landing page and source link', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Edit PDFs right here. They never leave your device.' }),
  ).toBeVisible();
  await expect(page.getByText('Free, private and unlimited. No uploads, no account.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  const src = page.getByRole('banner').getByRole('link', { name: 'Source code' });
  await expect(src).toHaveAttribute('href', 'https://github.com/kushalpandya/Leaflet');
});
