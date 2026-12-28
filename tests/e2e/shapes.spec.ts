// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import type { LineObject, PageObject, ShapeObject } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

// Drawing and editing shapes on a page. The model is read through the test hook (positions in points);
// every change goes through the UI.

// "Ready to work offline" and the install hint come and go above the pages, which would move what is measured.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

/** plain.pdf's page 1 is A4: 595 by 842 points. */
const PAGE_WIDTH = 595;

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const shapes = async (page: Page) => (await objects(page)).filter((o): o is ShapeObject => o.type === 'shape');
const lines = async (page: Page) => (await objects(page)).filter((o): o is LineObject => o.type === 'line');

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const shapesButton = (page: Page) => topBar(page).getByRole('button', { name: 'Shapes', exact: true });
const selectButton = (page: Page) => topBar(page).getByRole('button', { name: 'Select', exact: true });
const shapeBoxes = (page: Page) => page.locator('[data-item-type="shape"]');
const lineBoxes = (page: Page) => page.locator('[data-item-type="line"]');
const viewerOf = (page: Page) => page.getByRole('region', { name: 'Document pages' });

/** Opens a fixture and waits for page 1 to render. */
async function openDoc(page: Page, name = 'plain.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Pixels per point on page `index`. */
async function scaleOf(page: Page, index = 0): Promise<number> {
  return Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
}

/** The screen point of view-space point `at` on page 0. */
async function screenPoint(page: Page, at: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Shapes, then `name` in its menu; with `double` the button is double-clicked first, so the tool stays armed. */
async function arm(page: Page, name: string, { double = false } = {}): Promise<void> {
  if (double) await shapesButton(page).dblclick();
  else await shapesButton(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
}

/** Drags from view-space `from` to `to` on page 0 with the mouse, in steps; `shift` holds Shift throughout. */
async function dragOnPage(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, shift = false): Promise<void> {
  const a = await screenPoint(page, from);
  const b = await screenPoint(page, to);
  await dragScreen(page, a, b, shift);
}

async function dragScreen(page: Page, a: { x: number; y: number }, b: { x: number; y: number }, shift = false): Promise<void> {
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

/** Clicks (taps on touch devices) view-space `at` on page 0. */
async function clickPage(page: Page, at: { x: number; y: number }, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, at);
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

const centreOf = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** Within one point. */
const near = (actual: number, expected: number, eps = 1) => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(eps);

test('the Shapes menu lists the five shapes in order', async ({ page }) => {
  await openDoc(page);
  await shapesButton(page).click();
  const menu = page.getByRole('menu', { name: 'Add shape' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText(['Line', 'Arrow', 'Rectangle', 'Ellipse', 'Triangle']);
  await expect(shapesButton(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('keys in the menu move and pick, and never act on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await shapesButton(page).focus();
  await page.keyboard.press('ArrowDown');
  const items = page.getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items.nth(3)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(shapesButton(page)).toBeFocused();
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
  // The fourth entry is Ellipse: a click places one.
  await clickPage(page, { x: 300, y: 300 }, info);
  expect((await shapes(page)).map((o) => o.kind)).toEqual(['ellipse']);
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'false');
  // Escape disarms a tool armed by keys.
  await shapesButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
  // The ellipse is still selected: the first Escape clears the selection, the next disarms.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('the Shapes button is disabled while another tab edits the document', async ({ page, context }) => {
  await openDoc(page);
  // The document must be stored before a second tab can open its address.
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const all = db.transaction('recents').objectStore('recents').getAll();
            all.onerror = () => reject(all.error);
            all.onsuccess = () => {
              db.close();
              resolve(all.result.length);
            };
          };
        }),
    );
  await expect.poll(stored).toBe(1);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
  const button = topBar(other).getByRole('button', { name: 'Shapes', exact: true });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  // Playwright waits for an aria-disabled button to be enabled: press it anyway.
  await button.click({ force: true });
  await expect(other.getByRole('menu')).toHaveCount(0);
  await expect(shapesButton(page)).not.toHaveAttribute('aria-disabled', 'true');
});

test('a mouse drag with Rectangle draws it where dragged, selected, and the tool returns to Select', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 220, y: 180 });
  const [rect] = await shapes(page);
  expect(rect.kind).toBe('rectangle');
  near(rect.x, 100);
  near(rect.y, 100);
  near(rect.width, 120);
  near(rect.height, 80);
  expect(rect.rotation).toBe(0);
  // The default style: red, 2 pt, no fill.
  expect(rect).toMatchObject({ stroke: '#B3261E', thickness: 2, fill: null });
  await expect(shapeBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
  // The drag's own click didn't deselect it.
  await page.waitForTimeout(100);
  await expect(shapeBoxes(page)).toHaveAttribute('aria-pressed', 'true');
});

test('a drag to any side draws the same box', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Ellipse');
  await dragOnPage(page, { x: 300, y: 300 }, { x: 200, y: 240 });
  const [ellipse] = await shapes(page);
  expect(ellipse.kind).toBe('ellipse');
  near(ellipse.x, 200);
  near(ellipse.y, 240);
  near(ellipse.width, 100);
  near(ellipse.height, 60);
});

test('Shift while dragging makes the box square', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 240, y: 160 }, true);
  const [rect] = await shapes(page);
  near(rect.width, rect.height, 0.5);
  near(rect.width, 140);
  near(rect.x, 100);
  near(rect.y, 100);
});

