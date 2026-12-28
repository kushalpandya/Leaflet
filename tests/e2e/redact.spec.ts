// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import type { PageObject, RedactObject, TextObject } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

// Drawing and editing redaction and whiteout boxes on a page. The model is read through the test hook
// (positions in points); every change goes through the UI. markup.pdf's page 1 has three Helvetica lines
// at x 72 (baselines at view y 122, 142 and 162). On screen a box only outlines what it will remove.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
const isPhone = (page: Page) => page.viewportSize()!.width < 768;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const boxesOf = async (page: Page) => (await objects(page)).filter((o): o is RedactObject => o.type === 'redact');

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const redactButton = (page: Page) => topBar(page).getByRole('button', { name: 'Redact', exact: true });
const selectButton = (page: Page) => topBar(page).getByRole('button', { name: 'Select', exact: true });
const undoButton = (page: Page) => topBar(page).getByRole('button', { name: 'Undo', exact: true });
const boxes = (page: Page) => page.locator('[data-item-type="redact"]');
const viewerOf = (page: Page) => page.getByRole('region', { name: 'Document pages' });
const barOf = (page: Page, kind: 'Redaction' | 'Whiteout') => page.getByRole('toolbar', { name: `${kind} format` });

async function openDoc(page: Page, name = 'markup.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function scaleOf(page: Page, index = 0): Promise<number> {
  return Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
}

