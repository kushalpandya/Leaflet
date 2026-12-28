// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import type { CommentObject, PageObject } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

// Comment bubbles: a text box with a bubble and an aimable tail. The model is read through the test hook
// (positions in points); every change goes through the UI. plain.pdf is a single US Letter page. Points are chosen to be on screen at every viewport.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const comments = async (page: Page) => (await objects(page)).filter((o): o is CommentObject => o.type === 'comment');

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const button = (page: Page, name: string) => topBar(page).getByRole('button', { name, exact: true });
const commentButton = (page: Page) => button(page, 'Comment');
const editor = (page: Page) => page.getByRole('textbox', { name: 'Comment', exact: true });
const boxes = (page: Page) => page.locator('[data-item-type="comment"]');
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Comment format' });

type Pt = { x: number; y: number };

/** Opens a fixture and waits for page 1 to render. */
async function openDoc(page: Page, name = 'plain.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function scaleOf(page: Page): Promise<number> {
  return Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
}

/** The page's shown size in points. */
async function pageSize(page: Page): Promise<{ width: number; height: number }> {
  const [rect, scale] = [(await page.locator('[data-page="0"]').boundingBox())!, await scaleOf(page)];
  return { width: rect.width / scale, height: rect.height / scale };
}

/** The screen point of view-space point `at` on page 0. */
async function screenPoint(page: Page, at: Pt): Promise<Pt> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Clicks (taps on touch devices) view-space point `at` on page 0. */
async function clickPage(page: Page, at: Pt, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, at);
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** The bubble's size in points, from its element. */
async function bubbleSize(page: Page, index = 0): Promise<{ width: number; height: number }> {
  const [rect, scale] = [(await boxes(page).nth(index).boundingBox())!, await scaleOf(page)];
  return { width: rect.width / scale, height: rect.height / scale };
}

/** Places a comment with the tool at `at` and types `text`. */
async function addComment(page: Page, at: Pt, text: string, info: TestInfo): Promise<void> {
  await commentButton(page).click();
  await clickPage(page, at, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(editor(page)).toHaveText(text);
}

/** Within `eps` points. */
const near = (actual: number, expected: number, eps = 1) => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(eps);

/** Drags the centre of `from` by `dx, dy` points, with the mouse. */
async function dragBy(page: Page, centre: Pt, dx: number, dy: number): Promise<void> {
  const scale = await scaleOf(page);
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + (dx * scale) / 2, centre.y + (dy * scale) / 2, { steps: 4 });
  await page.mouse.move(centre.x + dx * scale, centre.y + dy * scale, { steps: 4 });
  await page.mouse.up();
}

