// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import type { TextObject } from '../../src/engine/types';
import { layoutText } from '../../src/text/layout';
import { captureSaves, openBytes, openFixture, savedBytes, scrollToPage, storedRecentIds } from './helpers';

test.beforeEach(async ({ page }) => {
  await captureSaves(page);
});

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): TextObject[] } }).__leafletTest.objects());
const dirty = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: { dirty(): boolean } }).__leafletTest.dirty());

const boxes = (page: Page) => page.locator('[data-object-id]');
const editor = (page: Page) => page.getByRole('textbox', { name: 'Text box' });
const rendered = (page: Page) => expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();

/** Places a box with the Text tool at view-space `at` on page `index` and types `text` into it. */
async function addBox(page: Page, at: { x: number; y: number }, text: string, info: TestInfo, index = 0): Promise<void> {
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  if (index > 0) await scrollToPage(page, index + 1);
  await expect(page.locator(`[data-page="${index}"][data-rendered="true"]`)).toBeVisible();
  const rect = (await page.locator(`[data-page="${index}"]`).boundingBox())!;
  const scale = Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
  const x = rect.x + at.x * scale;
  const y = rect.y + at.y * scale;
  if (info.project.use.hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(editor(page)).toHaveText(text);
}

/** The text of every page of a saved file, as extracted. */
function textOf(bytes: Uint8Array): string {
  const doc = new PDFDocument(bytes);
  let out = '';
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      const stext = page.toStructuredText('preserve-whitespace');
      try {
        stext.walk({ onChar: (c) => (out += c) });
      } finally {
        stext.destroy();
        page.destroy();
      }
    }
  } finally {
    doc.destroy();
  }
  return out;
}

const count = (text: string, part: string) => text.split(part).length - 1;
/** Within half a point (closeTo passes when the difference is under 10^-precision / 2). */
const near = (n: number) => expect.closeTo(n, 0);

/** A browser with nothing stored, set up like the project's own. */
async function freshPage(browser: import('@playwright/test').Browser, info: TestInfo): Promise<Page> {
  const { defaultBrowserType: _, ...options } = info.project.use;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await captureSaves(page);
  return page;
}

async function savedFileReopens(page: Page, browser: import('@playwright/test').Browser, info: TestInfo, fixture: string): Promise<void> {
  await openFixture(page, fixture);
  await rendered(page);
  await addBox(page, { x: 100, y: 100 }, 'Fresh one', info);
  await page.keyboard.press('Escape');
  await addBox(page, { x: 100, y: 300 }, 'Fresh two', info);
  await page.getByRole('toolbar', { name: 'Text format' }).getByRole('button', { name: 'Underline' }).click();
  await page.keyboard.press('Escape');
  const before = await objects(page);
  expect(before).toHaveLength(2);
  expect(before.find((o) => o.text === 'Fresh two')?.style.underline).toBe(true);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await rendered(other);
    await expect(boxes(other)).toHaveCount(2);
    const after = await objects(other);
    for (const was of before) {
      const now = after.find((o) => o.text === was.text);
      expect(now, was.text).toBeDefined();
      expect(now).toMatchObject({ page: was.page, color: was.color, style: was.style, x: near(was.x), y: near(was.y) });
      expect(now!.width).toBe(was.width);
    }
    expect(await dirty(other)).toBe(false);

    // Editing a restored box and saving draws it once, with the other box untouched.
    await boxes(other).filter({ hasText: 'Fresh one' }).focus();
    await other.keyboard.press('Enter');
    await expect(editor(other)).toBeFocused();
    const mac = /Mac/.test(await other.evaluate(() => navigator.platform));
    await other.keyboard.press(mac ? 'Meta+ArrowRight' : 'End');
    await other.keyboard.type(' edited');
    await expect(editor(other)).toHaveText('Fresh one edited');
    await other.keyboard.press('Escape');
    const text = textOf(await savedBytes(other));
    expect(count(text, 'Fresh one edited')).toBe(1);
    expect(count(text, 'Fresh one')).toBe(1);
    expect(count(text, 'Fresh two')).toBe(1);
  } finally {
    await other.context().close();
  }
}

test('a saved file reopens with live boxes in a fresh browser', async ({ page, browser }, info) => {
  await savedFileReopens(page, browser, info, 'plain.pdf');
});

test('a rotated page restores where it was', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'chromium', 'engine-independent; record.test.ts and the all-browser reopen test above cover it');
  await savedFileReopens(page, browser, info, 'rotated.pdf');
});