/** The screen point of view-space point `at` on page 0. */
async function screenPoint(page: Page, at: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Redact, then `name` in its menu; with `double` the button is double-clicked first, so the tool stays armed. */
async function arm(page: Page, name: 'Redact' | 'Whiteout', { double = false } = {}): Promise<void> {
  if (double) await redactButton(page).dblclick();
  else await redactButton(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'true');
}

async function dragScreen(page: Page, a: { x: number; y: number }, b: { x: number; y: number }): Promise<void> {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

/** Drags from view-space `from` to `to` on page 0 with the mouse. */
async function dragOnPage(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await dragScreen(page, await screenPoint(page, from), await screenPoint(page, to));
}

/** Clicks (taps on touch devices) view-space `at` on page 0. */
async function clickPage(page: Page, at: { x: number; y: number }, info: TestInfo): Promise<void> {
  const p = await screenPoint(page, at);
  if (isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

/** Within one point. */
const near = (actual: number, expected: number, eps = 1) => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(eps);

/** Picks `name` in the pop-up the bar's `button` opens. */
async function pickColour(page: Page, bar: Locator, button: string, name: string): Promise<void> {
  await bar.getByRole('button', { name: button, exact: true }).click();
  await page.getByRole('dialog', { name: button, exact: true }).getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** The labels of the bar's controls as shown, in order. */
const barLabels = (bar: Locator) =>
  bar
    .locator('[data-item]')
    .evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getAttribute('aria-label')));

test('the Redact menu follows Comment and lists Redact then Whiteout', async ({ page }) => {
  await openDoc(page);
  const names = await topBar(page).getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names.slice(-2)).toEqual(['Comment', 'Redact']);
  await redactButton(page).click();
  const menu = page.getByRole('menu', { name: 'Remove content' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText(['Redact', 'Whiteout']);
  await expect(redactButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(redactButton(page)).toHaveAttribute('aria-haspopup', 'menu');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('keys in the menu move and pick, and never act on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await redactButton(page).focus();
  await page.keyboard.press('ArrowDown');
  const items = page.getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(redactButton(page)).toBeFocused();
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'true');
  // The second entry is Whiteout.
  await clickPage(page, { x: 300, y: 300 }, info);
  expect((await boxesOf(page)).map((o) => o.kind)).toEqual(['whiteout']);
});

test('a mouse drag with Redact draws a black box where dragged, selected and focused, and Undo removes it', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Redact');
  await dragOnPage(page, { x: 100, y: 200 }, { x: 260, y: 240 });
  const [box] = await boxesOf(page);
  expect(box.kind).toBe('redact');
  expect(box.fill).toBe('#000000');
  near(box.x, 100);
  near(box.y, 200);
  near(box.width, 160);
  near(box.height, 40);
  await expect(boxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(boxes(page)).toHaveAttribute('data-kind', 'redact');
  await expect(boxes(page)).toHaveAccessibleName('Redaction');
  await expect(boxes(page)).toBeFocused();
  // The tool returned to Select, and the drag's own click didn't deselect.
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(100);
  await expect(boxes(page)).toHaveAttribute('aria-pressed', 'true');
  await undoButton(page).click();
  await expect(boxes(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
});

test('a drag to any side draws the same box', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Redact');
  await dragOnPage(page, { x: 300, y: 300 }, { x: 200, y: 240 });
  let [box] = await boxesOf(page);
  near(box.x, 200);
  near(box.y, 240);
  near(box.width, 100);
  near(box.height, 60);
  await arm(page, 'Whiteout');
  await dragOnPage(page, { x: 450, y: 250 }, { x: 350, y: 330 });
  box = (await boxesOf(page))[1];
  expect(box.kind).toBe('whiteout');
  near(box.x, 350);
  near(box.y, 250);
  near(box.width, 100);
  near(box.height, 80);
});

test('a drag under 4 pt on a side is a click: the default box at the press point', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  await arm(page, 'Redact');
  // 6 px of travel is past the slop but under 4 pt high at any zoom up to 1.5.
  const a = await screenPoint(page, { x: 300, y: 300 });
  await dragScreen(page, a, { x: a.x + 60, y: a.y + Math.min(6, (3 * scale) / 2) });
  const [box] = await boxesOf(page);
  near(box.width, 96, 0.01);
  near(box.height, 16, 0.01);
  near(box.x + box.width / 2, 300);
  near(box.y + box.height / 2, 300);
});

test('a click with Whiteout places a 96 by 16 white box centred on it', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 300, y: 400 }, info);
  const [box] = await boxesOf(page);
  expect(box.kind).toBe('whiteout');
  expect(box.fill).toBe('#FFFFFF');
  near(box.width, 96, 0.01);
  near(box.height, 16, 0.01);
  // A tap lands on a whole device pixel, which is more than a point on a small screen.
  near(box.x + box.width / 2, 300, 2);
  near(box.y + box.height / 2, 400, 2);
  await expect(boxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(boxes(page)).toHaveAttribute('data-kind', 'whiteout');
  await expect(boxes(page)).toHaveAccessibleName('Whiteout');
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'false');
});

test('a click near the edge keeps the placed box on the page', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 10, y: 5 }, info);
  const [box] = await boxesOf(page);
  near(box.x, 0, 0.01);
  near(box.y, 0, 0.01);
  near(box.width, 96, 0.01);
});

test('a double-clicked Redact button keeps the tool for a second box; Escape disarms', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Redact', { double: true });
  await dragOnPage(page, { x: 60, y: 300 }, { x: 160, y: 330 });
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'true');
  await dragOnPage(page, { x: 260, y: 300 }, { x: 360, y: 330 });
  expect(await boxesOf(page)).toHaveLength(2);
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('a pen tap places the default box on release without any click, and a click that follows changes nothing', async ({ page }, info) => {
  test.skip(isTouch(info), 'dispatches the pointer events itself');
  await openDoc(page);
  await arm(page, 'Redact');
  const p = await screenPoint(page, { x: 300, y: 300 });
  await page.evaluate(
    ({ x, y }) => {
      const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
      const pointer = (type: string) =>
        layer.dispatchEvent(
          new PointerEvent(type, { pointerType: 'pen', pointerId: 52, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, clientX: x, clientY: y, bubbles: true, cancelable: true }),
        );
      pointer('pointerdown');
      pointer('pointerup');
      layer.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
    },
    { x: p.x, y: p.y },
  );
  await expect(boxes(page)).toHaveCount(1);
  await page.waitForTimeout(150);
  expect(await boxesOf(page)).toHaveLength(1);
  await expect(boxes(page)).toHaveAttribute('aria-pressed', 'true');
});

