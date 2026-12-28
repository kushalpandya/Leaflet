// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { PageObject, PenObject } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

// Drawing with the pen and the highlighter. The model is read through the test hook (positions in
// points); every change goes through the UI. markup.pdf's page 1 has three lines of text at the top
// (view y 110 to 170) and a black square at view x 300..400, y 442..542.

// "Ready to work offline" and the install hint come and go above the pages, which would move what is measured.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
const isPhone = (page: Page) => page.viewportSize()!.width < 768;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const pens = async (page: Page) => (await objects(page)).filter((o): o is PenObject => o.type === 'pen');

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const button = (page: Page, name: string) => topBar(page).getByRole('button', { name, exact: true });
const penButton = (page: Page) => button(page, 'Pen');
const highlighterButton = (page: Page) => button(page, 'Highlighter');
const selectButton = (page: Page) => button(page, 'Select');
const penBoxes = (page: Page) => page.locator('[data-item-type="pen"]');

/** Opens a fixture and waits for page 1 to render. */
async function openDoc(page: Page, name = 'markup.pdf'): Promise<void> {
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

type Pt = { x: number; y: number };

/** Draws one stroke through the view-space `points` on page 0 with the mouse, in steps. */
async function stroke(page: Page, points: Pt[]): Promise<void> {
  const screen = await Promise.all(points.map((p) => screenPoint(page, p)));
  await page.mouse.move(screen[0].x, screen[0].y);
  await page.mouse.down();
  for (const p of screen.slice(1)) await page.mouse.move(p.x, p.y, { steps: 5 });
  await page.mouse.up();
}

/** A stroke from `a` to `b`. */
async function drag(page: Page, a: Pt, b: Pt): Promise<void> {
  await stroke(page, [a, b]);
}

async function dragScreen(page: Page, a: Pt, b: Pt): Promise<void> {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

const centreOf = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** Within one point. */
const near = (actual: number, expected: number, eps = 1) => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(eps);

/** Picks `name` in the pop-up the bar's `buttonName` opens. */
async function pickColour(page: Page, bar: Locator, buttonName: string, name: string): Promise<void> {
  await bar.getByRole('button', { name: buttonName, exact: true }).click();
  await page.getByRole('dialog', { name: buttonName, exact: true }).getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function pickWeight(page: Page, bar: Locator, weight: string): Promise<void> {
  await bar.getByRole('button', { name: /^Thickness/ }).click();
  await page.getByRole('option', { name: weight, exact: true }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

const optionsBar = (page: Page, name = 'Pen options') => page.getByRole('toolbar', { name });
const drawingBar = (page: Page) => page.getByRole('toolbar', { name: 'Drawing format' });

/** The labels of the bar's controls as shown, in order. */
const barLabels = (bar: Locator) =>
  bar
    .locator('[data-item]')
    .evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getAttribute('aria-label')));

test('the tools row holds Pen then Highlighter after Shapes', async ({ page }) => {
  await openDoc(page);
  const names = await topBar(page).getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names).toEqual(['Undo', 'Redo', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact']);
  const [shapes, pen, highlighter] = await Promise.all(['Shapes', 'Pen', 'Highlighter'].map(async (n) => (await button(page, n).boundingBox())!));
  expect(pen.x).toBeGreaterThan(shapes.x);
  expect(highlighter.x).toBeGreaterThan(pen.x);
  for (const b of [pen, highlighter]) {
    expect(b.width).toBeGreaterThanOrEqual(43.9);
    expect(b.height).toBeGreaterThanOrEqual(43.9);
  }
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'false');
  await penButton(page).click();
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'false');
  // Pressing it again returns to Select.
  await penButton(page).click();
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('Pen and Highlighter are disabled while another tab edits the document', async ({ page, context }) => {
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
  for (const name of ['Pen', 'Highlighter']) {
    const b = topBar(other).getByRole('button', { name, exact: true });
    await expect(b).toHaveAttribute('aria-disabled', 'true');
    // Playwright waits for an aria-disabled button to be enabled: press it anyway.
    await b.click({ force: true });
    await expect(b).toHaveAttribute('aria-pressed', 'false');
  }
  await expect(other.getByRole('toolbar', { name: /options$/ })).toHaveCount(0);
});

test('P arms the Pen and H the Highlighter; the keys toggle and Escape returns to Select', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await page.keyboard.press('p');
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(optionsBar(page)).toBeVisible();
  await page.keyboard.press('h');
  await expect(highlighterButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(optionsBar(page, 'Highlighter options')).toBeVisible();
  await expect(optionsBar(page)).toHaveCount(0);
  await page.keyboard.press('h');
  await expect(highlighterButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('p');
  await page.keyboard.press('Escape');
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(selectButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('toolbar', { name: /options$/ })).toHaveCount(0);
});

test('the options bars hold a colour and a weight, with the tool\'s own palette and weights', async ({ page }) => {
  await openDoc(page);
  await penButton(page).click();
  const bar = optionsBar(page);
  await expect(bar).toBeVisible();
  expect(await barLabels(bar)).toEqual(['Colour', 'Thickness, 2 pt']);
  // One Tab stop (the colour), the weight reached by arrows.
  const stops = await bar.locator('[data-item]').evaluateAll((els) => els.filter((el) => el.getAttribute('tabindex') === '0').map((el) => el.getAttribute('aria-label')));
  expect(stops).toEqual(['Colour']);
  await bar.getByRole('button', { name: 'Colour', exact: true }).click();
  const swatches = page.getByRole('dialog', { name: 'Colour', exact: true }).locator('.swatch');
  expect(await swatches.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Roast', 'Black', 'White', 'Caramel', 'Sage', 'Red', 'Blue', 'Sand']);
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: /^Thickness/ }).click();
  const weights = page.getByRole('listbox', { name: 'Thickness' }).getByRole('option');
  expect(await weights.evaluateAll((els) => els.map((el) => el.textContent?.trim()))).toEqual(['1 pt', '2 pt', '3 pt', '5 pt', '8 pt']);
  await page.keyboard.press('Escape');

  await highlighterButton(page).click();
  const marker = optionsBar(page, 'Highlighter options');
  await expect(marker).toBeVisible();
  expect(await barLabels(marker)).toEqual(['Colour', 'Thickness, 12 pt']);
  await marker.getByRole('button', { name: 'Colour', exact: true }).click();
  const markerSwatches = page.getByRole('dialog', { name: 'Colour', exact: true }).locator('.swatch');
  expect(await markerSwatches.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Yellow', 'Green', 'Pink', 'Light blue', 'Orange']);
  await page.keyboard.press('Escape');
  await marker.getByRole('button', { name: /^Thickness/ }).click();
  const markerWeights = page.getByRole('listbox', { name: 'Thickness' }).getByRole('option');
  expect(await markerWeights.evaluateAll((els) => els.map((el) => el.textContent?.trim()))).toEqual(['6 pt', '9 pt', '12 pt', '18 pt', '24 pt']);
});

test('the options bar floats centred 8 px under the top of the pages on wide screens, and docks above the tools on phones', async ({ page }) => {
  await openDoc(page);
  await penButton(page).click();
  const bar = optionsBar(page);
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  if (isPhone(page)) {
    // As the format bar docks: full width, directly over the bottom tool row.
    const tools = (await page.locator('.tools').boundingBox())!;
    near(box.x, 0, 0.5);
    near(box.width, page.viewportSize()!.width, 0.5);
    near(box.y + box.height, tools.y, 1);
    for (const b of await bar.locator('[data-item]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()))) {
      expect(b.height).toBeGreaterThanOrEqual(43.9);
    }
  } else {
    const view = (await page.getByRole('region', { name: 'Document pages' }).boundingBox())!;
    near(box.y, view.y + 8, 1);
    near(box.x + box.width / 2, view.x + view.width / 2, 2);
    expect(box.height).toBeLessThan(56);
  }
});

test('arming the Pen while a text box is being typed in ends typing and clears the selection', async ({ page }, info) => {
  test.skip(isTouch(info), 'typing');
  await openDoc(page);
  await button(page, 'Text').click();
  const at = await screenPoint(page, { x: 150, y: 300 });
  await page.mouse.click(at.x, at.y);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type('Hello');
  await expect(page.getByRole('toolbar', { name: 'Text format' })).toBeVisible();
  await penButton(page).click();
  await expect(page.getByRole('toolbar', { name: 'Text format' })).toHaveCount(0);
  await expect(optionsBar(page)).toBeVisible();
  const [text] = await objects(page);
  expect(text).toMatchObject({ type: 'text', text: 'Hello' });
});

test('a mouse drag with the Pen draws one pen object; a second drag joins it; Undo takes only the second stroke', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await penButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 260, y: 300 });
  let [first] = await pens(page);
  expect(first).toMatchObject({ type: 'pen', highlighter: false, color: '#2A1E17', thickness: 2, rotation: 0, page: 0 });
  expect(first.strokes).toHaveLength(1);
  // The box holds the drag's points, padded by the largest radius (1.5 pt at 2 pt).
  near(first.x, 100 - 1.5, 0.6);
  near(first.y, 250 - 1.5, 0.6);
  near(first.x + first.width, 260 + 1.5, 0.6);
  near(first.y + first.height, 300 + 1.5, 0.6);
  // Nothing is selected, and the tool stays armed.
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(penButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(drawingBar(page)).toHaveCount(0);

  await drag(page, { x: 100, y: 330 }, { x: 260, y: 380 });
  let all = await pens(page);
  expect(all).toHaveLength(1);
  [first] = all;
  expect(first.strokes).toHaveLength(2);
  near(first.y + first.height, 380 + 1.5, 0.6);
  await expect(penBoxes(page)).toHaveCount(1);

  const undo = button(page, 'Undo');
  await undo.click();
  all = await pens(page);
  expect(all).toHaveLength(1);
  expect(all[0].strokes).toHaveLength(1);
  near(all[0].y + all[0].height, 300 + 1.5, 0.6);
  await button(page, 'Redo').click();
  expect((await pens(page))[0].strokes).toHaveLength(2);

  // A new colour in Pen options starts a new object for the next stroke.
  await pickColour(page, optionsBar(page), 'Colour', 'Blue');
  await drag(page, { x: 300, y: 250 }, { x: 400, y: 300 });
  all = await pens(page);
  expect(all).toHaveLength(2);
  expect(all[0].color).toBe('#2A1E17');
  expect(all[1]).toMatchObject({ color: '#1F4E8C', thickness: 2 });
  expect(all[0].strokes).toHaveLength(2);
  // And a weight: another new object.
  await pickWeight(page, optionsBar(page), '5 pt');
  await drag(page, { x: 300, y: 330 }, { x: 400, y: 380 });
  all = await pens(page);
  expect(all).toHaveLength(3);
  expect(all[2]).toMatchObject({ color: '#1F4E8C', thickness: 5 });
});

test('a press that never moves leaves a dot, and a stroke at the page edge stays on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  await penButton(page).click();
  const p = await screenPoint(page, { x: 200, y: 400 });
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
  const [dot] = await pens(page);
  expect(dot.strokes[0].points).toHaveLength(1);
  near(dot.width, 12, 0.01);
  near(dot.height, 12, 0.01);
  near(dot.x + dot.width / 2, 200, 0.6);
  near(dot.y + dot.height / 2, 400, 0.6);
  // No second object from the click that followed the press.
  await page.waitForTimeout(100);
  expect(await objects(page)).toHaveLength(1);
});

test('two crossing highlighter drags make one object, and the crossing is the same colour as the strokes', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags and screenshots');
  // The whole page on screen, so an element screenshot covers all of it.
  await page.setViewportSize({ width: 800, height: 1300 });
  await openDoc(page);
  await highlighterButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 300, y: 250 });
  await drag(page, { x: 200, y: 200 }, { x: 200, y: 300 });
  const all = await pens(page);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatchObject({ highlighter: true, color: '#FFE45C', thickness: 12 });
  expect(all[0].strokes).toHaveLength(2);
  // Each stroke is still its own step.
  await button(page, 'Undo').click();
  expect((await pens(page))[0].strokes).toHaveLength(1);
  await button(page, 'Redo').click();
  await page.mouse.move(5, 5);

  const crossing = await pixelAt(page, [{ x: 200, y: 250 }, { x: 150, y: 250 }, { x: 250, y: 250 }, { x: 200, y: 220 }]);
  const [at, away, awayRight, awayUp] = crossing;
  for (const other of [away, awayRight, awayUp]) {
    for (let c = 0; c < 3; c++) near(at[c], other[c], 6);
  }
  // It is yellow on white, not white: red high, blue well under it.
  expect(at[0]).toBeGreaterThan(240);
  expect(at[2]).toBeLessThan(140);
});

