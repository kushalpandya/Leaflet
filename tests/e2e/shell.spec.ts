// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';

test('shows the empty state and source link', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Open a PDF to start editing' })).toBeVisible();
  await expect(page.getByText('Your file stays on this device. Leaflet never uploads anything.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  const src = page.getByRole('link', { name: 'Source code' });
  await expect(src).toHaveAttribute('href', 'https://github.com/kushalpandya/Leaflet');
});