/** Draws a 120 by 80 pt Redact at (150, 300) and returns it. */
async function drawBig(page: Page): Promise<RedactObject> {
  await arm(page, 'Redact');
  await dragOnPage(page, { x: 150, y: 300 }, { x: 270, y: 380 });
  await expect(boxes(page)).toHaveCount(1);
  return (await boxesOf(page))[0];
}

test('with Select, dragging a box moves it in one undo step', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  const start = await drawBig(page);
  const middle = await screenPoint(page, { x: start.x + start.width / 2, y: start.y + start.height / 2 });
  await dragScreen(page, middle, { x: middle.x + 60, y: middle.y + 40 });
  const [moved] = await boxesOf(page);
  near(moved.x, start.x + 60 / scale);
  near(moved.y, start.y + 40 / scale);
  expect(moved.width).toBeCloseTo(start.width, 6);
  await undoButton(page).click();
  const [undone] = await boxesOf(page);
  near(undone.x, start.x, 0.01);
  near(undone.y, start.y, 0.01);
  // The step before is the drawing itself.
  await undoButton(page).click();
  expect(await objects(page)).toHaveLength(0);
});

test('a drag past the page edge keeps the box on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const start = await drawBig(page);
  const middle = await screenPoint(page, { x: start.x + start.width / 2, y: start.y + start.height / 2 });
  await dragScreen(page, middle, { x: middle.x - 3000, y: middle.y - 3000 });
  const [moved] = await boxesOf(page);
  near(moved.x, 0, 0.01);
  near(moved.y, 0, 0.01);
});

test('a corner handle resizes freely, one undo step, never under 4 pt, never flipping, and the handles are 44 px', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const scale = await scaleOf(page);
  const start = await drawBig(page);
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = page.locator(`[data-handle="${corner}"]`);
    const b = (await handle.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(43.9);
    expect(b.height).toBeGreaterThanOrEqual(43.9);
    await expect(handle).toHaveAttribute('title', /^Resize from /);
    await expect(handle).toHaveAttribute('aria-hidden', 'true');
  }
  await expect(page.locator('[data-handle="rotate"]')).toHaveCount(0);
  const grip = async (corner: string) => {
    const b = (await page.locator(`[data-handle="${corner}"]`).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  let g = await grip('se');
  await dragScreen(page, g, { x: g.x + 40, y: g.y + 10 });
  const [grown] = await boxesOf(page);
  near(grown.width, start.width + 40 / scale);
  near(grown.height, start.height + 10 / scale);
  near(grown.x, start.x, 0.01);
  near(grown.y, start.y, 0.01);
  // One step: Undo returns to the drawn size.
  await undoButton(page).click();
  const [undone] = await boxesOf(page);
  near(undone.width, start.width, 0.01);
  near(undone.height, start.height, 0.01);
  // The top left corner moves the origin and keeps the opposite corner.
  g = await grip('nw');
  await dragScreen(page, g, { x: g.x - 30, y: g.y - 20 });
  const [nw] = await boxesOf(page);
  near(nw.x, start.x - 30 / scale);
  near(nw.y, start.y - 20 / scale);
  near(nw.x + nw.width, start.x + start.width, 0.01);
  near(nw.y + nw.height, start.y + start.height, 0.01);
  // Dragged far past the opposite corner: the minimum, not a flip.
  g = await grip('se');
  await dragScreen(page, g, { x: g.x - 2000, y: g.y - 2000 });
  const [tiny] = await boxesOf(page);
  near(tiny.width, 4, 0.01);
  near(tiny.height, 4, 0.01);
  near(tiny.x, nw.x, 0.01);
  near(tiny.y, nw.y, 0.01);
});

/** Where each corner handle sits against its box: the offset of the handle's centre from the box's outer corner, and every handle's rectangle. */
async function cornerHandles(page: Page) {
  const box = (await boxes(page).boundingBox())!;
  const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const corner of ['nw', 'ne', 'sw', 'se']) rects[corner] = (await page.locator(`[data-handle="${corner}"]`).boundingBox())!;
  const centre = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  return {
    box,
    rects,
    offset: {
      nw: { x: centre(rects.nw).x - box.x, y: centre(rects.nw).y - box.y },
      ne: { x: centre(rects.ne).x - (box.x + box.width), y: centre(rects.ne).y - box.y },
      sw: { x: centre(rects.sw).x - box.x, y: centre(rects.sw).y - (box.y + box.height) },
      se: { x: centre(rects.se).x - (box.x + box.width), y: centre(rects.se).y - (box.y + box.height) },
    },
  };
}