test('a highlighter stroke across the black square leaves it dark, and tints the paper', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags and screenshots');
  // The whole page on screen, so an element screenshot covers all of it.
  await page.setViewportSize({ width: 800, height: 1300 });
  await openDoc(page);
  await highlighterButton(page).click();
  await drag(page, { x: 250, y: 492 }, { x: 450, y: 492 });
  const [inSquare, onPaper] = await pixelAt(page, [{ x: 350, y: 492 }, { x: 270, y: 492 }]);
  for (let c = 0; c < 3; c++) expect(inSquare[c], `channel ${c} on the square`).toBeLessThanOrEqual(40);
  expect(onPaper[0]).toBeGreaterThan(240);
  expect(onPaper[2]).toBeLessThan(140);
});

/**
 * The page's pixels at view-space `points`, read from a real screenshot, so what is measured is what the
 * browser composited (the highlighter's blend with the rendered page included).
 */
async function pixelAt(page: Page, points: Pt[]): Promise<number[][]> {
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
      // The screenshot is the element at device pixels: its width over the element's CSS width.
      const el = document.querySelector('[data-page="0"]')!.getBoundingClientRect();
      const ratio = bitmap.width / el.width;
      return points.map((p) => [...ctx.getImageData(Math.round(p.x * scale * ratio), Math.round(p.y * scale * ratio), 1, 1).data.slice(0, 3)]);
    },
    { b64: shot.toString('base64'), points, scale },
  );
}

