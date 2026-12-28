// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import type { Rule, TextObject } from '../../src/engine/types';
import { layoutText } from '../../src/text/layout';
import { captureSaves, openFixture } from './helpers';

// flat-form.pdf (see tests/fixtures/make.ts): underscores with baseline 142 (view space), a drawn line whose
// rule baseline is 842 - 648 - 0.375 - 2, and a thin rectangle with baseline 842 - 599 - 2.
const UNDERSCORES = 842 - 700;
const DRAWN = 842 - 648 - 0.375 - 2;

test.beforeEach(async ({ page }) => {
  await captureSaves(page);
});

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): TextObject[] } }).__leafletTest.objects());
const rulesOf = (page: Page, index: number) =>
  page.evaluate((i) => (window as unknown as { __leafletTest: { rules(i: number): Rule[] | null } }).__leafletTest.rules(i), index);

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Text box' });
const boxes = (page: Page) => page.locator('[data-object-id]');

async function openFlat(page: Page): Promise<void> {
  await openFixture(page, 'flat-form.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
}

/** The first baseline offset (the font's ascent for the box's style) of a box, from the same layout function the app uses. */
const ascentOf = (o: TextObject) => layoutText(o.text, o.style, o.width).ascent;

async function screenPoint(page: Page, at: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

async function clickPage(page: Page, at: { x: number; y: number }, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, at);
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** Arms the Text tool and waits until the page's form lines have been read (placing never waits for them). */
async function armText(page: Page): Promise<void> {
  await textTool(page).click();
  await expect.poll(() => rulesOf(page, 0)).not.toBeNull();
}

test('the form lines are read ahead while the Text tool is armed', async ({ page }) => {
  await openFlat(page);
  expect(await rulesOf(page, 0)).toBeNull();
  await armText(page);
  const rules = (await rulesOf(page, 0))!;
  expect(rules).toHaveLength(3);
  const baselines = rules.map((r) => r.baseline).sort((a, b) => a - b);
  expect(Math.abs(baselines[0] - UNDERSCORES)).toBeLessThanOrEqual(0.5);
  expect(baselines[1]).toBeCloseTo(DRAWN, 2);
  expect(baselines[2]).toBeCloseTo(842 - 599 - 2, 2);
});

test('a click near the drawn line places the box with its baseline on the line', async ({ page }, info) => {
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: DRAWN - 4 }, info);
  await expect(editor(page)).toBeFocused();
  const [box] = await objects(page);
  expect(box.y + ascentOf(box)).toBeCloseTo(DRAWN, 2);
  // The x is where the click was, as for any box.
  const px = 1 / Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  expect(Math.abs(box.x - 150)).toBeLessThanOrEqual(px);
});

test('a click far from any line places the box at the click', async ({ page }, info) => {
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: 300 }, info);
  await expect(editor(page)).toBeFocused();
  const [box] = await objects(page);
  const px = 1 / Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  expect(Math.abs(box.y - 300)).toBeLessThanOrEqual(px);
});

test('a box dropped 4 pt off the underscores snaps to them, as one undo step with the drag', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag');
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: 60 }, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  const [start] = await objects(page);
  expect(start.text).toBe('Ada');
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const ascent = ascentOf(start);
  // Drop with the first baseline 4 pt below the underscores' baseline.
  const dy = (UNDERSCORES + 4 - ascent - start.y) * scale;
  const box = (await boxes(page).first().boundingBox())!;
  const from = { x: box.x + 5, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + dy / 2, { steps: 5 });
  await page.mouse.move(from.x, from.y + dy, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0].y + ascent).toBeCloseTo(UNDERSCORES, 2);
  const [dropped] = await objects(page);
  expect(dropped.x).toBeCloseTo(start.x, 2);
  // The snap and the drag are one step: one undo returns the box to where the drag started.
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(start.y, 6);
  await expect(boxes(page)).toHaveCount(1);
});

test('a box dropped far from any line stays where it was dropped', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag');
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: 60 }, info);
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  const [start] = await objects(page);
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const box = (await boxes(page).first().boundingBox())!;
  const from = { x: box.x + 5, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 20 * scale, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(start.y + 20, 0);
  expect((await objects(page))[0].y).toBeCloseTo(start.y + 20, 0);
});

