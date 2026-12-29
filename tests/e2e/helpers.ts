// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page } from '@playwright/test';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

/**
 * Asserts that no ancestor of the pop-up clips its overflow. Safari clips a fixed pop-up to a fixed
 * ancestor that scrolls (the format and options bars), which Playwright's WebKit neither paints nor
 * hit-tests, so the cause is what is checked.
 */
export async function expectUnclipped(popup: Locator): Promise<void> {
  const clippers = await popup.evaluate((el) => {
    const out: string[] = [];
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') out.push(a.className || a.tagName);
    }
    return out;
  });
  expect(clippers).toEqual([]);
}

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
 * Makes saves capturable on every engine (call before the page loads): the downloaded file is kept
 * instead of clicked and the share sheet isn't offered. Also turns on the test hooks that read the
 * edit model (`window.__leafletTest`).
 *
 * `window.__saved` holds the files a save wrote (a `File`, as `saveFile` makes); any other
 * `application/pdf` Blob, such as the Save preview's, goes to `window.__previewed`. Automated browsers
 * don't preview unless asked: `preview` sets `window.__leafletSavePreview` (`true` forces the dialog,
 * `'detect'` decides as a real browser would, which needs the browser's PDF viewer).
 */
export async function captureSaves(page: Page, options: { preview?: boolean | 'detect' } = {}): Promise<void> {
  await page.addInitScript((preview) => {
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
    if (preview !== undefined) (window as unknown as { __leafletSavePreview: boolean | 'detect' }).__leafletSavePreview = preview;
    const saved: Blob[] = [];
    const previewed: Blob[] = [];
    (window as unknown as { __saved: Blob[] }).__saved = saved;
    (window as unknown as { __previewed: Blob[] }).__previewed = previewed;
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      if (blob instanceof Blob && blob.type === 'application/pdf') {
        (blob instanceof File ? saved : previewed).push(blob);
      }
      return createObjectURL(blob);
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (this.download) return;
      click.call(this);
    };
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
  }, options.preview);
}

/**
 * For `test.use(...)` in specs that show the Save preview. Playwright turns Firefox's own PDF viewer
 * (pdf.js) off, so there is nothing to show the preview in. It is not on for every spec: with it on,
 * a real download of a PDF opens in a new tab instead of firing Playwright's `download` event
 * (save.spec.ts and recents.spec.ts wait for it). Other browsers ignore the pref.
 */
export const firefoxPdfViewer = { launchOptions: { firefoxUserPrefs: { 'pdfjs.disabled': false } } };

/** The Save preview dialog. */
export function previewDialog(page: Page): Locator {
  return page.locator('dialog.save-preview');
}

/** Presses Download in the Save preview and returns the file it saved (needs captureSaves). */
export async function downloadFromPreview(page: Page): Promise<Uint8Array> {
  const count = await page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length);
  await previewDialog(page).getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length)).toBe(count + 1);
  const bytes = await page.evaluate(async () => {
    const saved = (window as unknown as { __saved: Blob[] }).__saved;
    return [...new Uint8Array(await saved[saved.length - 1].arrayBuffer())];
  });
  return new Uint8Array(bytes);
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

/** A row of Leaflet's `edits` store: what a document's unsaved boxes and form values are stored as. */
export type StoredEdits = {
  objects: { id: string; text?: string }[];
  fields?: { name: string; value: string }[];
  dirty: boolean;
  at: number;
  /** The document as last saved, kept while the edits are unsaved (Reset to original goes back to it). */
  saved?: { objects: unknown[]; fields?: unknown[] };
  /** The lowest edits level that can edit the row without losing anything. */
  needs?: number;
};

/**
 * What is stored in one IndexedDB store of Leaflet's database, read from the page: the keys for
 * `recents`, key to row for `edits` (the `recents` rows hold file handles, which can't be returned).
 * Gives nothing while the app hasn't made the database or the store yet, and never creates either, so
 * it is safe to poll from the first moment.
 */
async function readStore(page: Page, store: 'recents' | 'edits'): Promise<Record<string, unknown>> {
  return page.evaluate(async (store) => {
    if (!(await indexedDB.databases()).some((d) => d.name === 'leaflet')) return {};
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('leaflet');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      if (!db.objectStoreNames.contains(store)) return {};
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const objectStore = db.transaction(store).objectStore(store);
        const keys = objectStore.getAllKeys();
        const values = objectStore.getAll();
        values.onerror = () => reject(values.error);
        values.onsuccess = () =>
          resolve(Object.fromEntries(keys.result.map((key, i) => [String(key), store === 'edits' ? values.result[i] : true])));
      });
    } finally {
      db.close();
    }
  }, store);
}

/** The ids of the stored recent documents: for waiting until the open document's entry is stored. */
export async function storedRecentIds(page: Page): Promise<string[]> {
  return Object.keys(await readStore(page, 'recents'));
}

/** The stored edits by document id: for waiting until an edit is written before a reload or a second tab. */
export async function storedEdits(page: Page): Promise<Record<string, StoredEdits>> {
  return (await readStore(page, 'edits')) as Record<string, StoredEdits>;
}

/** An item of the zoom menu: a step, Fit width, or one of the presets. */
export type ZoomItem = 'Zoom in' | 'Zoom out' | 'Fit width' | '50%' | '75%' | '100%' | '125%' | '150%' | '200%';

/** The zoom menu's button (its name is `Zoom, <n>%`). */
export const zoomButton = (page: Page): Locator => page.getByRole('button', { name: /^Zoom, \d+%$/ });

/** The zoom level the button shows, in percent. */
export async function zoomPercent(page: Page): Promise<number> {
  return Number.parseInt(((await zoomButton(page).getAttribute('aria-label')) ?? '').replace(/\D/g, ''), 10);
}

/**
 * Picks an item of the zoom menu: opens it, clicks the item, then closes the menu if it is still open
 * (Zoom in and Zoom out keep it open).
 */
export async function zoomBy(page: Page, item: ZoomItem): Promise<void> {
  const button = zoomButton(page);
  await button.click();
  const menu = page.getByRole('menu', { name: 'Zoom' });
  const role = item.endsWith('%') ? 'menuitemradio' : 'menuitem';
  await menu.getByRole(role, { name: item, exact: true }).click();
  if (await menu.isVisible()) await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}