test('a drawn triangle has its box where dragged', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Triangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 200, y: 220 });
  const [tri] = await shapes(page);
  expect(tri.kind).toBe('triangle');
  near(tri.width, 100);
  near(tri.height, 120);
});

test('a double-clicked Shapes button keeps the tool for a second shape', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Rectangle', { double: true });
  await dragOnPage(page, { x: 60, y: 100 }, { x: 160, y: 160 });
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
  await dragOnPage(page, { x: 260, y: 100 }, { x: 360, y: 160 });
  expect(await shapes(page)).toHaveLength(2);
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
  // Escape returns to Select: first it clears the selection, then it disarms.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('a click places the default rectangle centred on the point', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Rectangle');
  await clickPage(page, { x: 300, y: 300 }, info);
  const [rect] = await shapes(page);
  expect(rect.kind).toBe('rectangle');
  near(rect.width, 96, 0.01);
  near(rect.height, 64, 0.01);
  near(rect.x + rect.width / 2, 300);
  near(rect.y + rect.height / 2, 300);
  await expect(shapeBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('every kind has its default size when placed', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Ellipse');
  await clickPage(page, { x: 200, y: 200 }, info);
  await arm(page, 'Triangle');
  await clickPage(page, { x: 400, y: 200 }, info);
  await arm(page, 'Arrow');
  await clickPage(page, { x: 300, y: 350 }, info);
  const [ellipse, triangle] = await shapes(page);
  expect(ellipse).toMatchObject({ kind: 'ellipse', width: 72, height: 72 });
  expect(triangle).toMatchObject({ kind: 'triangle', width: 96, height: 64 });
  const [arrow] = await lines(page);
  expect(arrow.arrow).toBe(true);
  near(arrow.x2 - arrow.x1, 96, 0.01);
  near(arrow.y2, arrow.y1, 0.01);
  near((arrow.x1 + arrow.x2) / 2, 300);
  near(arrow.y1, 350);
});

test('a press and release in place, and a drag of 3 px, each place the default rectangle at that point', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Rectangle');
  const p = await screenPoint(page, { x: 200, y: 200 });
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
  await arm(page, 'Rectangle');
  const q = await screenPoint(page, { x: 400, y: 200 });
  await page.mouse.move(q.x, q.y);
  await page.mouse.down();
  await page.mouse.move(q.x + 3, q.y, { steps: 3 });
  await page.mouse.up();
  const [first, second] = await shapes(page);
  for (const [rect, x] of [[first, 200], [second, 400 + 0]] as const) {
    near(rect.width, 96, 0.01);
    near(rect.height, 64, 0.01);
    near(rect.x + rect.width / 2, x, 0.5 + 3 / scale);
    near(rect.y + rect.height / 2, 200);
  }
  expect(await shapes(page)).toHaveLength(2);
});