test('the corner handles are centred on the outer corners of a big box', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await drawBig(page);
  for (const kind of ['redact', 'whiteout'] as const) {
    if (kind === 'whiteout') {
      await page.keyboard.press('Delete');
      await expect(boxes(page)).toHaveCount(0);
      await arm(page, 'Whiteout');
      await dragOnPage(page, { x: 150, y: 300 }, { x: 270, y: 380 });
      await expect(boxes(page)).toHaveCount(1);
    }
    const { offset, rects } = await cornerHandles(page);
    for (const corner of ['nw', 'ne', 'sw', 'se'] as const) {
      near(offset[corner].x, 0, 0.5);
      near(offset[corner].y, 0, 0.5);
      near(rects[corner].width, 44, 0.5);
      near(rects[corner].height, 44, 0.5);
    }
  }
});

test('on a box under two targets across each target moves out so the two on a side never overlap', async ({ page }, info) => {
  await openDoc(page);
  // The default box is 96 by 16 pt: under 44 px tall at every zoom (and, on a small screen, narrow too).
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 400 }, info);
  await expect(boxes(page)).toHaveCount(1);
  const { box, rects, offset } = await cornerHandles(page);
  const out = (side: number) => Math.max(0, 22 - side / 2);
  // Each target is out from the corner by what is missing.
  near(Math.abs(offset.nw.y), out(box.height), 0.6);
  near(Math.abs(offset.sw.y), out(box.height), 0.6);
  near(Math.abs(offset.nw.x), out(box.width), 0.6);
  near(Math.abs(offset.ne.x), out(box.width), 0.6);
  expect(box.height).toBeLessThan(44);
  expect(offset.nw.y).toBeLessThanOrEqual(0.5);
  expect(offset.sw.y).toBeGreaterThanOrEqual(-0.5);
  // Top and bottom targets are apart, left and right ones too.
  expect(rects.nw.y + rects.nw.height).toBeLessThanOrEqual(rects.sw.y + 0.5);
  expect(rects.ne.y + rects.ne.height).toBeLessThanOrEqual(rects.se.y + 0.5);
  expect(rects.nw.x + rects.nw.width).toBeLessThanOrEqual(rects.ne.x + 0.5);
  expect(rects.sw.x + rects.sw.width).toBeLessThanOrEqual(rects.se.x + 0.5);
});

