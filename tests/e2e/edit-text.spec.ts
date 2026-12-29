// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import { openPdf } from '../../src/engine/document';
import type { PageObject, PageRuns, TextObject, TextRun } from '../../src/engine/types';
import { captureSaves, openFixture, savedBytes, zoomButton } from './helpers';

// Edit text: click a line of the page's own text and change it in place. edit.pdf's page 1 has an amount column
// right aligned at 500 pt (`1,250.00`, `980.50`, `12.75`), a decimal pair (`3.5` over `14.25`), `Total due` and more, in
// embedded fonts that hold only the characters the page draws. The model and the runs are read through the test hooks
// (positions in points); every change goes through the UI. The saved file is read in Node.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

type Hooks = { objects(): PageObject[]; runs(index: number): PageRuns | null };
const objects = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.objects());
const edits = async (page: Page) => (await objects(page)).filter((o): o is TextObject => o.type === 'text' && o.source !== undefined);

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const editButton = (page: Page) => topBar(page).getByRole('button', { name: 'Edit text', exact: true });
const undoButton = (page: Page) => topBar(page).getByRole('button', { name: 'Undo', exact: true });
const redoButton = (page: Page) => topBar(page).getByRole('button', { name: 'Redo', exact: true });
const lines = (page: Page) => page.locator('[data-edited]');
const masks = (page: Page) => page.locator('[data-edit-mask]');
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Edited text format' });

async function openDoc(page: Page, name = 'edit.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function scaleOf(page: Page): Promise<number> {
  return Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
}

async function screenPoint(page: Page, at: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Arms Edit text with its button and waits for the page's runs. Returns them. */
async function arm(page: Page, { double = false } = {}): Promise<TextRun[]> {
  if (double) await editButton(page).dblclick();
  else await editButton(page).click();
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0) !== null)).toBe(true);
  return (await page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0)))!.runs;
}

/** Clicks (taps on touch devices) the run's right end, so the caret lands after its last character. */
async function clickEnd(page: Page, run: TextRun, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, { x: run.x + run.width - 0.5, y: run.baseline - run.size * 0.3 });
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** How many documents the browser has stored (recent documents), read from IndexedDB. */
const storedDocuments = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('leaflet');
        open.onerror = () => resolve(0);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('recents')) {
            db.close();
            resolve(0);
            return;
          }
          const count = db.transaction('recents').objectStore('recents').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => {
            db.close();
            resolve(0);
          };
        };
      }),
  );

/** Clicks (taps on touch devices) a view-space point of page 1. */
async function clickPoint(page: Page, at: { x: number; y: number }, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, at);
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

const runText = (runs: TextRun[], text: string): TextRun => {
  const run = runs.find((r) => r.text === text);
  if (!run) throw new Error(`no run ${text}`);
  return run;
};

/** Picks `text`'s run and leaves the caret at its end, typing. */
async function pick(page: Page, text: string, info: TestInfo): Promise<TextRun> {
  const runs = await arm(page);
  const run = runText(runs, text);
  await clickEnd(page, run, info);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
  return run;
}

test('Edit text picks a line, shows it in the page font over a mask and keeps the right edge', async ({ page }, info) => {
  await openDoc(page);
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'false');
  const run = await pick(page, '1,250.00', info);
  // The tool stays armed after a pick, so the next line is one click away.
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(lines(page)).toHaveCount(1);
  await expect(masks(page)).toHaveCount(1);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(8);

  const before = (await lines(page).boundingBox())!;
  const scale = await scaleOf(page);
  // Backspace over `50.00`, then type `75.00`: the amount changes without changing width.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('75.00');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('1,275.00');
  const same = (await lines(page).boundingBox())!;
  expect(Math.abs(same.x + same.width - (before.x + before.width))).toBeLessThan(1.5);
  expect(before.width / scale).toBeGreaterThan(run.width - 1);

  // Three more characters widen it to the left: the right edge stays where it was.
  await page.keyboard.type('000');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('1,275.00000');
  const wider = (await lines(page).boundingBox())!;
  expect(wider.width).toBeGreaterThan(before.width + 10);
  expect(Math.abs(wider.x + wider.width - (before.x + before.width))).toBeLessThan(1.5);
  const o = (await edits(page))[0];
  expect(o.width).toBeNull();
  expect(o.x).toBeLessThan(run.x);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(11);
});