test('with the Pen or Highlighter armed, a finger\'s pointer and touch events are not cancelled, so the page scrolls; nothing is added', async ({ page }, info) => {
  test.skip(!isTouch(info), 'finger touches');
  await openDoc(page);
  for (const [name, tool] of [['Pen', 'pen'], ['Highlighter', 'highlighter']] as const) {
    await button(page, name).click();
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'true');
    const from = await screenPoint(page, { x: 300, y: 400 });
    // Playwright can't swipe a finger natively: send the events one would (a touch pointer's drag, and its touches).
    const outcome = await page.evaluate(
      ({ x, y }) => {
        const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
        const prevented: boolean[] = [];
        const pointer = (type: string, dy: number) => {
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
        const touch = (type: string) => {
          const e = new Event(type, { bubbles: true, cancelable: true });
          layer.dispatchEvent(e);
          prevented.push(e.defaultPrevented);
        };
        pointer('pointerdown', 0);
        touch('touchstart');
        pointer('pointermove', -40);
        touch('touchmove');
        pointer('pointermove', -120);
        touch('touchmove');
        pointer('pointerup', -120);
        const style = getComputedStyle(layer);
        return { prevented, touchAction: style.touchAction };
      },
      { x: from.x, y: from.y },
    );
    expect(outcome.prevented, tool).toEqual(Array(7).fill(false));
    expect(outcome.touchAction).not.toBe('none');
    await page.waitForTimeout(100);
    expect(await objects(page), tool).toHaveLength(0);
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'true');
  }
});