test('a drag under the minimum size is a click: the default shape at the press point', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Rectangle');
  // Past the slop in pixels but a few points: under the 12 pt minimum for a box.
  const p = await screenPoint(page, { x: 300, y: 300 });
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 6, p.y + 6, { steps: 4 });
  await page.mouse.up();
  const [rect] = await shapes(page);
  near(rect.width, 96, 0.01);
  near(rect.height, 64, 0.01);
  near(rect.x + rect.width / 2, 300);
  near(rect.y + rect.height / 2, 300);
  expect(6 / scale).toBeLessThan(12);
  // One object, and no second one from the click that followed the drag.
  expect(await objects(page)).toHaveLength(1);
});

test('a line drawn with Shift snaps to 45 degrees', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Line');
  await dragOnPage(page, { x: 100, y: 300 }, { x: 260, y: 330 }, true);
  const [line] = await lines(page);
  expect(line.arrow).toBe(false);
  near(line.y2, line.y1, 0.01);
  near(line.x1, 100);
  near(line.y1, 300);
  near(Math.hypot(line.x2 - line.x1, line.y2 - line.y1), Math.hypot(160, 30), 1.5);
  await arm(page, 'Arrow');
  await dragOnPage(page, { x: 300, y: 200 }, { x: 400, y: 320 }, true);
  const arrow = (await lines(page)).find((l) => l.arrow)!;
  near(arrow.x2 - arrow.x1, arrow.y2 - arrow.y1, 0.01);
});

test('dragging an end handle moves only that end; dragging the line moves both', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Line');
  await dragOnPage(page, { x: 100, y: 300 }, { x: 260, y: 360 });
  const [drawn] = await lines(page);
  const handle = page.locator('[data-handle="end"]');
  await expect(handle).toBeVisible();
  const h = centreOf((await handle.boundingBox())!);
  await dragScreen(page, h, { x: h.x + 40, y: h.y + 20 });
  const [afterEnd] = await lines(page);
  near(afterEnd.x1, drawn.x1, 0.01);
  near(afterEnd.y1, drawn.y1, 0.01);
  near(afterEnd.x2, drawn.x2 + 40 / scale);
  near(afterEnd.y2, drawn.y2 + 20 / scale);

  const start = centreOf((await page.locator('[data-handle="start"]').boundingBox())!);
  await dragScreen(page, start, { x: start.x - 20, y: start.y + 30 });
  const [afterStart] = await lines(page);
  near(afterStart.x2, afterEnd.x2, 0.01);
  near(afterStart.y2, afterEnd.y2, 0.01);
  near(afterStart.x1, afterEnd.x1 - 20 / scale);
  near(afterStart.y1, afterEnd.y1 + 30 / scale);

  // The middle of the stroke, away from both handles.
  const mid = await screenPoint(page, { x: (afterStart.x1 + afterStart.x2) / 2, y: (afterStart.y1 + afterStart.y2) / 2 });
  await dragScreen(page, mid, { x: mid.x + 30, y: mid.y - 25 });
  const [moved] = await lines(page);
  near(moved.x1, afterStart.x1 + 30 / scale);
  near(moved.y1, afterStart.y1 - 25 / scale);
  near(moved.x2, afterStart.x2 + 30 / scale);
  near(moved.y2, afterStart.y2 - 25 / scale);
  // Length and angle unchanged by a move.
  near(moved.x2 - moved.x1, afterStart.x2 - afterStart.x1, 0.01);
  near(moved.y2 - moved.y1, afterStart.y2 - afterStart.y1, 0.01);
});

test('Shift while dragging an end snaps the line to 45 degrees about the other end', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Line');
  await dragOnPage(page, { x: 100, y: 300 }, { x: 260, y: 360 });
  const end = centreOf((await page.locator('[data-handle="end"]').boundingBox())!);
  await dragScreen(page, end, { x: end.x + 20, y: end.y - 40 }, true);
  const [line] = await lines(page);
  expect(Math.abs(Math.abs(line.x2 - line.x1) - Math.abs(line.y2 - line.y1)) < 0.01 || Math.abs(line.y2 - line.y1) < 0.01 || Math.abs(line.x2 - line.x1) < 0.01).toBe(true);
});