test('arrow keys nudge a box 1 pt, Shift 10, R does nothing, and Delete removes it with focus going to the viewer', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  const start = await drawBig(page);
  await expect(boxes(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  let [box] = await boxesOf(page);
  near(box.x, start.x + 1, 0.01);
  near(box.y, start.y + 1, 0.01);
  await page.keyboard.press('Shift+ArrowLeft');
  [box] = await boxesOf(page);
  near(box.x, start.x - 9, 0.01);
  await page.keyboard.press('r');
  await page.keyboard.press('Shift+R');
  const after = (await boxesOf(page))[0];
  expect(after).toEqual(box);
  expect(Object.keys(after)).not.toContain('rotation');
  await page.keyboard.press('Delete');
  await expect(boxes(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
  await expect(viewerOf(page)).toBeFocused();
});

test('a Redact\'s bar holds Fill and Delete; its Fill is one undo step and the next Redact takes it', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 300 }, info);
  const bar = barOf(page, 'Redaction');
  await expect(bar).toBeVisible();
  expect(await barLabels(bar)).toEqual(['Fill', 'Delete redaction', ...(isPhone(page) ? ['Move up', 'Move down', 'Move left', 'Move right'] : [])]);
  const stops = await bar.locator('[data-item]').evaluateAll((els) => els.filter((el) => el.getAttribute('tabindex') === '0').map((el) => el.getAttribute('aria-label')));
  expect(stops).toEqual(['Fill']);
  await pickColour(page, bar, 'Fill', 'Blue');
  expect((await boxesOf(page))[0].fill).toBe('#1F4E8C');
  await undoButton(page).click();
  expect((await boxesOf(page))[0].fill).toBe('#000000');
  await topBar(page).getByRole('button', { name: 'Redo', exact: true }).click();
  expect((await boxesOf(page))[0].fill).toBe('#1F4E8C');
  // The next Redact takes the colour; a Whiteout stays white.
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 380 }, info);
  expect((await boxesOf(page)).map((o) => o.fill)).toEqual(['#1F4E8C', '#1F4E8C']);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 450, y: 380 }, info);
  expect((await boxesOf(page)).map((o) => o.fill)).toEqual(['#1F4E8C', '#1F4E8C', '#FFFFFF']);
});

test('a Whiteout\'s bar has Delete and no colour control', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 300, y: 300 }, info);
  const bar = barOf(page, 'Whiteout');
  await expect(bar).toBeVisible();
  expect(await barLabels(bar)).toEqual(['Delete whiteout', ...(isPhone(page) ? ['Move up', 'Move down', 'Move left', 'Move right'] : [])]);
  await expect(bar.getByRole('button', { name: 'Fill', exact: true })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Delete whiteout' }).click();
  await expect(boxes(page)).toHaveCount(0);
});

test('on phones the Move buttons nudge a box', async ({ page }, info) => {
  test.skip(!isTouch(info), 'phones and tablets');
  await openDoc(page);
  test.skip(!isPhone(page), 'Move is on narrow screens only');
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 300 }, info);
  const [start] = await boxesOf(page);
  await barOf(page, 'Redaction').getByRole('button', { name: 'Move right' }).click();
  near((await boxesOf(page))[0].x, start.x + 1, 0.01);
});

test('the preview never hides the page: text under a Redact box still shows through its tint', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags and screenshots');
  // The whole page on screen, so an element screenshot covers all of it.
  await page.setViewportSize({ width: 800, height: 1300 });
  await openDoc(page);
  await arm(page, 'Redact');
  // Over the first line of text (baseline at view y 122).
  await dragOnPage(page, { x: 60, y: 100 }, { x: 300, y: 130 });
  await expect(boxes(page)).toHaveCount(1);
  // Pointer away, so no hover state is in the shot.
  await page.mouse.move(5, 5);
  const grid: { x: number; y: number }[] = [];
  for (let x = 80; x < 280; x += 1.5) for (let y = 108; y < 126; y += 2) grid.push({ x, y });
  const px = await pixelsAt(page, grid);
  const level = px.map((p) => Math.max(...p));
  // Black text stays dark, and the paper takes only 35% of black (about 166), never the solid fill (0).
  expect(Math.min(...level)).toBeLessThanOrEqual(90);
  expect(Math.max(...level)).toBeGreaterThanOrEqual(140);
  expect(Math.max(...level)).toBeLessThanOrEqual(200);
});