const centreOf = async (page: Page, selector: string): Promise<Pt> => {
  const b = (await page.locator(selector).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('the Comment button follows Markup, is a full target, and arms the tool', async ({ page }) => {
  await openDoc(page);
  const names = await topBar(page).getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names.slice(-3)).toEqual(['Markup', 'Comment', 'Redact']);
  const box = (await commentButton(page).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(43.9);
  expect(box.height).toBeGreaterThanOrEqual(43.9);
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'false');
  await commentButton(page).click();
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  await commentButton(page).click();
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('a click places a comment with its tail tip at the click, the bubble above and right, and typing goes in', async ({ page }, info) => {
  await openDoc(page);
  const at = { x: 200, y: 300 };
  await commentButton(page).click();
  await clickPage(page, at, info);
  await expect(editor(page)).toBeFocused();
  // The tool went back to Select.
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.type('Check the total');
  await expect(editor(page)).toHaveText('Check the total');
  const [c] = await comments(page);
  expect(c.text).toBe('Check the total');
  // A finger's tap lands on a whole pixel, which at a phone's zoom is more than a point.
  near(c.tailX, at.x, isTouch(info) ? 2 : 1);
  near(c.tailY, at.y, isTouch(info) ? 2 : 1);
  // Bottom-left 12 pt right of and 12 pt above the tip, wherever it landed.
  const size = await bubbleSize(page);
  near(c.x, c.tailX + 12, 0.5);
  near(c.y + size.height, c.tailY - 12, 0.5);
  near(c.width, 160, 0.01);
  expect(c.fill).toBe('#FFF4C2');
  expect(size.width).toBeCloseTo(160, 0);
  // The bubble is drawn: a path filled with the comment's fill.
  await expect(boxes(page).locator('svg.bubble path')).toHaveAttribute('fill', '#FFF4C2');
  // A comment is one step: Undo removes it, text and all.
  await page.keyboard.press('Escape');
  await button(page, 'Undo').click();
  expect(await comments(page)).toHaveLength(0);
});

test('double-clicking the button keeps the tool armed after placing', async ({ page }, info) => {
  test.skip(isTouch(info), 'double-clicks the button');
  await openDoc(page);
  await commentButton(page).dblclick();
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  await clickPage(page, { x: 150, y: 200 }, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('one');
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  await clickPage(page, { x: 400, y: 300 }, info);
  await page.keyboard.type('two');
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  expect((await comments(page)).map((c) => c.text)).toEqual(['one', 'two']);
  // A click on the first bubble, with the tool armed, places another rather than typing in it.
  await clickPage(page, { x: 250, y: 175 }, info);
  await page.keyboard.type('three');
  expect((await comments(page)).map((c) => c.text)).toEqual(['one', 'two', 'three']);
  // Escape ends typing, then clears the selection, then disarms the tool.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('near the top and right edges the bubble flips below and to the left, and stays on the page', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'placeBubble is pure and unit tested; the placing test above covers the wiring in every browser');
  await openDoc(page);
  const { width, height } = await pageSize(page);
  const cases: { at: Pt; below: boolean; left: boolean }[] = [
    { at: { x: 300, y: 10 }, below: true, left: false },
    { at: { x: width - 8, y: 250 }, below: false, left: true },
    { at: { x: width - 8, y: 10 }, below: true, left: true },
  ];
  for (const { at, below, left } of cases) {
    await addComment(page, at, 'Edge', info);
    await page.keyboard.press('Escape');
    const c = (await comments(page)).at(-1)!;
    const size = await bubbleSize(page, (await comments(page)).length - 1);
    near(c.tailX, at.x, isTouch(info) ? 2 : 1);
    near(c.tailY, at.y, isTouch(info) ? 2 : 1);
    if (below) near(c.y, c.tailY + 12, 0.5);
    else near(c.y + size.height, c.tailY - 12, 0.5);
    if (left) near(c.x + c.width, c.tailX - 12, 0.5);
    else near(c.x, c.tailX + 12, 0.5);
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.y).toBeGreaterThanOrEqual(0);
    expect(c.x + c.width).toBeLessThanOrEqual(width + 0.01);
    expect(c.y + size.height).toBeLessThanOrEqual(height + 0.01);
  }
});

test('the tail handle moves only the tip, the bubble moves leaving the tip, and arrow keys nudge the bubble only', async ({ page }, info) => {
  test.skip(isTouch(info), 'drags with a mouse');
  await openDoc(page);
  await addComment(page, { x: 300, y: 250 }, 'Move me', info);
  await page.keyboard.press('Escape');
  const [first] = await comments(page);

  // The tail's target is a full 44 px one.
  const target = (await page.locator('[data-handle="tail"]').boundingBox())!;
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(target.height).toBeGreaterThanOrEqual(44);

  // Drag the tip.
  await dragBy(page, await centreOf(page, '[data-handle="tail"]'), 60, 40);
  const [tailed] = await comments(page);
  near(tailed.tailX, first.tailX + 60);
  near(tailed.tailY, first.tailY + 40);
  expect([tailed.x, tailed.y, tailed.width]).toEqual([first.x, first.y, first.width]);

  // Drag the bubble by its body.
  await dragBy(page, await centreOf(page, '[data-item-type="comment"]'), -50, 30);
  const [moved] = await comments(page);
  near(moved.x, tailed.x - 50);
  near(moved.y, tailed.y + 30);
  expect([moved.tailX, moved.tailY]).toEqual([tailed.tailX, tailed.tailY]);

  // The bubble has focus after the press: arrows nudge it 1 pt, Shift 10 pt, never the tip.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  const [nudged] = await comments(page);
  near(nudged.x, moved.x + 1, 0.01);
  near(nudged.y, moved.y + 10, 0.01);
  expect([nudged.tailX, nudged.tailY]).toEqual([moved.tailX, moved.tailY]);

  // Each drag was one step: three undos bring back the original (the nudges merge into one).
  for (let i = 0; i < 3; i++) await button(page, 'Undo').click();
  const [back] = await comments(page);
  expect([back.x, back.y, back.tailX, back.tailY]).toEqual([first.x, first.y, first.tailX, first.tailY]);
});

test('the tip stays on the page when dragged past its edge', async ({ page }, info) => {
  test.skip(isTouch(info), 'drags with a mouse');
  await openDoc(page);
  // Zoomed out, so the pointer can go past the page's edge without leaving the window.
  for (let i = 0; i < 3; i++) await button(page, 'Zoom out').click();
  const { width } = await pageSize(page);
  await addComment(page, { x: 300, y: 150 }, 'Edge', info);
  await page.keyboard.press('Escape');
  await dragBy(page, await centreOf(page, '[data-handle="tail"]'), width - 300 + 100, 0);
  const [c] = await comments(page);
  near(c.tailX, width, 0.01);
  near(c.tailY, 150, 1);
});

test('Escape on an empty comment removes it and leaves no step to undo', async ({ page }, info) => {
  await openDoc(page);
  await commentButton(page).click();
  await clickPage(page, { x: 300, y: 250 }, info);
  await expect(editor(page)).toBeFocused();
  expect(await comments(page)).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(boxes(page)).toHaveCount(0);
  expect(await comments(page)).toHaveLength(0);
  await expect(button(page, 'Undo')).toHaveAttribute('aria-disabled', 'true');
  expect(await page.evaluate(() => (window as unknown as { __leafletTest: { dirty(): boolean } }).__leafletTest.dirty())).toBe(false);
});

test('the bar changes the text size and the bubble colour, each one undo step, and the next comment takes both', async ({ page }, info) => {
  await openDoc(page);
  await addComment(page, { x: 300, y: 250 }, 'A comment long enough to wrap onto several lines', info);
  await page.keyboard.press('Escape');
  await expect(bar(page)).toBeVisible();
  const before = await bubbleSize(page);

  await bar(page).getByLabel('Size').fill('24');
  await expect.poll(async () => (await comments(page))[0].style.size).toBe(24);
  const grown = await bubbleSize(page);
  expect(grown.height).toBeGreaterThan(before.height + 10);
  expect(grown.width).toBeCloseTo(before.width, 0);

  await bar(page).getByRole('button', { name: 'Bubble colour' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bubble colour' });
  expect(await dialog.locator('.swatch').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual([
    'Pale yellow',
    'Roast',
    'Black',
    'White',
    'Caramel',
    'Sage',
    'Red',
    'Blue',
    'Sand',
  ]);
  await dialog.getByRole('button', { name: 'Blue', exact: true }).click();
  await expect.poll(async () => (await comments(page))[0].fill).toBe('#1F4E8C');

  // One step each: the first undo brings back the fill, the second the size, and the comment stays.
  await button(page, 'Undo').click();
  expect((await comments(page))[0].fill).toBe('#FFF4C2');
  expect((await comments(page))[0].style.size).toBe(24);
  await button(page, 'Undo').click();
  expect((await comments(page))[0].style.size).toBe(12);
  expect(await comments(page)).toHaveLength(1);
  await button(page, 'Redo').click();
  await button(page, 'Redo').click();
  expect((await comments(page))[0].fill).toBe('#1F4E8C');

  // The next comment takes that text style and fill.
  await page.keyboard.press('Escape');
  await addComment(page, { x: 150, y: 120 }, 'Next', info);
  const second = (await comments(page))[1];
  expect(second.style.size).toBe(24);
  expect(second.fill).toBe('#1F4E8C');
});

test('the tail handle stacks above the side handles where they overlap on a short bubble', async ({ page }, info) => {
  await openDoc(page);
  await addComment(page, { x: 300, y: 300 }, 'Hi', info);
  await expect(page.locator('[data-handle="tail"]')).toHaveCount(1);
  const hits = await page.evaluate(() => {
    const tail = document.querySelector('[data-handle="tail"]')!.getBoundingClientRect();
    const out: { overlaps: boolean; topmost: string | null; sizes: number[] }[] = [];
    for (const name of ['left', 'right']) {
      const side = document.querySelector(`[data-handle="${name}"]`)!.getBoundingClientRect();
      const x0 = Math.max(tail.left, side.left);
      const x1 = Math.min(tail.right, side.right);
      const y0 = Math.max(tail.top, side.top);
      const y1 = Math.min(tail.bottom, side.bottom);
      const overlaps = x1 > x0 && y1 > y0;
      // The middle of where the two targets meet.
      const at = overlaps ? document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2) : null;
      out.push({ overlaps, topmost: at?.getAttribute('data-handle') ?? null, sizes: [tail.width, tail.height, side.width, side.height] });
    }
    return out;
  });
  // A bubble this short overlaps one of them at least (the tip sits 12 pt from its side), and the tail's grip is on top there.
  const [left, right] = hits;
  expect(left.overlaps || right.overlaps).toBe(true);
  for (const h of hits) {
    if (h.overlaps) expect(h.topmost).toBe('tail');
    // Both stay 44 px.
    expect(h.sizes.map((n) => Math.round(n))).toEqual([44, 44, 44, 44]);
  }
});

test('the right handle resizes the width and the text wraps', async ({ page }, info) => {
  test.skip(isTouch(info), 'drags the resize handle with a mouse');
  await openDoc(page);
  await addComment(page, { x: 200, y: 250 }, 'one two three four five six seven eight nine ten', info);
  await page.keyboard.press('Escape');
  const lines = () => page.locator('[data-item-type="comment"] .line').count();
  const before = await lines();
  const [first] = await comments(page);
  await dragBy(page, await centreOf(page, '[data-handle="right"]'), -60, 0);
  const [narrow] = await comments(page);
  near(narrow.width, first.width - 60);
  expect(narrow.x).toBe(first.x);
  expect(await lines()).toBeGreaterThan(before);
  // The text is laid out inside the padding: the lines never run past it.
  const inside = await page.locator('[data-item-type="comment"]').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('.line')].every((line) => line.getBoundingClientRect().right <= box.right - 1);
  });
  expect(inside).toBe(true);
  // The left handle resizes from the other side.
  // The tail handle sits on top of this one where they overlap: press the end of it that is farther from the tip.
  const left = (await page.locator('[data-handle="left"]').boundingBox())!;
  const tip = await centreOf(page, '[data-handle="tail"]');
  const farTop = Math.abs(left.y + 3 - tip.y) > Math.abs(left.y + left.height - 3 - tip.y);
  await dragBy(page, { x: left.x + left.width / 2, y: farTop ? left.y + 3 : left.y + left.height - 3 }, -40, 0);
  const [wide] = await comments(page);
  near(wide.width, narrow.width + 40);
  near(wide.x + wide.width, narrow.x + narrow.width);
});

async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const { defaultBrowserType: _, ...options } = info.project.use;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await captureSaves(page);
  return page;
}

test('a saved file with a comment, reopened in a fresh browser, shows it live with its text, fill and tip', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'chromium', 'engine-independent; the unit tests and record.spec.ts cover it in every browser');
  await openDoc(page);
  await addComment(page, { x: 300, y: 250 }, 'Saved note', info);
  await page.keyboard.press('Escape');
  await bar(page).getByRole('button', { name: 'Bubble colour' }).click();
  await page.getByRole('dialog', { name: 'Bubble colour' }).getByRole('button', { name: 'Blue', exact: true }).click();
  await expect.poll(async () => (await comments(page))[0].fill).toBe('#1F4E8C');
  const [was] = await comments(page);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(boxes(other)).toHaveCount(1);
    const [now] = await comments(other);
    expect(now.text).toBe('Saved note');
    expect(now.fill).toBe('#1F4E8C');
    near(now.tailX, was.tailX, 0.5);
    near(now.tailY, was.tailY, 0.5);
    near(now.x, was.x, 0.5);
    near(now.y, was.y, 0.5);
    near(now.width, was.width, 0.5);
    await expect(boxes(other)).toContainText('Saved note');
  } finally {
    await other.context().close();
  }
});

test('a tap with the Comment tool places a comment and the editable has focus', async ({ page }, info) => {
  test.skip(!isTouch(info), 'finger taps');
  await openDoc(page);
  await commentButton(page).tap();
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'true');
  const p = await screenPoint(page, { x: 200, y: 300 });
  await page.touchscreen.tap(p.x, p.y);
  await expect(editor(page)).toBeFocused();
  const [c] = await comments(page);
  near(c.tailX, 200, 1.5);
  near(c.tailY, 300, 1.5);
  await expect(commentButton(page)).toHaveAttribute('aria-pressed', 'false');
});