test('a line dragged past the page edge keeps both ends on the page, its length and angle', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Line');
  await clickPage(page, { x: 500, y: 300 }, info);
  const [placed] = await lines(page);
  const mid = await screenPoint(page, { x: 500, y: 300 });
  // 80 points to the right: the end would be at 580 + 48 = 628, past the page's edge (the pointer itself stays on the page).
  await dragScreen(page, mid, { x: mid.x + 80 * scale, y: mid.y });
  const [moved] = await lines(page);
  near(moved.x2, PAGE_WIDTH, 0.01);
  near(moved.x2 - moved.x1, placed.x2 - placed.x1, 0.01);
  near(moved.y1, placed.y1, 0.01);
  near(moved.y2, placed.y2, 0.01);
  expect(moved.x1).toBeGreaterThanOrEqual(0);
});

test('nudging a line at the page edge changes nothing; away from it moves both ends', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await arm(page, 'Line');
  await clickPage(page, { x: 570, y: 300 }, info);
  // The click placed it at 522..618, which the page's edge pulled back to 499..595.
  const [edge] = await lines(page);
  near(edge.x2, PAGE_WIDTH, 0.01);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  expect((await lines(page))[0]).toEqual(edge);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  const [nudged] = await lines(page);
  near(nudged.x1, edge.x1 - 1, 0.01);
  near(nudged.x2, edge.x2 - 1, 0.01);
  near(nudged.y1, edge.y1 + 1, 0.01);
  near(nudged.y2, edge.y2 + 1, 0.01);
});

test('Delete removes a selected line and the arrow keys nudge it', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await arm(page, 'Arrow');
  await clickPage(page, { x: 300, y: 300 }, info);
  const [placed] = await lines(page);
  await expect(lineBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  const [nudged] = await lines(page);
  near(nudged.x1, placed.x1 + 2, 0.01);
  near(nudged.y1, placed.y1 + 10, 0.01);
  near(nudged.x2, placed.x2 + 2, 0.01);
  near(nudged.y2, placed.y2 + 10, 0.01);
  // R does nothing to a line.
  await page.keyboard.press('r');
  expect((await lines(page))[0]).toEqual(nudged);
  await page.keyboard.press('Delete');
  await expect(lineBoxes(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
});

test('a line has a bar with Delete, and no rotation', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Line');
  await clickPage(page, { x: 300, y: 300 }, info);
  const bar = page.getByRole('toolbar', { name: 'Shape format' });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Rotate left' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Delete shape' }).click();
  await expect(lineBoxes(page)).toHaveCount(0);
});

test('with a shape tool armed, a finger\'s pointer events are not cancelled, so the browser can scroll; nothing is added until a tap', async ({ page }, info) => {
  test.skip(!isTouch(info), 'finger touches');
  await openDoc(page);
  await arm(page, 'Rectangle');
  const from = await screenPoint(page, { x: 300, y: 400 });
  // Playwright can't swipe a finger natively: send the pointer events one would (a touch pointer's drag).
  const outcome = await page.evaluate(
    ({ x, y }) => {
      const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
      const prevented: boolean[] = [];
      const fire = (type: string, dy: number) => {
        const e = new PointerEvent(type, {
          pointerType: 'touch',
          pointerId: 41,
          isPrimary: true,
          button: 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y + dy,
          bubbles: true,
          cancelable: true,
        });
        layer.dispatchEvent(e);
        prevented.push(e.defaultPrevented);
      };
      fire('pointerdown', 0);
      fire('pointermove', -40);
      fire('pointermove', -120);
      fire('pointerup', -120);
      const style = getComputedStyle(layer);
      return { prevented, touchAction: style.touchAction, cursor: style.cursor };
    },
    { x: from.x, y: from.y },
  );
  // Nothing the browser would need to do for a scroll was cancelled, and the layer allows panning.
  expect(outcome.prevented).toEqual([false, false, false, false]);
  expect(outcome.touchAction).not.toBe('none');
  await page.waitForTimeout(100);
  expect(await objects(page)).toHaveLength(0);
  await expect(shapesButton(page)).toHaveAttribute('aria-pressed', 'true');
  // A tap places the default rectangle.
  await page.touchscreen.tap(from.x, from.y);
  const [rect] = await shapes(page);
  near(rect.width, 96, 0.01);
  near(rect.height, 64, 0.01);
});