test('one Undo takes the whole edit back, Redo returns it', async ({ page }, info) => {
  await openDoc(page);
  await expect(undoButton(page)).toHaveAttribute('aria-disabled', 'true');
  await pick(page, '1,250.00', info);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('75.00');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('1,275.00');
  await undoButton(page).click();
  await expect.poll(async () => (await edits(page)).length).toBe(0);
  await expect(masks(page)).toHaveCount(0);
  await expect(undoButton(page)).toHaveAttribute('aria-disabled', 'true');
  await expect(redoButton(page)).toHaveAttribute('aria-disabled', 'false');
  await redoButton(page).click();
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('1,275.00');
  await expect(masks(page)).toHaveCount(1);
});

test('picking a line and leaving it as it was leaves no edit and no step', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '980.50', info);
  await expect(lines(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(lines(page)).toHaveCount(0);
  await expect(masks(page)).toHaveCount(0);
  expect(await edits(page)).toHaveLength(0);
  await expect(undoButton(page)).toHaveAttribute('aria-disabled', 'true');
});

test('a line emptied is kept: it deletes the original text', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await edits(page)).length).toBe(1);
  expect((await edits(page))[0].text).toBe('');
  await expect(masks(page)).toHaveCount(1);
  // Its outline stays at the original's size so it can be found and restored.
  const box = (await lines(page).boundingBox())!;
  expect(box.width).toBeGreaterThan(10);
  // Save: the old text is gone and nothing replaces it.
  const doc = new PDFDocument(await savedBytes(page));
  const text = doc.loadPage(0).toStructuredText('preserve-whitespace').asText();
  expect(text).not.toContain('980.50');
  expect(text).toContain('1,250.00');
});

test('an edit survives a reload', async ({ page }, info) => {
  await openDoc(page);
  // The document's entry is stored, so the reload finds it.
  await expect.poll(() => storedDocuments(page)).toBe(1);
  await pick(page, '980.50', info);
  await page.keyboard.type('1');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('980.501');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(masks(page)).toHaveCount(1);
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('980.501');
  // The page's own font again, from the stored line.
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(7);
});

test('save writes the new text and not the old, and the neighbours stay', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '1,250.00', info);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('75.00');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('1,275.00');
  const bytes = await savedBytes(page);
  const doc = new PDFDocument(bytes);
  const text = doc.loadPage(0).toStructuredText('preserve-whitespace').asText();
  expect(text).toContain('1,275.00');
  expect(text).not.toContain('1,250.00');
  expect(text).toContain('980.50');
  expect(text).toContain('Total due');
  // The saved file opens again as ordinary text: it can be picked and edited once more.
  const opened = openPdf(bytes);
  expect(opened.outcome.status).toBe('ok');
});

test('a character the page font lacks is borrowed alone and named in the bar, with no notice', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '980.50', info);
  const note = bar(page).locator('[data-font-note]');
  await expect(note).toHaveCount(0);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(6);
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(0);
  const pageTop = (await page.locator('[data-page="0"]').boundingBox())!.y;
  await page.keyboard.type('Q');
  await expect(note).toBeVisible();
  await expect(note).toHaveText(/^\S+/);
  await expect(note).toHaveAttribute('title', /^This PDF doesn't have \u201cQ\u201d, so that letter uses \S+(?: \S+)*\.$/);
  // The page's own letters stay; only the Q is borrowed.
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(6);
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(1);
  await expect(lines(page).locator('svg.glyphs text')).toHaveText('Q');
  // Nothing above the page: it stays where it was.
  await expect(page.getByRole('status').filter({ hasText: /font/ })).toHaveCount(0);
  expect((await page.locator('[data-page="0"]').boundingBox())!.y).toBe(pageTop);
  // Taking it out brings the page's font back and the note goes.
  await page.keyboard.press('Backspace');
  await expect(note).toHaveCount(0);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(6);
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(0);
});