/** The page's pixels at view-space `points`, read from a real screenshot, so what is measured is what the browser composited. */
async function pixelsAt(page: Page, points: { x: number; y: number }[]): Promise<number[][]> {
  const shot = await page.locator('[data-page="0"]').screenshot({ animations: 'disabled' });
  const scale = await scaleOf(page);
  return page.evaluate(
    async ({ b64, points, scale }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bitmap, 0, 0);
      const el = document.querySelector('[data-page="0"]')!.getBoundingClientRect();
      const ratio = bitmap.width / el.width;
      return points.map((p) => [...ctx.getImageData(Math.round(p.x * scale * ratio), Math.round(p.y * scale * ratio), 1, 1).data.slice(0, 3)]);
    },
    { b64: shot.toString('base64'), points, scale },
  );
}

test('the preview look: a Redact is outlined in its fill, a Whiteout dashed and nearly white', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 300 }, info);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 450, y: 380 }, info);
  const look = (kind: string) =>
    page.locator(`[data-item-type="redact"][data-kind="${kind}"]`).evaluate((el) => {
      const s = getComputedStyle(el);
      return { borderStyle: s.borderTopStyle, border: (el as HTMLElement).style.border, shadow: s.boxShadow, background: s.backgroundColor };
    });
  const redact = await look('redact');
  expect(redact.borderStyle).toBe('solid');
  expect(redact.border).toContain('2px solid');
  expect(redact.shadow).toContain('1px');
  expect(redact.background).not.toBe('rgb(0, 0, 0)');
  const whiteout = await look('whiteout');
  expect(whiteout.borderStyle).toBe('dashed');
  expect(whiteout.border).toContain('1.5px dashed');
  expect(whiteout.background).toMatch(/rgba\(255, 255, 255, 0\.85\)|color\(srgb 1 1 1 \/ 0\.85\)/);
});

test('with the Text tool a click inside a Whiteout types over it; the box stays', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 300, y: 300 }, info);
  await topBar(page).getByRole('button', { name: 'Text', exact: true }).click();
  await clickPage(page, { x: 300, y: 300 }, info);
  await page.keyboard.type('over');
  const all = await objects(page);
  expect(all.map((o) => o.type)).toEqual(['redact', 'text']);
  expect((all[1] as TextObject).text).toBe('over');
  await expect(boxes(page)).toHaveCount(1);
});

test('with Redact armed, a finger swipe scrolls and adds nothing; a tap places the default box', async ({ page }, info) => {
  test.skip(!isTouch(info), 'finger touches');
  await openDoc(page);
  await arm(page, 'Redact');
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
      return { prevented, touchAction: style.touchAction };
    },
    { x: from.x, y: from.y },
  );
  // Nothing the browser would need to do for a scroll was cancelled, and the layer allows panning.
  expect(outcome.prevented).toEqual([false, false, false, false]);
  expect(outcome.touchAction).not.toBe('none');
  await page.waitForTimeout(100);
  expect(await objects(page)).toHaveLength(0);
  await expect(page.locator('[data-page="0"] .preview')).toHaveCount(0);
  await expect(redactButton(page)).toHaveAttribute('aria-pressed', 'true');
  // A tap places the default box.
  await page.touchscreen.tap(from.x, from.y);
  const [box] = await boxesOf(page);
  near(box.width, 96, 0.01);
  near(box.height, 16, 0.01);
  // A tap lands on a whole device pixel, which is more than a point on a small screen.
  near(box.x + box.width / 2, 300, 2);
  near(box.y + box.height / 2, 400, 2);
});

