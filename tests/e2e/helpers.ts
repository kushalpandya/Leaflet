// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

/** Loads the app if needed, then opens a fixture through the app's file input. */
export async function openFixture(page: Page, name: string): Promise<void> {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.locator('input.file-input').setInputFiles(OUT + name);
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

/**
 * Makes saves capturable on every engine (call before the page loads): the downloaded Blob is kept
 * instead of clicked and the share sheet isn't offered. Also turns on the test hooks that read the
 * edit model (`window.__leafletTest`).
 */
export async function captureSaves(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
    const saved: Blob[] = [];
    (window as unknown as { __saved: Blob[] }).__saved = saved;
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      if (blob instanceof Blob && blob.type === 'application/pdf') saved.push(blob);
      return createObjectURL(blob);
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.download) return;
      click.call(this);
    };
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
  });
}

/** Presses Save and returns the saved file's bytes (needs captureSaves). */
export async function savedBytes(page: Page): Promise<Uint8Array> {
  const count = await page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length)).toBe(count + 1);
  const bytes = await page.evaluate(async () => {
    const saved = (window as unknown as { __saved: Blob[] }).__saved;
    return [...new Uint8Array(await saved[saved.length - 1].arrayBuffer())];
  });
  return new Uint8Array(bytes);
}

/** Loads the app if needed, then opens `bytes` as a file called `name` through the app's file input. */
export async function openBytes(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.locator('input.file-input').setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

/** The document address in the current URL's fragment, or null on the landing page. */
export async function currentAddress(page: Page): Promise<{ id: string; page: number } | null> {
  const match = /#doc=([a-km-np-z2-9]{10})(?:&page=(\d+))?$/.exec(page.url());
  return match ? { id: match[1], page: Number(match[2] ?? 1) } : null;
}

/** Scrolls the viewer so the page with 1-based number `n` is the topmost one on screen. */
export async function scrollToPage(page: Page, n: number): Promise<void> {
  const target = page.locator(`[data-page="${n - 1}"]`);
  await target.waitFor({ state: 'attached' });
  await target.evaluate((el) => {
    const viewer = el.closest<HTMLElement>('[role="region"]');
    if (!viewer) throw new Error('Missing viewer');
    viewer.scrollTop = (el as HTMLElement).offsetTop - 4;
  });
}