test('with a shape tool armed, a selected shape\'s handles take no presses; with Select they do', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  await arm(page, 'Rectangle', { double: true });
  await clickPage(page, { x: 300, y: 300 }, info);
  await expect(shapeBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  const handles = page.locator('[data-handle]');
  expect(await handles.count()).toBeGreaterThan(0);
  expect(await handles.evaluateAll((els) => els.map((el) => getComputedStyle(el).pointerEvents))).toEqual(Array(5).fill('none'));
  await selectButton(page).click();
  expect(await handles.evaluateAll((els) => els.map((el) => getComputedStyle(el).pointerEvents))).toEqual(Array(5).fill('auto'));
});

test('a pen drag draws, and cancels its touches only while it draws', async ({ page }) => {
  await openDoc(page);
  await arm(page, 'Rectangle');
  const a = await screenPoint(page, { x: 100, y: 100 });
  const b = await screenPoint(page, { x: 220, y: 180 });
  const result = await page.evaluate(
    ({ a, b }) => {
      const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
      const pointer = (type: string, p: { x: number; y: number }) =>
        layer.dispatchEvent(
          new PointerEvent(type, {
            pointerType: 'pen',
            pointerId: 52,
            isPrimary: true,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: p.x,
            clientY: p.y,
            pressure: 0.5,
            bubbles: true,
            cancelable: true,
          }),
        );
      const touch = (type: string) => {
        const e = new Event(type, { bubbles: true, cancelable: true });
        layer.dispatchEvent(e);
        return e.defaultPrevented;
      };
      const before = touch('touchstart');
      pointer('pointerdown', a);
      const during = [touch('touchstart'), touch('touchmove')];
      pointer('pointermove', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      pointer('pointermove', b);
      pointer('pointerup', b);
      const after = touch('touchmove');
      return { before, during, after };
    },
    { a, b },
  );
  expect(result).toEqual({ before: false, during: [true, true], after: false });
  const [rect] = await shapes(page);
  near(rect.x, 100);
  near(rect.y, 100);
  near(rect.width, 120);
  near(rect.height, 80);
});

test('an unfilled rectangle and a line over a text box leave it clickable', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  const scale = await scaleOf(page);
  // A three line text box at 150, 150.
  await topBar(page).getByRole('button', { name: 'Text', exact: true }).click();
  await clickPage(page, { x: 150, y: 150 }, info);
  const editor = page.getByRole('textbox', { name: 'Text box' });
  await expect(editor).toBeFocused();
  await page.keyboard.type('One');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Three');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const text = page.locator('[data-object-id]').first();
  await expect(text).toHaveAttribute('aria-pressed', 'false');
  const box = (await text.boundingBox())!;

  // Around it.
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 300, y: 260 });
  const rect = shapeBoxes(page);
  await expect(rect).toHaveAttribute('aria-pressed', 'true');
  // Inside the rectangle, on the text: the text box takes the click.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  await expect(rect).toHaveAttribute('aria-pressed', 'false');
  // On its outline (4 px inside the left edge, well within the hit margin of 12 px): the rectangle.
  const left = await screenPoint(page, { x: 100, y: 180 });
  await page.mouse.click(left.x + 4, left.y);
  await expect(rect).toHaveAttribute('aria-pressed', 'true');
  await expect(text).toHaveAttribute('aria-pressed', 'false');
  // And just outside it too.
  await page.mouse.click(left.x + 40, left.y);
  await expect(rect).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.click(left.x - 4, left.y);
  await expect(rect).toHaveAttribute('aria-pressed', 'true');

  // A line across the text's first row: the text still takes a click on its last row, 30 points from it.
  await arm(page, 'Line');
  await dragOnPage(page, { x: 110, y: 156 }, { x: 290, y: 156 });
  await expect(lineBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(box.x + 8, box.y + box.height - 8);
  await expect(text).toHaveAttribute('aria-pressed', 'true');
  await expect(lineBoxes(page)).toHaveAttribute('aria-pressed', 'false');
  // On the line's own stroke, away from the text: the line.
  const onLine = await screenPoint(page, { x: 130, y: 156 });
  await page.mouse.click(onLine.x, onLine.y);
  await expect(lineBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  expect(30 * scale).toBeGreaterThan(12);
});

