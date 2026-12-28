// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'mupdf';
import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { pageText } from '../../src/engine/pagetext';
import type { MarkupObject, PageObject, PageText } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

// Marking page text. The model is read through the test hook (positions in points); every change goes
// through the UI. markup.pdf's page 1 has three Helvetica lines at x 72 (baselines at view y 122, 142 and
// 162) and a black square at view x 300..400, y 442..542; page 2 has no text. The characters' own
// quads come from MuPDF, read here in Node, so the expectations don't depend on the app's code path.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const marks = async (page: Page) => (await objects(page)).filter((o): o is MarkupObject => o.type === 'markup');

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const button = (page: Page, name: string) => topBar(page).getByRole('button', { name, exact: true });
const markupButton = (page: Page) => button(page, 'Markup');
const markBoxes = (page: Page) => page.locator('[data-item-type="markup"]');
const markBar = (page: Page) => page.getByRole('toolbar', { name: 'Markup format' });
const optionsBar = (page: Page) => page.getByRole('toolbar', { name: 'Markup options' });

let text: PageText | null = null;
/** The characters of markup.pdf's page 1, as MuPDF reads them. */
function fixtureText(): PageText {
  if (!text) {
    const doc = new PDFDocument(new Uint8Array(readFileSync(fileURLToPath(new URL('../fixtures/out/markup.pdf', import.meta.url)))));
    text = pageText(doc, 0);
    doc.destroy();
  }
  return text;
}