test('a pen\'s touches are cancelled only while its stroke is in progress, and the stroke is drawn', async ({ page }) => {
  await openDoc(page);
  await penButton(page).click();
  const a = await screenPoint(page, { x: 100, y: 250 });
  const b = await screenPoint(page, { x: 220, y: 320 });
  const result = await page.evaluate(
    ({ a, b }) => {
      const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
      const pointer = (type: string, p: { x: number; y: number }, pressure: number) =>
        layer.dispatchEvent(
          new PointerEvent(type, {
            pointerType: 'pen',
            pointerId: 52,
            isPrimary: true,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: p.x,
            clientY: p.y,
            pressure,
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
      pointer('pointerdown', a, 0.2);
      const during = [touch('touchstart'), touch('touchmove')];
      pointer('pointermove', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 1);
      pointer('pointermove', b, 0.6);
      pointer('pointerup', b, 0);
      const after = touch('touchmove');
      return { before, during, after };
    },
    { a, b },
  );
  expect(result).toEqual({ before: false, during: [true, true], after: false });
  const [drawn] = await pens(page);
  expect(drawn.strokes).toHaveLength(1);
  // A pen's pressure is kept (and the pen's width follows it).
  const pressures = drawn.strokes[0].points.map((p) => p[2]);
  expect(Math.max(...pressures)).toBeGreaterThan(0.9);
  expect(Math.min(...pressures)).toBeLessThan(0.3);
});

test('a drawn loop around a text box leaves the text clickable; its ink is the drawing\'s', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse');
  await openDoc(page);
  await button(page, 'Text').click();
  const at = await screenPoint(page, { x: 200, y: 300 });
  await page.mouse.click(at.x, at.y);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type('One');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const textBox = page.locator('.text-box');
  await expect(textBox).toHaveAttribute('aria-pressed', 'false');
  const box = (await textBox.boundingBox())!;

  // A large loop around it, drawn with the Pen (not over the text).
  await penButton(page).click();
  await stroke(page, [{ x: 120, y: 250 }, { x: 320, y: 250 }, { x: 320, y: 380 }, { x: 120, y: 380 }, { x: 120, y: 250 }]);
  const [loop] = await pens(page);
  expect(loop.width).toBeGreaterThan(190);
  expect(loop.height).toBeGreaterThan(120);
  await selectButton(page).click();
  // Inside the loop, on the text: the text box takes the click, not the drawing's empty box.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(textBox).toHaveAttribute('aria-pressed', 'true');
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'false');
  // On the ink (the loop's top edge): the drawing.
  const onInk = await screenPoint(page, { x: 220, y: 250 });
  await page.mouse.click(onInk.x, onInk.y);
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(textBox).toHaveAttribute('aria-pressed', 'false');
  // Within the hit margin (the ink stroked 12 px wide) but not on the ink: still the drawing.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(textBox).toHaveAttribute('aria-pressed', 'true');
  const scale = await scaleOf(page);
  const nearInk = await screenPoint(page, { x: 220, y: 250 + 4 / scale });
  await page.mouse.click(nearInk.x, nearInk.y);
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  // Past it, the empty page: nothing is selected (the box inside the loop takes no press of its own).
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const farInk = await screenPoint(page, { x: 500, y: 420 });
  await page.mouse.click(farInk.x, farInk.y);
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(textBox).toHaveAttribute('aria-pressed', 'false');
});

test('with Select a drawing drags, resizes from a corner with its proportions and weight kept, rotates with R and goes with Delete', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse and keyboard');
  await openDoc(page);
  const scale = await scaleOf(page);
  await penButton(page).click();
  await stroke(page, [{ x: 100, y: 200 }, { x: 200, y: 260 }, { x: 300, y: 300 }]);
  await selectButton(page).click();
  const mid = await screenPoint(page, { x: 200, y: 260 });
  await page.mouse.click(mid.x, mid.y);
  await expect(penBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Drawing', exact: true })).toHaveAttribute('data-item-type', 'pen');
  const [start] = await pens(page);

  // Drag by the ink: one step.
  await dragScreen(page, mid, { x: mid.x + 60, y: mid.y + 40 });
  const [moved] = await pens(page);
  near(moved.x, start.x + 60 / scale);
  near(moved.y, start.y + 40 / scale);
  near(moved.width, start.width, 0.01);

  // A corner handle: proportions kept, weight unchanged.
  const grip = centreOf((await page.locator('[data-handle="se"]').boundingBox())!);
  await dragScreen(page, grip, { x: grip.x + 50, y: grip.y + 5 });
  const [sized] = await pens(page);
  near(sized.width / sized.height, moved.width / moved.height, 0.01);
  expect(sized.width).toBeGreaterThan(moved.width);
  expect(sized.thickness).toBe(2);
  expect(sized.highlighter).toBe(false);
  near(sized.x, moved.x, 0.01);
  near(sized.y, moved.y, 0.01);

  // R turns it a quarter, Shift+R back.
  await page.keyboard.press('r');
  expect((await pens(page))[0].rotation).toBe(90);
  await page.keyboard.press('Shift+R');
  expect((await pens(page))[0].rotation).toBe(0);

  // Each gesture was one step: undo walks back resize, then move.
  await button(page, 'Undo').click();
  await button(page, 'Undo').click();
  await button(page, 'Undo').click();
  await button(page, 'Undo').click();
  const [undone] = await pens(page);
  near(undone.x, start.x, 0.01);
  near(undone.width, start.width, 0.01);

  await button(page, 'Redo').click();
  await button(page, 'Redo').click();
  await button(page, 'Redo').click();
  await button(page, 'Redo').click();
  await page.keyboard.press('Delete');
  await expect(penBoxes(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
});

test('the drawing\'s bar holds colour, thickness, rotation and delete; each change is one undo step and the next stroke takes the style', async ({ page }, info) => {
  await openDoc(page);
  await penButton(page).click();
  if (isTouch(info)) {
    // No mouse drags on touch devices: a pen's stroke is simulated by the test hook-free route below.
    const a = await screenPoint(page, { x: 100, y: 250 });
    const b = await screenPoint(page, { x: 260, y: 320 });
    await page.evaluate(
      ({ a, b }) => {
        const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
        const send = (type: string, p: { x: number; y: number }) =>
          layer.dispatchEvent(
            new PointerEvent(type, { pointerType: 'pen', pointerId: 9, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: p.x, clientY: p.y, pressure: 0.5, bubbles: true, cancelable: true }),
          );
        send('pointerdown', a);
        send('pointermove', { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        send('pointermove', b);
        send('pointerup', b);
      },
      { a, b },
    );
  } else {
    await drag(page, { x: 100, y: 250 }, { x: 260, y: 320 });
  }
  await expect.poll(async () => (await pens(page)).length).toBe(1);
  await selectButton(page).click();
  const onInk = await screenPoint(page, { x: 180, y: 285 });
  await page.mouse.click(onInk.x, onInk.y).catch(() => {});
  if (isTouch(info)) await page.touchscreen.tap(onInk.x, onInk.y);
  const bar = drawingBar(page);
  await expect(bar).toBeVisible();
  expect(await barLabels(bar)).toEqual([
    'Colour',
    'Thickness, 2 pt',
    'Rotate left',
    'Rotate right',
    'Delete drawing',
    ...(isPhone(page) ? ['Move up', 'Move down', 'Move left', 'Move right'] : []),
  ]);
  const stops = await bar.locator('[data-item]').evaluateAll((els) => els.filter((el) => el.getAttribute('tabindex') === '0').map((el) => el.getAttribute('aria-label')));
  expect(stops).toEqual(['Colour']);

  await pickColour(page, bar, 'Colour', 'Blue');
  expect((await pens(page))[0].color).toBe('#1F4E8C');
  await pickWeight(page, bar, '5 pt');
  expect((await pens(page))[0].thickness).toBe(5);
  await expect(bar.getByRole('button', { name: 'Thickness, 5 pt', exact: true })).toBeVisible();

  const undo = button(page, 'Undo');
  await undo.click();
  expect(await pens(page).then((p) => [p[0].color, p[0].thickness])).toEqual(['#1F4E8C', 2]);
  await undo.click();
  expect(await pens(page).then((p) => [p[0].color, p[0].thickness])).toEqual(['#2A1E17', 2]);
  await button(page, 'Redo').click();
  await button(page, 'Redo').click();

  // The next stroke (a new object) takes that style; the Pen's options show it.
  await penButton(page).click();
  await expect(optionsBar(page).getByRole('button', { name: 'Thickness, 5 pt', exact: true })).toBeVisible();
  if (!isTouch(info)) {
    await drag(page, { x: 300, y: 250 }, { x: 400, y: 320 });
    const all = await pens(page);
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({ color: '#1F4E8C', thickness: 5 });
  }
});

test('Delete drawing in the bar removes it', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await highlighterButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 260, y: 250 });
  await selectButton(page).click();
  const onInk = await screenPoint(page, { x: 180, y: 250 });
  await page.mouse.click(onInk.x, onInk.y);
  const bar = drawingBar(page);
  await expect(bar).toBeVisible();
  // A highlighter drawing's bar offers the highlighter's palette and weights.
  await bar.getByRole('button', { name: 'Colour', exact: true }).click();
  const swatches = page.getByRole('dialog', { name: 'Colour', exact: true }).locator('.swatch');
  expect(await swatches.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Yellow', 'Green', 'Pink', 'Light blue', 'Orange']);
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: /^Thickness/ }).click();
  const weights = page.getByRole('listbox', { name: 'Thickness' }).getByRole('option');
  expect(await weights.evaluateAll((els) => els.map((el) => el.textContent?.trim()))).toEqual(['6 pt', '9 pt', '12 pt', '18 pt', '24 pt']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Highlighter drawing', exact: true })).toBeVisible();
  await bar.getByRole('button', { name: 'Delete drawing' }).click();
  await expect(penBoxes(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
});

test('a highlighter drawing\'s element blends with Multiply; a pen drawing\'s does not', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await highlighterButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 260, y: 250 });
  await penButton(page).click();
  await drag(page, { x: 100, y: 350 }, { x: 260, y: 350 });
  const blends = await penBoxes(page).evaluateAll((els) => els.map((el) => getComputedStyle(el).mixBlendMode));
  expect(blends).toEqual(['multiply', 'normal']);
});

test('a saved file with a pen drawing and a highlighter drawing reopens with both live', async ({ page, browser }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await penButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 260, y: 320 });
  await highlighterButton(page).click();
  await drag(page, { x: 100, y: 120 }, { x: 260, y: 120 });
  await page.keyboard.press('Escape');
  const before = await pens(page);
  expect(before).toHaveLength(2);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(penBoxes(other)).toHaveCount(2);
    const after = await pens(other);
    for (const was of before) {
      const now = after.find((o) => o.highlighter === was.highlighter)!;
      expect(now).toBeDefined();
      for (const key of ['x', 'y', 'width', 'height'] as const) near(now[key], was[key], 0.5);
      expect(now).toMatchObject({ color: was.color, thickness: was.thickness });
      expect(now.strokes).toHaveLength(was.strokes.length);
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

test('unsaved drawings survive a reload', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await penButton(page).click();
  await drag(page, { x: 100, y: 250 }, { x: 260, y: 320 });
  await drag(page, { x: 100, y: 330 }, { x: 260, y: 380 });
  const saved = await objects(page);
  expect(saved).toHaveLength(1);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(penBoxes(page)).toHaveCount(1);
  expect(await objects(page)).toEqual(saved);
});