test('stored unsaved edits win over the record', async ({ page, browser }, info) => {
  await openFixture(page, 'plain.pdf');
  await rendered(page);
  await addBox(page, { x: 100, y: 100 }, 'Fresh one', info);
  await page.keyboard.press('Escape');
  await addBox(page, { x: 100, y: 300 }, 'Fresh two', info);
  await page.keyboard.press('Escape');
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await rendered(other);
    await expect(boxes(other)).toHaveCount(2);
    // Stored first, so the reload finds the document.
    await expect.poll(async () => (await storedRecentIds(other)).length).toBe(1);
    await boxes(other).filter({ hasText: 'Fresh two' }).focus();
    await other.keyboard.press('Delete');
    await expect(boxes(other)).toHaveCount(1);
    await other.reload();
    await rendered(other);
    // The stored edits, not the record: one box, and the deleted one is not drawn on the page.
    await expect(boxes(other)).toHaveCount(1);
    await expect(boxes(other).first()).toContainText('Fresh one');
    expect(await objects(other)).toHaveLength(1);
    const text = textOf(await savedBytes(other));
    expect(count(text, 'Fresh one')).toBe(1);
    expect(count(text, 'Fresh two')).toBe(0);
  } finally {
    await other.context().close();
  }
});

/** Picks a font family from the format row's font menu. */
async function chooseFont(page: Page, name: string): Promise<void> {
  const row = page.getByRole('toolbar', { name: 'Text format' });
  await row.getByRole('button', { name: /^Font/ }).click();
  await page.getByRole('listbox', { name: 'Font' }).getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Font' })).toHaveCount(0);
}

/**
 * Drags the right resize handle of the box being typed in on page `index` to `target` points
 * from its left edge, so its text wraps at a fixed width.
 */
async function fixWidth(page: Page, index: number, target: number): Promise<void> {
  const handle = page.locator(`[data-page="${index}"] [data-handle="right"]`);
  const h = (await handle.boundingBox())!;
  const scale = Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
  const [obj] = (await objects(page)).filter((o) => o.page === index).slice(-1);
  const fromX = h.x + h.width / 2;
  const y = h.y + h.height / 2;
  const grown = layoutText(obj.text, obj.style, null).width;
  await page.mouse.move(fromX, y);
  await page.mouse.down();
  await page.mouse.move(fromX - (grown - target) * scale, y, { steps: 8 });
  await page.mouse.up();
}

/**
 * Boxes on every page of `fixture` in `pages`: one with a fixed width (non-touch only, it needs a
 * drag) and one in Lora holding Greek, which Lora lacks, so the saved file draws it in a fallback
 * font. Reopened from the saved file in a fresh browser, every object matches to half a point.
 */
async function geometryReopens(page: Page, browser: import('@playwright/test').Browser, info: TestInfo, fixture: string, pages: number[], at: { wrap: { x: number; y: number }; greek: { x: number; y: number } }): Promise<void> {
  await openFixture(page, fixture);
  await rendered(page);
  for (const index of pages) {
    await addBox(page, at.wrap, `Boxes wrap alike on page ${index + 1}`, info, index);
    // New boxes take the last styled box's style (Lora, from the previous page's Greek box): wrap in Arimo.
    await chooseFont(page, 'Arimo');
    if (!info.project.use.hasTouch) await fixWidth(page, index, 90);
    await page.keyboard.press('Escape');
    await addBox(page, at.greek, `Ελληνικά ${index + 1}`, info, index);
    await chooseFont(page, 'Lora');
    await page.keyboard.press('Escape');
  }
  const before = await objects(page);
  expect(before).toHaveLength(pages.length * 2);
  if (!info.project.use.hasTouch) expect(before.filter((o) => o.width !== null)).toHaveLength(pages.length);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await rendered(other);
    await expect.poll(async () => (await objects(other)).length).toBe(before.length);
    const after = await objects(other);
    for (const was of before) {
      const now = after.find((o) => o.text === was.text);
      expect(now, was.text).toBeDefined();
      expect(now).toMatchObject({
        page: was.page,
        color: was.color,
        style: was.style,
        x: near(was.x),
        y: near(was.y),
        width: was.width === null ? null : near(was.width),
      });
    }
    expect(await dirty(other)).toBe(false);
    // Saving again draws each box once.
    const text = textOf(await savedBytes(other));
    for (const was of before) expect(count(text, was.text.replace(/\s+/g, ' ').split(' ')[0]), was.text).toBe(pages.length);
  } finally {
    await other.context().close();
  }
}

