// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

/** Loads the app if needed, then opens a fixture through the app's file input. */
export async function openFixture(page: Page, name: string): Promise<void> {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles(OUT + name);
}