test('a Type 3 line is shown in its own letters', async ({ page }, info) => {
  await openDoc(page, 'type3.pdf');
  await pick(page, 'Hello world', info);
  await expect(lines(page)).toHaveCount(1);
  // Ten letters across the face's two parts; the space has no outline.
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(10);
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(0);
  await expect(bar(page).locator('[data-font-note]')).toHaveCount(0);
});

test('a letter the face lacks is borrowed alone and named in the bar', async ({ page }, info) => {
  await openDoc(page, 'type3.pdf');
  await pick(page, 'Hello world', info);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(10);
  const note = bar(page).locator('[data-font-note]');
  await page.keyboard.type('Z');
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(1);
  await expect(lines(page).locator('svg.glyphs text')).toHaveText('Z');
  await expect(lines(page).locator('svg.glyphs path')).toHaveCount(10);
  await expect(note).toBeVisible();
  await expect(note).toHaveAttribute('title', "This PDF doesn't have \u201cZ\u201d, so that letter uses Inter.");
  await page.keyboard.press('Backspace');
  await expect(lines(page).locator('svg.glyphs text')).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await expect(lines(page).locator('svg.glyphs path')).toHaveCount(10);
});

test('saving a Type 3 edit writes the new words in the face', async ({ page }, info) => {
  await openDoc(page, 'type3.pdf');
  await pick(page, 'Hello world', info);
  await expect.poll(() => lines(page).locator('svg.glyphs path').count()).toBe(10);
  for (let i = 0; i < 'Hello world'.length; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('Held Zero');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('Held Zero');
  const bytes = await savedBytes(page);
  const doc = new PDFDocument(bytes);
  const pdfPage = doc.loadPage(0);
  const text = pdfPage.toStructuredText('preserve-whitespace').asText();
  expect(text).toContain('Held Zero');
  expect(text).not.toContain('Hello world');
  expect(text).toContain('Bold');
  const fonts = pdfPage.getObject().get('Resources').get('Font');
  const found: { name: string; subtype: string; base: string }[] = [];
  fonts.forEach((value: { resolve(): { get(key: string): { asName(): string; isName(): boolean } } }, key: string | number) => {
    const font = value.resolve();
    const subtype = font.get('Subtype');
    const base = font.get('BaseFont');
    found.push({ name: String(key), subtype: subtype.isName() ? subtype.asName() : '', base: base.isName() ? base.asName() : '' });
  });
  expect(found.some((f) => f.name.startsWith('LeafletE') && f.subtype === 'Type3')).toBe(true);
  expect(found.some((f) => f.base.includes('Inter'))).toBe(true);
});

test('Restore original removes the edit from the format bar', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.type('9');
  await page.keyboard.press('Escape');
  await expect(lines(page)).toHaveCount(1);
  // Only the controls that keep the original's look: size and colour, and Restore original.
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByRole('spinbutton', { name: 'Size' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: 'Text colour' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: /^Font/ })).toHaveCount(0);
  await expect(bar(page).getByRole('button', { name: 'Bold' })).toHaveCount(0);
  await expect(bar(page).getByRole('button', { name: 'Align left' })).toHaveCount(0);
  await bar(page).getByRole('button', { name: 'Restore original text' }).click();
  await expect(lines(page)).toHaveCount(0);
  await expect(masks(page)).toHaveCount(0);
  expect(await edits(page)).toHaveLength(0);
  await expect(bar(page)).toHaveCount(0);
});