test('a corner resizes a shape freely, and keeps the proportions with Shift', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 260, y: 180 });
  const [start] = await shapes(page);
  const grip = async () => centreOf((await page.locator('[data-handle="se"]').boundingBox())!);
  let g = await grip();
  await dragScreen(page, g, { x: g.x + 40, y: g.y + 10 });
  const [free] = await shapes(page);
  near(free.width, start.width + 40 / scale);
  near(free.height, start.height + 10 / scale);
  near(free.x, start.x, 0.01);
  near(free.y, start.y, 0.01);
  expect(Math.abs(free.width / free.height - start.width / start.height)).toBeGreaterThan(0.05);

  g = await grip();
  await dragScreen(page, g, { x: g.x + 40, y: g.y + 10 }, true);
  const [locked] = await shapes(page);
  near(locked.width / locked.height, free.width / free.height, 0.01);
  expect(locked.width).toBeGreaterThan(free.width);
});

test('a shape turns with the rotate handle and with R and Shift+R', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags and keyboard');
  await openDoc(page);
  await arm(page, 'Rectangle');
  await clickPage(page, { x: 300, y: 300 }, info);
  const centre = centreOf((await shapeBoxes(page).boundingBox())!);
  const handle = centreOf((await page.locator('[data-handle="rotate"]').boundingBox())!);
  await dragScreen(page, handle, { x: centre.x + 120, y: centre.y }, true);
  expect((await shapes(page))[0].rotation).toBe(90);
  await page.keyboard.press('r');
  expect((await shapes(page))[0].rotation).toBe(180);
  await page.keyboard.press('Shift+R');
  await page.keyboard.press('Shift+R');
  expect((await shapes(page))[0].rotation).toBe(0);
});

test('drawing and moving a shape are each one undo step', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 220, y: 180 });
  const [drawn] = await shapes(page);
  // Drag its outline: one step, however many moves.
  const edge = await screenPoint(page, { x: 100, y: 140 });
  await dragScreen(page, { x: edge.x + 3, y: edge.y }, { x: edge.x + 63, y: edge.y + 40 });
  const [moved] = await shapes(page);
  near(moved.x, drawn.x + 60 / scale);
  near(moved.y, drawn.y + 40 / scale);
  const undo = topBar(page).getByRole('button', { name: 'Undo' });
  await undo.click();
  const [undone] = await shapes(page);
  near(undone.x, drawn.x, 0.01);
  near(undone.y, drawn.y, 0.01);
  await undo.click();
  expect(await objects(page)).toHaveLength(0);
  await topBar(page).getByRole('button', { name: 'Redo' }).click();
  expect(await shapes(page)).toHaveLength(1);
});

test('a saved file with a rectangle and an arrow reopens with both live', async ({ page, browser }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Rectangle');
  await dragOnPage(page, { x: 100, y: 100 }, { x: 220, y: 180 });
  await page.keyboard.press('Escape');
  await arm(page, 'Arrow');
  await dragOnPage(page, { x: 100, y: 300 }, { x: 300, y: 340 });
  const before = await objects(page);
  expect(before).toHaveLength(2);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(shapeBoxes(other)).toHaveCount(1);
    await expect(lineBoxes(other)).toHaveCount(1);
    const after = await objects(other);
    for (const was of before) {
      const now = after.find((o) => o.type === was.type)!;
      expect(now).toBeDefined();
      for (const key of ['x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2'] as const) {
        if (key in was) near((now as unknown as Record<string, number>)[key], (was as unknown as Record<string, number>)[key], 0.5);
      }
      expect(now).toMatchObject({ stroke: '#B3261E', thickness: 2 });
    }
  } finally {
    await other.context().close();
  }
});

/** A browser with nothing stored, set up like the project's own. */
async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const { defaultBrowserType: _, ...options } = info.project.use;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await captureSaves(page);
  return page;
}

test('the viewer scrolls normally with a shape tool armed', async ({ page }, info) => {
  test.skip(isTouch(info), 'wheel');
  await openDoc(page);
  await arm(page, 'Rectangle');
  const before = await viewerOf(page).evaluate((el) => el.scrollTop);
  const p = await screenPoint(page, { x: 300, y: 300 });
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, 200);
  await expect.poll(() => viewerOf(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  expect(await objects(page)).toHaveLength(0);
});