/** Character `at` of line `line` as view-space bounds. */
function charBox(line: number, at: number) {
  const q = fixtureText().lines[line].quads.slice(at * 8, at * 8 + 8);
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
const middleOf = (line: number, at: number) => {
  const b = charBox(line, at);
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
};
const indexOfWord = (line: number, word: string) => fixtureText().lines[line].chars.join('').indexOf(word);

type Pt = { x: number; y: number };

/** Opens a fixture and waits for page 1 to render. */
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
async function screenPoint(page: Page, at: Pt): Promise<Pt> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Drags with the mouse between two view-space points on page 0, in steps. */
async function drag(page: Page, a: Pt, b: Pt): Promise<void> {
  const [from, to] = await Promise.all([screenPoint(page, a), screenPoint(page, b)]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

/** Arms a kind of mark from the Markup menu. */
async function arm(page: Page, kind: 'Highlight' | 'Underline' | 'Strike out'): Promise<void> {
  await markupButton(page).click();
  await page.getByRole('menuitem', { name: kind, exact: true }).click();
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
}

/** Within `eps` points. */
const near = (actual: number, expected: number, eps = 1) => expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(eps);

test('the Markup menu lists Highlight, Underline and Strike out, and a pick arms it with its options bar', async ({ page }) => {
  await openDoc(page);
  const names = await topBar(page).getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names.slice(-4, -2)).toEqual(['Highlighter', 'Markup']);
  const box = (await markupButton(page).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(43.9);
  expect(box.height).toBeGreaterThanOrEqual(43.9);
  await expect(markupButton(page)).toHaveAttribute('aria-haspopup', 'menu');
  await markupButton(page).click();
  const menu = page.getByRole('menu', { name: 'Mark text' });
  await expect(menu).toBeVisible();
  expect(await menu.getByRole('menuitem').evaluateAll((els) => els.map((el) => el.textContent?.trim()))).toEqual(['Highlight', 'Underline', 'Strike out']);
  for (const item of await menu.getByRole('menuitem').all()) expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
  await page.getByRole('menuitem', { name: 'Underline', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(optionsBar(page)).toBeVisible();
  // Underline's colour is the text palette's red; the options bar has a colour and no weight.
  expect(await optionsBar(page).locator('[data-item]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Colour']);
  await optionsBar(page).getByRole('button', { name: 'Colour', exact: true }).click();
  const swatches = page.getByRole('dialog', { name: 'Colour', exact: true }).locator('.swatch');
  expect(await swatches.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Roast', 'Black', 'White', 'Caramel', 'Sage', 'Red', 'Blue', 'Sand']);
  await page.keyboard.press('Escape');
  // A highlight's palette is the highlighter's.
  await arm(page, 'Highlight');
  await optionsBar(page).getByRole('button', { name: 'Colour', exact: true }).click();
  expect(await page.getByRole('dialog', { name: 'Colour', exact: true }).locator('.swatch').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Yellow', 'Green', 'Pink', 'Light blue', 'Orange']);
  await page.keyboard.press('Escape');
  // Pressing the button again opens the menu, which Escape closes without disarming the tool.
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('a mouse drag from quick to lazy highlights two lines; the tool stays armed, and a click marks a word', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Highlight');
  const quick = indexOfWord(0, 'quick') + 2;
  const lazy = indexOfWord(1, 'lazy') + 1;
  await drag(page, middleOf(0, quick), middleOf(1, lazy));
  const made = await marks(page);
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ kind: 'highlight', color: '#FFE45C', page: 0 });
  expect(made[0].quads).toHaveLength(2);
  const lineEnd = fixtureText().lines[0].chars.length - 1;
  // Line 1 from the `i` of quick to the last character of the line; line 2 from `o` of over to the `a` of lazy.
  const [first, second] = made[0].quads;
  const [a, b] = [charBox(0, quick), charBox(0, lineEnd)];
  near(first[0], a.x0);
  near(first[2], b.x1);
  near(first[1], a.y0);
  near(first[7], b.y1);
  const [c, d] = [charBox(1, 0), charBox(1, lazy)];
  near(second[0], c.x0);
  near(second[2], d.x1);
  near(second[1], c.y0);
  near(second[7], d.y1);
  // Nothing is selected, the tool stays armed, and the mark is drawn.
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(markBoxes(page)).toHaveCount(1);
  await expect(markBar(page)).toHaveCount(0);
  // A click on `brown` adds a mark of just that word.
  const brown = indexOfWord(0, 'brown');
  const at = await screenPoint(page, middleOf(0, brown + 2));
  await page.mouse.click(at.x, at.y);
  await expect(markBoxes(page)).toHaveCount(2);
  const word = (await marks(page))[1];
  expect(word.quads).toHaveLength(1);
  near(word.quads[0][0], charBox(0, brown).x0);
  near(word.quads[0][2], charBox(0, brown + 4).x1);
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
});

test('the drag preview shows when the page text arrives after the drag has moved', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  // The page's text read takes a while: the worker's `text` request is held back for 800 ms.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const op = (message as { op?: string } | null)?.op;
      if (op === 'text') setTimeout(() => (post as (...a: unknown[]) => void).call(this, message, ...rest), 800);
      else (post as (...a: unknown[]) => void).call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
  await page.goto('/');
  await openDoc(page);
  await arm(page, 'Highlight');
  const [from, to] = await Promise.all([screenPoint(page, middleOf(0, 4)), screenPoint(page, middleOf(1, 8))]);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Well past the slop, several moves, all before the text arrives.
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  const preview = page.locator('[data-page="0"] svg.preview');
  await expect(preview).toHaveCount(0);
  // The text arrives with the button still down: the preview appears without another move.
  await expect(preview).toHaveCount(1);
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(markBoxes(page)).toHaveCount(1);
  expect((await marks(page))[0].quads).toHaveLength(2);
});

test('a highlight tints the paper and leaves the text dark', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags and screenshots');
  // The whole page on screen, so an element screenshot covers all of it.
  await page.setViewportSize({ width: 800, height: 1300 });
  await openDoc(page);
  // Between `quick` and `brown`: a space, on paper.
  const space = middleOf(0, indexOfWord(0, 'quick') + 5);
  const line = charBox(0, 0);
  const row = Array.from({ length: 100 }, (_, i) => ({ x: 72 + i * 2, y: (line.y0 + line.y1) / 2 }));
  const darkest = (px: number[][]) => Math.min(...px.map((p) => Math.max(...p)));
  const [before, beforePaper] = [await pixelsAt(page, row), (await pixelsAt(page, [space]))[0]];
  expect(darkest(before)).toBeLessThanOrEqual(80);
  expect(beforePaper).toEqual([255, 255, 255]);
  await arm(page, 'Highlight');
  await drag(page, middleOf(0, 0), middleOf(0, fixtureText().lines[0].chars.length - 1));
  await expect(markBoxes(page)).toHaveCount(1);
  // The pixels are read with the mark on the page and the pointer elsewhere.
  const [after, afterPaper] = [await pixelsAt(page, row), (await pixelsAt(page, [space]))[0]];
  // Multiply: black text stays black, the paper between words takes the highlight colour (#FFE45C).
  expect(darkest(after)).toBeLessThanOrEqual(80);
  [255, 228, 92].forEach((expected, c) => near(afterPaper[c], expected, 12));
});

/**
 * The page's pixels at view-space `points`, read from a real screenshot, so what is measured is what the
 * browser composited (a highlight's blend with the rendered page included).
 */
async function pixelsAt(page: Page, points: Pt[]): Promise<number[][]> {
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

test('an underline sits under the baseline and a strike-out through the middle of the x-height, as the PDF will draw them', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  const baseline = 842 - 720;
  const last = fixtureText().lines[0].chars.length - 1;
  for (const [kind, label, fraction] of [['underline', 'Underline', 0.15], ['strikeout', 'Strike out', 0.4]] as const) {
    await arm(page, label);
    await drag(page, middleOf(0, 0), middleOf(0, last));
    await expect(markBoxes(page)).toHaveCount(kind === 'underline' ? 1 : 2);
    const mark = (await marks(page)).find((m) => m.kind === kind)!;
    expect(mark.color).toBe('#B3261E');
    const [, uly, , , , lly] = mark.quads[0];
    // The band's centre line, from the quad and the fixed fraction (y down, so up is smaller).
    const centre = lly + (uly - lly) * fraction;
    if (kind === 'underline') expect(centre).toBeGreaterThan(baseline);
    // Helvetica's x-height is about 0.52 em: the middle is 0.26 em (3.1 pt at 12 pt) above the baseline.
    else near(centre, baseline - 3.1, 1.5);
    // On the page, the drawn band is where it was computed: its bounds, in the SVG's own points.
    const drawn = await markBoxes(page)
      .nth(kind === 'underline' ? 0 : 1)
      .locator('path:not(.hit)')
      .evaluate((el) => {
        const b = (el as unknown as SVGGraphicsElement).getBBox();
        return { cy: b.y + b.height / 2, height: b.height };
      });
    near(drawn.cy, centre, 1);
    expect(drawn.height).toBeLessThan(2);
  }
});

test('with a Markup tool armed, a finger\'s drag scrolls and marks nothing, and a tap marks the word', async ({ page }, info) => {
  test.skip(!isTouch(info), 'finger touches');
  await openDoc(page);
  await page.getByRole('toolbar', { name: 'Document toolbar' }).waitFor();
  await markupButton(page).tap();
  await page.getByRole('menuitem', { name: 'Highlight', exact: true }).tap();
  await expect(markupButton(page)).toHaveAttribute('aria-pressed', 'true');
  const from = await screenPoint(page, middleOf(0, indexOfWord(0, 'quick') + 2));
  // Playwright can't swipe a finger natively: send the events one would (a touch pointer's drag, and its touches).
  const outcome = await page.evaluate(
    ({ x, y }) => {
      const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
      const prevented: boolean[] = [];
      const pointer = (type: string, dy: number) => {
        const e = new PointerEvent(type, {
          pointerType: 'touch',
          pointerId: 43,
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
      return { prevented, touchAction: getComputedStyle(layer).touchAction };
    },
    from,
  );
  expect(outcome.prevented).toEqual(Array(7).fill(false));
  expect(outcome.touchAction).not.toBe('none');
  await page.waitForTimeout(150);
  expect(await marks(page)).toHaveLength(0);
  // A tap on a word marks it.
  const brown = indexOfWord(0, 'brown');
  const at = await screenPoint(page, middleOf(0, brown + 2));
  await page.touchscreen.tap(at.x, at.y);
  await expect(markBoxes(page)).toHaveCount(1);
  const [made] = await marks(page);
  expect(made.quads).toHaveLength(1);
  near(made.quads[0][0], charBox(0, brown).x0);
  near(made.quads[0][2], charBox(0, brown + 4).x1);
});

test('a pen tap marks the word on release without any click, and a click that does follow adds no second mark', async ({ page }, info) => {
  test.skip(isTouch(info), 'dispatches the pointer events itself');
  await openDoc(page);
  await arm(page, 'Highlight');
  const brown = indexOfWord(0, 'brown');
  const at = await screenPoint(page, middleOf(0, brown + 2));
  // An Apple Pencil tap: pointer events from a pen, its touchstart cancelled, and (in WebKit) no click.
  const tap = (clientX: number, clientY: number, click: boolean) =>
    page.evaluate(
      ({ x, y, click }) => {
        const layer = document.querySelector<HTMLElement>('[data-page="0"] [data-scale]')!;
        const pointer = (type: string) =>
          layer.dispatchEvent(
            new PointerEvent(type, { pointerType: 'pen', pointerId: 51, isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, clientX: x, clientY: y, bubbles: true, cancelable: true }),
          );
        pointer('pointerdown');
        pointer('pointerup');
        if (click) layer.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
      },
      { x: clientX, y: clientY, click },
    );
  await tap(at.x, at.y, false);
  await expect(markBoxes(page)).toHaveCount(1);
  const [made] = await marks(page);
  expect(made.quads).toHaveLength(1);
  near(made.quads[0][0], charBox(0, brown).x0);
  near(made.quads[0][2], charBox(0, brown + 4).x1);
  // With the click too: one mark, not two.
  const other = indexOfWord(0, 'fox');
  const there = await screenPoint(page, middleOf(0, other + 1));
  await tap(there.x, there.y, true);
  await expect(markBoxes(page)).toHaveCount(2);
  await page.waitForTimeout(150);
  expect(await marks(page)).toHaveLength(2);
});

test('a press on a page with no text shows the notice and marks nothing', async ({ page }, info) => {
  await openDoc(page);
  await arm(page, 'Highlight');
  const second = page.locator('[data-page="1"]');
  await second.scrollIntoViewIfNeeded();
  const box = (await second.boundingBox())!;
  // The part of the page that is on screen (the viewer is shorter than a page).
  const viewport = page.viewportSize()!;
  const [x, y] = [Math.max(box.x, 0) + Math.min(box.width, viewport.width) / 2, Math.max(box.y, 160) + 120];
  if (isTouch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  const notice = page.getByText('This page has no text to mark. Try the highlighter instead.');
  await expect(notice).toBeVisible();
  expect(await marks(page)).toHaveLength(0);
  // Dismissible.
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(notice).toHaveCount(0);
});

test('a page text read that fails says nothing about the page, and the next press reads it again', async ({ page }, info) => {
  // Answers the engine's `text` requests with an error while `__failTextReads` is set.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const request = message as { op?: string; id?: number };
      if (request?.op === 'text' && (window as unknown as { __failTextReads?: boolean }).__failTextReads) {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, ok: false, error: 'boom' } })));
        return;
      }
      return (post as (...args: unknown[]) => void).call(this, message, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
  await page.reload();
  await openDoc(page);
  await arm(page, 'Highlight');
  const second = page.locator('[data-page="1"]');
  await second.scrollIntoViewIfNeeded();
  const box = (await second.boundingBox())!;
  const viewport = page.viewportSize()!;
  const [x, y] = [Math.max(box.x, 0) + Math.min(box.width, viewport.width) / 2, Math.max(box.y, 160) + 120];
  const press = async () => (isTouch(info) ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  const notice = page.getByText('This page has no text to mark. Try the highlighter instead.');

  await page.evaluate(() => ((window as unknown as { __failTextReads?: boolean }).__failTextReads = true));
  await press();
  // Give the failed read time to land: it must not raise the notice.
  await page.waitForTimeout(300);
  await expect(notice).toHaveCount(0);
  expect(await marks(page)).toHaveLength(0);

  await page.evaluate(() => ((window as unknown as { __failTextReads?: boolean }).__failTextReads = false));
  await press();
  await expect(notice).toBeVisible();
});

test('with Select, a mark is selected by its quads, recoloured in one step, never moved, and deleted', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Highlight');
  const brown = indexOfWord(0, 'brown');
  await drag(page, middleOf(0, brown), middleOf(0, brown + 4));
  await expect(markBoxes(page)).toHaveCount(1);
  await button(page, 'Select').click();
  await expect(markBar(page)).toHaveCount(0);
  // A click on the word selects the mark.
  const at = await screenPoint(page, middleOf(0, brown + 2));
  await page.mouse.click(at.x, at.y);
  await expect(markBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(markBar(page)).toBeVisible();
  // Colour and Delete, nothing to move or turn.
  expect(await markBar(page).locator('[data-item]').evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getAttribute('aria-label')))).toEqual(['Colour', 'Delete markup']);
  const before = (await marks(page))[0];
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('r');
  expect((await marks(page))[0]).toEqual(before);
  await markBar(page).getByRole('button', { name: 'Colour', exact: true }).click();
  await page.getByRole('dialog', { name: 'Colour', exact: true }).getByRole('button', { name: 'Pink', exact: true }).click();
  expect((await marks(page))[0].color).toBe('#FFB3D9');
  // One step: undo restores the colour.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  expect((await marks(page))[0].color).toBe('#FFE45C');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z');
  expect((await marks(page))[0].color).toBe('#FFB3D9');
  // Delete removes it.
  await markBoxes(page).focus();
  await page.keyboard.press('Delete');
  await expect(markBoxes(page)).toHaveCount(0);
  expect(await marks(page)).toHaveLength(0);
  await expect(markBar(page)).toHaveCount(0);
});

test('a mark is reached by Tab and selected by focus', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await arm(page, 'Strike out');
  const brown = indexOfWord(0, 'brown');
  await drag(page, middleOf(0, brown), middleOf(0, brown + 4));
  await button(page, 'Select').click();
  await markBoxes(page).focus();
  await expect(markBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(markBoxes(page)).toHaveAttribute('aria-label', 'Strike out');
});

test('a saved file with a highlight and a strike-out shows both live in a fresh browser', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'chromium', 'engine-independent; the unit tests and record.spec.ts cover it in every browser');
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await arm(page, 'Highlight');
  await drag(page, middleOf(0, 0), middleOf(1, 4));
  await arm(page, 'Strike out');
  await drag(page, middleOf(2, 0), middleOf(2, 4));
  await page.keyboard.press('Escape');
  const before = await marks(page);
  expect(before).toHaveLength(2);
  const bytes = await savedBytes(page);

  const other = await freshPage(browser, info);
  try {
    await openBytes(other, 'saved.pdf', bytes);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(markBoxes(other)).toHaveCount(2);
    const after = await marks(other);
    for (const was of before) {
      const now = after.find((o) => o.kind === was.kind)!;
      expect(now).toBeDefined();
      expect(now.color).toBe(was.color);
      expect(now.quads).toHaveLength(was.quads.length);
      now.quads.forEach((q, i) => q.forEach((n, j) => near(n, was.quads[i][j], 0.5)));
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