test('a size change keeps the baseline and the right edge', async ({ page }, info) => {
  await openDoc(page);
  const run = await pick(page, '980.50', info);
  await bar(page).getByRole('button', { name: 'Larger' }).click();
  await expect.poll(async () => (await edits(page))[0]?.style.size).toBe(13);
  const o = (await edits(page))[0];
  expect(o.x).toBeLessThan(run.x);
  // y moves up by ascent * 1 pt: the baseline stays.
  expect(o.y + o.source!.ascent * 13).toBeCloseTo(run.baseline, 1);
});

test('a line that grows into a neighbour is outlined and described', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '3.5', info);
  await expect(lines(page)).not.toHaveAttribute('data-overlap', '');
  const size = bar(page).getByRole('spinbutton', { name: 'Size' });
  await size.fill('72');
  await expect.poll(async () => (await edits(page))[0]?.style.size).toBe(72);
  await expect(lines(page)).toHaveAttribute('data-overlap', '');
  // The outline says it on the line itself; there is no notice above the page.
  await expect(page.getByText('Some edited text now overlaps other text on the page.')).toHaveCount(0);
  // The outline is described to assistive technology.
  await expect(lines(page)).toHaveAccessibleDescription('Overlaps other text on the page');
  // Back at its own size the outline and its description go.
  await size.fill('12');
  await expect.poll(async () => (await edits(page))[0]?.style.size).toBe(12);
  await expect(lines(page)).not.toHaveAttribute('data-overlap', '');
  await expect(lines(page)).not.toHaveAttribute('aria-describedby', /.*/);
});

test('a decimal line keeps its point where it was', async ({ page }, info) => {
  await openDoc(page);
  const run = await pick(page, '3.5', info);
  expect(run.anchor).toBe('decimal');
  const before = (await edits(page))[0].x;
  // Two more digits before the point, none after: the point stays, the line grows to the left.
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('12');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('123.5');
  const after = (await edits(page))[0].x;
  expect(after).toBeLessThan(before);
  // The point's x: the width of the text before it, in the amount's font (digit 0.556 em at 12 pt).
  expect(before + 0.556 * 12).toBeCloseTo(after + 0.556 * 12 * 3, 0);
});

test('Enter ends typing in an edited line', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a hardware keyboard');
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toHaveCount(0);
  expect((await edits(page))[0].text).toBe('980.501');
});

test('E arms Edit text and picks a line', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a hardware keyboard');
  await openDoc(page);
  await page.keyboard.press('e');
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('e');
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0) !== null)).toBe(true);
  const runs = (await page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.runs(0)))!.runs;
  await clickEnd(page, runText(runs, 'Total due'), info);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
});