test('boxes on two pages with fixed widths and fallback fonts reopen alike', async ({ page, browser }, info) => {
  await geometryReopens(page, browser, info, 'plain.pdf', [0, 1], { wrap: { x: 60, y: 120 }, greek: { x: 60, y: 300 } });
});

test('boxes on a page whose box does not start at the origin reopen alike', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'chromium', 'engine-independent; record.test.ts and the all-browser reopen test above cover it');
  await geometryReopens(page, browser, info, 'offset.pdf', [0], { wrap: { x: 20, y: 40 }, greek: { x: 20, y: 160 } });
});

/** A file Leaflet saved with one box, then encrypted with password `pw`, so a record sits in a locked file. */
async function lockedWithBox(page: Page, info: TestInfo): Promise<Uint8Array> {
  await openFixture(page, 'plain.pdf');
  await rendered(page);
  await addBox(page, { x: 100, y: 100 }, 'Locked box', info);
  await page.keyboard.press('Escape');
  const doc = new PDFDocument(await savedBytes(page));
  try {
    const buf = doc.saveToBuffer('encrypt=aes-256,user-password=pw,owner-password=pw');
    try {
      return buf.asUint8Array().slice();
    } finally {
      buf.destroy();
    }
  } finally {
    doc.destroy();
  }
}

async function unlock(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('pw');
  await dialog.getByRole('button', { name: 'Open' }).click();
}

const storedNames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('leaflet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('recents').objectStore('recents').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            open.result.close();
            resolve((all.result as { name: string }[]).map((r) => r.name));
          };
        };
      }),
  );

test('a password file with a record opens with the box live once, saves unlocked and reloads', async ({ page, browser }, info) => {
  const locked = await lockedWithBox(page, info);
  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'locked.pdf', locked);
    await unlock(other);
    await rendered(other);
    await expect.poll(async () => (await objects(other)).length).toBe(1);
    expect(await dirty(other)).toBe(false);
    await expect(boxes(other)).toHaveCount(1);

    // Saving writes an unlocked copy with the box drawn once.
    const text = textOf(await savedBytes(other));
    expect(count(text, 'Locked box')).toBe(1);
    await expect.poll(() => storedNames(other)).toEqual(['locked (unlocked).pdf']);

    // The entry is now the unlocked original plus its edits: no password, and the box is still live.
    await other.reload();
    await rendered(other);
    await expect(other.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await objects(other)).map((o) => o.text)).toEqual(['Locked box']);
    await expect(boxes(other)).toHaveCount(1);
    expect(count(textOf(await savedBytes(other)), 'Locked box')).toBe(1);
  } finally {
    await other.context().close();
  }
});

test('cancelling the password while the saved boxes are being restored shows nothing', async ({ page, browser }, info) => {
  const locked = await lockedWithBox(page, info);
  const other = await freshPage(browser, info);
  try {
    // Hold the engine's restore request, so Cancel can land between unlocking and its answer.
    await other.addInitScript(() => {
      const held: (() => void)[] = [];
      (window as unknown as { __held: (() => void)[] }).__held = held;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
        if ((args[0] as { op?: string } | null)?.op === 'restore') {
          held.push(() => (post as (...a: unknown[]) => void).apply(this, args));
          return;
        }
        (post as (...a: unknown[]) => void).apply(this, args);
      } as typeof Worker.prototype.postMessage;
    });
    await openBytes(other, 'locked.pdf', locked);
    const dialog = other.getByRole('dialog', { name: 'This PDF is password protected' });
    await dialog.getByLabel('Password').fill('pw');
    await dialog.getByRole('button', { name: 'Open' }).click();
    await expect.poll(() => other.evaluate(() => (window as unknown as { __held: unknown[] }).__held.length)).toBe(1);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await other.evaluate(() => (window as unknown as { __held: (() => void)[] }).__held.forEach((release) => release()));
    await other.waitForTimeout(500);
    // Back on the landing page: no document, no error.
    await expect(other.getByRole('toolbar', { name: 'Document toolbar' })).toHaveCount(0);
    await expect(other.getByRole('alert')).toHaveCount(0);
    await expect(other.locator('input.file-input')).toBeAttached();
  } finally {
    await other.context().close();
  }
});
