// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

/** Loads the app if needed, then opens a fixture through the app's file input. */
export async function openFixture(page: Page, name: string): Promise<void> {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles(OUT + name);
}

/**
 * Drags a fixture onto the app and drops it: builds a real File and DataTransfer in the page and
 * dispatches dragenter, dragover and drop on `.app`, as a browser does for a file from the desktop.
 * With `drop: false` it stops after dragenter, leaving the drag hovering. Returns whether the app
 * called preventDefault on dragover and drop: without that the browser would navigate to the file.
 */
export async function dropFixture(
  page: Page,
  name: string,
  { drop = true } = {},
): Promise<{ dragover: boolean; drop: boolean }> {
  if (page.url() === 'about:blank') await page.goto('/');
  const bytes = [...readFileSync(OUT + name)];
  return page.evaluate(
    ({ bytes, name, drop }) => {
      const file = new File([new Uint8Array(bytes)], name, { type: 'application/pdf' });
      const data = new DataTransfer();
      data.items.add(file);
      const target = document.querySelector('.app');
      if (!target) throw new Error('Missing .app element');
      const types = drop ? ['dragenter', 'dragover', 'drop'] : ['dragenter'];
      const prevented: Record<string, boolean> = {};
      for (const type of types) {
        const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data });
        target.dispatchEvent(event);
        prevented[type] = event.defaultPrevented;
      }
      return { dragover: prevented.dragover ?? false, drop: prevented.drop ?? false };
    },
    { bytes, name, drop },
  );
}

/** Ends a hovering drag started with `dropFixture(page, name, { drop: false })`. */
export async function leaveDrag(page: Page): Promise<void> {
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([], 'leaving.pdf', { type: 'application/pdf' }));
    document.querySelector('.app')?.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: data }));
  });
}