test('a click on no run does nothing and keeps the tool, and one click on the button keeps it after a pick', async ({ page }, info) => {
  await openDoc(page);
  const runs = await arm(page);
  const p = await screenPoint(page, { x: 300, y: 700 });
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
  expect(await edits(page)).toHaveLength(0);
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  await clickEnd(page, runText(runs, 'Total due'), info);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  // A click outside any line (the margin beside this one, on screen) ends typing and leaves Edit text armed; the button
  // or Escape disarms it.
  const total = runText(runs, 'Total due');
  const away = await screenPoint(page, { x: 4, y: total.baseline - 3 });
  if (isTouch(info)) await page.touchscreen.tap(away.x, away.y);
  else await page.mouse.click(away.x, away.y);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toHaveCount(0);
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('the run under the mouse is outlined', async ({ page }, info) => {
  test.skip(isTouch(info), 'a finger has no hover');
  await openDoc(page);
  const runs = await arm(page);
  const run = runText(runs, 'Total due');
  const p = await screenPoint(page, { x: run.x + 5, y: run.baseline - 3 });
  await page.mouse.move(p.x, p.y);
  await expect(page.locator('.run-hover')).toHaveCount(1);
  await expect(page.locator('[data-page="0"] .layer')).toHaveClass(/overrun/);
  const away = await screenPoint(page, { x: 300, y: 700 });
  await page.mouse.move(away.x, away.y);
  await expect(page.locator('.run-hover')).toHaveCount(0);
});

test('the outline follows the page under a still mouse when the viewer scrolls and when it zooms', async ({ page }, info) => {
  test.skip(isTouch(info), 'a finger has no hover');
  await openDoc(page);
  const runs = await arm(page);
  const run = runText(runs, 'Total due');
  const mouse = await screenPoint(page, { x: run.x + 5, y: run.baseline - 3 });
  await page.mouse.move(mouse.x, mouse.y);
  const hover = page.locator('.run-hover');
  await expect(hover).toHaveCount(1);

  // The run under the mouse, worked out from the runs at the page's present place and zoom.
  const expected = async () => {
    const origin = await screenPoint(page, { x: 0, y: 0 });
    const scale = await scaleOf(page);
    const x = (mouse.x - origin.x) / scale;
    const y = (mouse.y - origin.y) / scale;
    return runs.some((r) => x >= r.box[0] - 1 && x <= r.box[2] + 1 && y >= r.box[1] - 1 && y <= r.box[3] + 1);
  };
  const follows = async () => {
    const shown = (await hover.count()) === 1;
    if (shown !== (await expected())) return false;
    if (!shown) return true;
    const b = (await hover.boundingBox())!;
    return mouse.x >= b.x - 1.5 && mouse.x <= b.x + b.width + 1.5 && mouse.y >= b.y - 1.5 && mouse.y <= b.y + b.height + 1.5;
  };

  const viewer = page.getByRole('region', { name: 'Document pages' });
  // Scrolled far enough that the run is well clear of the mouse, then back: no mouse move in between.
  await viewer.evaluate((el) => (el.scrollTop += 150));
  await expect.poll(follows).toBe(true);
  expect(await expected()).toBe(false);
  await expect(hover).toHaveCount(0);
  await viewer.evaluate((el) => (el.scrollTop -= 150));
  await expect.poll(follows).toBe(true);
  await expect(hover).toHaveCount(1);

  // Zooming moves the run under the still mouse: the outline is the run that is there now (or none).
  const before = (await hover.boundingBox())!;
  // By keyboard: a click would move the mouse to the button. ArrowDown opens the menu on Zoom in; one more reaches Zoom out.
  const zoom = async (item: 'Zoom in' | 'Zoom out') => {
    await zoomButton(page).focus();
    await page.keyboard.press('ArrowDown');
    if (item === 'Zoom out') await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
  };
  await zoom('Zoom in');
  await expect.poll(follows).toBe(true);
  const after = (await hover.count()) === 1 ? await hover.boundingBox() : null;
  expect(after === null || Math.abs(after.width - before.width) > 1).toBe(true);
  await zoom('Zoom out');
  await expect.poll(follows).toBe(true);
});

test('a signed or certified PDF shows the signed notice', async ({ page }) => {
  await openDoc(page, 'signed-certified.pdf');
  await expect(page.getByText(/This PDF is digitally signed/)).toBeVisible();
});

test('a PDF that restricts editing opens with no password, and an edit saves without the restrictions', async ({ page }, info) => {
  await openFixture(page, 'owner-restricted.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(/restricts editing/)).toBeVisible();
  const runs = await arm(page);
  const run = runText(runs, 'Leaflet fixture page 1');
  await clickEnd(page, run, info);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
  await page.keyboard.type(' edited');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('Leaflet fixture page 1 edited');
  const bytes = await savedBytes(page);
  const opened = openPdf(bytes);
  expect(opened.outcome.status).toBe('ok');
  if (opened.outcome.status !== 'ok') return;
  expect(opened.outcome.info.restricted).toBe(false);
  expect(opened.outcome.info.pages).toHaveLength(2);
  const text = opened.doc!.loadPage(0).toStructuredText('preserve-whitespace').asText();
  expect(text).toContain('Leaflet fixture page 1 edited');
});

test('arming Edit text ends typing in a text box and keeps what was typed', async ({ page }, info) => {
  await openDoc(page);
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  await clickPoint(page, { x: 300, y: 400 }, info);
  const box = page.getByRole('textbox', { name: 'Text box' });
  await expect(box).toBeFocused();
  await page.keyboard.type('abc');
  await editButton(page).click();
  await expect(box).toHaveCount(0);
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'true');
  const texts = (await objects(page)).filter((o): o is TextObject => o.type === 'text');
  expect(texts.map((o) => o.text)).toEqual(['abc']);
});

test('Escape disarms Edit text', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a hardware keyboard');
  await openDoc(page);
  await arm(page);
  await page.keyboard.press('Escape');
  await expect(editButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('Restore original, then Undo, brings the edited line back', async ({ page }, info) => {
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.type('9');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('980.509');
  await bar(page).getByRole('button', { name: 'Restore original text' }).click();
  await expect(lines(page)).toHaveCount(0);
  await expect(masks(page)).toHaveCount(0);
  await undoButton(page).click();
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('980.509');
  await expect(masks(page)).toHaveCount(1);
  await expect(lines(page)).toHaveCount(1);
});

test('Delete on a selected edited line restores the original', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a hardware keyboard');
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.type('9');
  await page.keyboard.press('Escape');
  await expect(lines(page)).toHaveCount(1);
  await expect(lines(page)).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(lines(page)).toHaveCount(0);
  await expect(masks(page)).toHaveCount(0);
  expect(await edits(page)).toHaveLength(0);
});

test('Cmd or Ctrl+U on an edited line changes nothing', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a hardware keyboard');
  await openDoc(page);
  await pick(page, '980.50', info);
  await page.keyboard.type('1');
  await expect.poll(async () => (await edits(page))[0]?.text).toBe('980.501');
  const before = (await edits(page))[0];
  await page.keyboard.press('ControlOrMeta+u');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+u');
  const after = (await edits(page))[0];
  expect(after.style).toEqual(before.style);
  expect(after.text).toBe('980.501');
  await expect(lines(page).locator('.underline')).toHaveCount(0);
});

test('with Edit text armed, a press on another added box goes to the page and picks the run under it', async ({ page }, info) => {
  test.skip(isTouch(info), 'Alt keeps the box off the form lines, and a finger has no Alt');
  await openDoc(page);
  const runs = await arm(page);
  const run = runText(runs, 'Total due');
  await editButton(page).click();
  // A box of its own, placed over the run's top left corner (Alt: no snapping to the form's lines).
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  const corner = await screenPoint(page, { x: run.box[0], y: run.box[1] });
  await page.keyboard.down('Alt');
  await page.mouse.click(corner.x, corner.y);
  await page.keyboard.up('Alt');
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type('XYZ');
  await page.keyboard.press('Escape');
  const added = (await objects(page)).find((o): o is TextObject => o.type === 'text' && o.source === undefined)!;
  // Placed within a point of the run's corner (the click's point, kept on the page).
  expect(Math.abs(added.x - run.box[0])).toBeLessThan(1);
  expect(Math.abs(added.y - run.box[1])).toBeLessThan(1);
  await arm(page);
  await clickPoint(page, { x: added.x + 3, y: added.y + 3 }, info);
  await expect(page.getByRole('textbox', { name: 'Edited text' })).toBeFocused();
  const all = await objects(page);
  expect(all.filter((o): o is TextObject => o.type === 'text' && o.source !== undefined).map((o) => o.source!.key)).toEqual([run.key]);
  // The added box is untouched and is not the one being typed in.
  expect(all.filter((o) => o.type === 'text' && o.source === undefined)).toHaveLength(1);
});