test('with a tool armed, a selected box\'s handles take no presses; with Select they do', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  await arm(page, 'Redact', { double: true });
  await clickPage(page, { x: 300, y: 300 }, info);
  await expect(boxes(page)).toHaveAttribute('aria-pressed', 'true');
  const handles = page.locator('[data-handle]');
  expect(await handles.evaluateAll((els) => els.map((el) => getComputedStyle(el).pointerEvents))).toEqual(Array(4).fill('none'));
  await selectButton(page).click();
  expect(await handles.evaluateAll((els) => els.map((el) => getComputedStyle(el).pointerEvents))).toEqual(Array(4).fill('auto'));
});

test('a box comes back from a reload as it was', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 200, y: 300 }, info);
  await arm(page, 'Whiteout');
  await clickPage(page, { x: 400, y: 380 }, info);
  const saved = await objects(page);
  expect(saved.map((o) => o.type)).toEqual(['redact', 'redact']);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(boxes(page)).toHaveCount(2);
  expect(await objects(page)).toEqual(saved);
  await expect(page.locator('[data-item-type="redact"][data-kind="whiteout"]')).toHaveCount(1);
});

test('the viewer scrolls normally with Redact armed', async ({ page }, info) => {
  test.skip(isTouch(info), 'wheel');
  await openDoc(page);
  await arm(page, 'Redact');
  const viewer = viewerOf(page);
  const before = await viewer.evaluate((el) => el.scrollTop);
  const at = await screenPoint(page, { x: 300, y: 400 });
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => viewer.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  expect(await objects(page)).toHaveLength(0);
});

// Saving with boxes: the warning, and what the saved file holds.

const saveButton = (page: Page) => topBar(page).getByRole('button', { name: 'Save', exact: true });
const warning = (page: Page) => page.getByRole('dialog', { name: 'Save with redactions?' });
const savedCount = (page: Page) => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length);

/** Presses Save, then Save in the warning, and returns the saved file's bytes. */
async function saveThroughWarning(page: Page): Promise<Uint8Array> {
  const count = await savedCount(page);
  await saveButton(page).click();
  await warning(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(warning(page)).toHaveCount(0);
  await expect.poll(() => savedCount(page)).toBe(count + 1);
  const bytes = await page.evaluate(async () => {
    const saved = (window as unknown as { __saved: Blob[] }).__saved;
    return [...new Uint8Array(await saved[saved.length - 1].arrayBuffer())];
  });
  return new Uint8Array(bytes);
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

/** A browser with nothing stored, set up like the project's own. */
async function freshPage(browser: Browser, info: TestInfo): Promise<Page> {
  const { defaultBrowserType: _, ...options } = info.project.use;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await captureSaves(page);
  return page;
}

/** Places a text box with the Text tool at view-space `at` and types `text` into it, then ends typing. */
async function addText(page: Page, at: { x: number; y: number }, text: string, info: TestInfo): Promise<void> {
  await topBar(page).getByRole('button', { name: 'Text', exact: true }).click();
  await clickPage(page, at, info);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type(text);
  // Once to end typing, once more to deselect, so no format bar floats over what is drawn next.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Text box' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: 'Text format' })).toHaveCount(0);
}

/** Arms `kind` and drags a box from view-space `from` to `to` with the mouse. */
async function drawBox(page: Page, kind: 'Redact' | 'Whiteout', from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await arm(page, kind);
  await dragOnPage(page, from, to);
}

test('Save with a box asks first, names no items when nothing is under it, and Cancel saves nothing', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 300 }, info);
  await expect(boxes(page)).toHaveCount(1);
  await saveButton(page).click();
  const dialog = warning(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Redact and Whiteout remove what is under them from the saved file for good');
  await expect(dialog).not.toContainText('you added under them');
  await expect(dialog).toHaveAccessibleDescription(/can't be undone in the saved file/);
  await expect(dialog.getByRole('button')).toHaveText(['Cancel', 'Save']);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  for (const b of await dialog.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(saveButton(page)).toBeFocused();
  await page.waitForTimeout(300);
  expect(await savedCount(page)).toBe(0);
  // The box is still there, and Save asks again; its own button saves once.
  await expect(boxes(page)).toHaveCount(1);
  const bytes = await saveThroughWarning(page);
  expect(bytes.length).toBeGreaterThan(0);
  expect(await savedCount(page)).toBe(1);
  await expect(saveButton(page)).toBeFocused();
});

test('Escape and a press on the backdrop close the warning without saving; keys typed in it never reach the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard and backdrop presses');
  await openDoc(page);
  await arm(page, 'Redact');
  await clickPage(page, { x: 300, y: 300 }, info);
  await expect(boxes(page)).toBeFocused();
  await saveButton(page).click();
  await expect(warning(page)).toBeVisible();
  // Delete would remove the selected box if it reached the page.
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('r');
  await expect(warning(page)).toBeVisible();
  expect(await boxesOf(page)).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(warning(page)).toHaveCount(0);
  await expect(saveButton(page)).toBeFocused();
  await saveButton(page).click();
  await expect(warning(page)).toBeVisible();
  await page.mouse.click(3, 3);
  await expect(warning(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(await savedCount(page)).toBe(0);
  expect(await boxesOf(page)).toHaveLength(1);
});

test('the warning names the added items a box cuts', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await addText(page, { x: 100, y: 250 }, 'hello', info);
  await drawBox(page, 'Redact', { x: 90, y: 240 }, { x: 220, y: 280 });
  await saveButton(page).click();
  await expect(warning(page)).toContainText("1 item you added under them will become part of the page and can't be edited again.");
});

test('the warning counts several cut items', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await addText(page, { x: 100, y: 250 }, 'one', info);
  await addText(page, { x: 100, y: 330 }, 'two', info);
  await drawBox(page, 'Redact', { x: 90, y: 240 }, { x: 220, y: 370 });
  await saveButton(page).click();
  await expect(warning(page)).toContainText("2 items you added under them will become part of the page and can't be edited again.");
});