test('holding Alt while placing skips the snap', async ({ page, browserName }, info) => {
  test.skip(isTouch(info) || browserName !== 'chromium', 'mouse with a held modifier, Chromium only');
  await openFlat(page);
  await armText(page);
  await page.keyboard.down('Alt');
  await clickPage(page, { x: 150, y: DRAWN - 4 }, info);
  await page.keyboard.up('Alt');
  await expect(editor(page)).toBeFocused();
  const [box] = await objects(page);
  const px = 1 / Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  expect(Math.abs(box.y - (DRAWN - 4))).toBeLessThanOrEqual(px);
  expect(Math.abs(box.y + ascentOf(box) - DRAWN)).toBeGreaterThan(1);
});

test('holding Alt at the drop skips the snap', async ({ page, browserName }, info) => {
  test.skip(isTouch(info) || browserName !== 'chromium', 'mouse with a held modifier, Chromium only');
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: 60 }, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  const [start] = await objects(page);
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const ascent = ascentOf(start);
  const dy = (UNDERSCORES + 4 - ascent - start.y) * scale;
  const box = (await boxes(page).first().boundingBox())!;
  const from = { x: box.x + 5, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + dy / 2, { steps: 5 });
  await page.mouse.move(from.x, from.y + dy, { steps: 5 });
  await page.keyboard.down('Alt');
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const px = 1 / scale;
  await expect.poll(async () => (await objects(page))[0].y + ascent).toBeGreaterThan(UNDERSCORES + 4 - 2 * px);
  expect((await objects(page))[0].y + ascent).toBeLessThan(UNDERSCORES + 4 + 2 * px);
});

test('nudges never snap', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: UNDERSCORES - 4 }, info);
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  const [placed] = await objects(page);
  expect(placed.y + ascentOf(placed)).toBeCloseTo(UNDERSCORES, 2);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(placed.y + 1, 6);
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(placed.y + 11, 6);
});

test('a drag reads the lines itself: a box dragged without the Text tool armed snaps on drop', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag');
  await openFlat(page);
  await armText(page);
  await clickPage(page, { x: 150, y: 60 }, info);
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  const [start] = await objects(page);
  // A reload brings the stored box back in a fresh session that has read no lines.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __leafletTest: { dirty(): boolean } }).__leafletTest.dirty())).toBe(true);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(boxes(page)).toHaveCount(1);
  expect(await rulesOf(page, 0)).toBeNull();
  await expect(textTool(page)).toHaveAttribute('aria-pressed', 'false');
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const ascent = ascentOf(start);
  const box = (await boxes(page).first().boundingBox())!;
  const from = { x: box.x + 5, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // The press asks for the page's lines; wait for them before dropping.
  await expect.poll(() => rulesOf(page, 0)).not.toBeNull();
  const dy = (UNDERSCORES + 4 - ascent - start.y) * scale;
  await page.mouse.move(from.x, from.y + dy / 2, { steps: 5 });
  await page.mouse.move(from.x, from.y + dy, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0].y + ascent).toBeCloseTo(UNDERSCORES, 2);
});

test('sliding a box sideways never makes it jump onto a line', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag and keyboard');
  await openFlat(page);
  await armText(page);
  // Placed clear of the line (more than 4 pt below it), then nudged to a baseline 1 to 6 pt off the underscores'.
  await clickPage(page, { x: 150, y: UNDERSCORES + 6 }, info);
  await page.keyboard.type('Ada');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+ArrowUp');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
  const [start] = await objects(page);
  const off = start.y + ascentOf(start) - UNDERSCORES;
  expect(off).toBeGreaterThan(1);
  expect(off).toBeLessThan(6);
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const box = (await boxes(page).first().boundingBox())!;
  const from = { x: box.x + 5, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 15, from.y, { steps: 5 });
  await page.mouse.move(from.x + 30, from.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0].x).toBeCloseTo(start.x + 30 / scale, 0);
  expect((await objects(page))[0].y).toBeCloseTo(start.y, 6);
});