test('a document without boxes saves at once, with no dialog', async ({ page }) => {
  await openDoc(page);
  const bytes = await savedBytes(page);
  expect(bytes.length).toBeGreaterThan(0);
  await expect(warning(page)).toHaveCount(0);
});

test('a Redact over "quick brown" removes it from the saved file, keeps the rest, and the box does not reopen', async ({ page, browser }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await drawBox(page, 'Redact', { x: 94, y: 108 }, { x: 162, y: 128 });
  const bytes = await saveThroughWarning(page);
  const text = textOf(bytes);
  expect(text).not.toContain('quick');
  expect(text).not.toContain('brown');
  expect(text).not.toContain('quic');
  expect(text).toContain('The');
  expect(text).toContain('fox jumps');
  expect(text).toContain('over the lazy dog again');
  expect(text).toContain('Third line of text here');

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    expect(await objects(other)).toEqual([]);
    await expect(boxes(other)).toHaveCount(0);
  } finally {
    await other.context().close();
  }
});

test('text typed over a Whiteout is kept and reopens live; the text under it is gone', async ({ page, browser }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await drawBox(page, 'Whiteout', { x: 116, y: 130 }, { x: 142, y: 149 });
  await addText(page, { x: 118, y: 133 }, 'busy', info);
  await saveButton(page).click();
  // The text box came after the whiteout, so nothing is cut.
  await expect(warning(page)).not.toContainText('you added under them');
  await warning(page).getByRole('button', { name: 'Cancel' }).click();
  const bytes = await saveThroughWarning(page);
  const text = textOf(bytes);
  expect(text).toContain('busy');
  expect(text).not.toContain('lazy');
  expect(text).not.toContain('laz');
  expect(text).toContain('over the');
  expect(text).toContain('dog again');

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    const after = await objects(other);
    expect(after.map((o) => o.type)).toEqual(['text']);
    expect((after[0] as TextObject).text).toBe('busy');
    await expect(boxes(other)).toHaveCount(0);
  } finally {
    await other.context().close();
  }
});
