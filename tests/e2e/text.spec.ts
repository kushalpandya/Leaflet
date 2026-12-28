// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import type { TextObject } from '../../src/engine/types';
import { layoutText } from '../../src/text/layout';
import { captureSaves, expectUnclipped, openFixture, savedBytes, storedRecentIds } from './helpers';

// Reading the model (positions in points) goes through the test-only hook; every action is the UI.
test.beforeEach(async ({ page }) => {
  await captureSaves(page);
});

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): TextObject[] } }).__leafletTest.objects());

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

/** Opens a fixture and waits for page 1 to render. */
async function openDoc(page: Page, name: string): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
}

/** Pixels per point on page `index`, as the overlay draws it. */
async function scaleOf(page: Page, index: number): Promise<number> {
  return Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
}

/** The screen point of view-space point `at` (points from the top-left of the page as shown). */
async function screenPoint(page: Page, index: number, at: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const rect = (await page.locator(`[data-page="${index}"]`).boundingBox())!;
  const scale = await scaleOf(page, index);
  return { x: rect.x + at.x * scale, y: rect.y + at.y * scale };
}

/** Clicks (taps on touch devices) view-space point `at` on page `index`. */
async function clickPage(page: Page, index: number, at: { x: number; y: number }, info?: TestInfo): Promise<void> {
  const p = await screenPoint(page, index, at);
  if (info && isTouch(info)) await page.touchscreen.tap(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Text box' });
const boxes = (page: Page) => page.locator('[data-object-id]');
const row = (page: Page) => page.getByRole('toolbar', { name: 'Text format' });
const fontButton = (page: Page) => row(page).getByRole('button', { name: /^Font/ });

/** Picks a font family from the format row's font menu. */
async function chooseFont(page: Page, name: string): Promise<void> {
  await fontButton(page).click();
  await page.getByRole('listbox', { name: 'Font' }).getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('listbox', { name: 'Font' })).toHaveCount(0);
}

/** Picks a colour swatch from the format row's colour pop-up. */
async function pickColour(page: Page, name: string): Promise<void> {
  await row(page).getByRole('button', { name: 'Text colour' }).click();
  await page.getByRole('dialog', { name: 'Text colour' }).getByRole('button', { name, exact: true }).click();
}

/** Places a box with the Text tool at `at` on page 0 and types `text` into it. */
async function addBox(page: Page, at: { x: number; y: number }, text: string, info?: TestInfo): Promise<void> {
  await textTool(page).click();
  await clickPage(page, 0, at, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(editor(page)).toHaveText(text);
}

type Char = { c: string; x: number; y: number };

/** Every character on a saved page with its origin, in view space. */
function savedChars(bytes: Uint8Array, index = 0): Char[] {
  const doc = new PDFDocument(bytes);
  const page = doc.loadPage(index);
  const stext = page.toStructuredText('preserve-whitespace');
  const out: Char[] = [];
  try {
    stext.walk({ onChar: (c, origin) => out.push({ c, x: origin[0], y: origin[1] }) });
  } finally {
    stext.destroy();
    page.destroy();
    doc.destroy();
  }
  return out;
}

/** The saved characters of `text` (the first place it appears on the page). */
function charsOf(bytes: Uint8Array, text: string, index = 0): Char[] {
  const all = savedChars(bytes, index);
  const at = all.map((c) => c.c).join('').indexOf(text);
  expect(at, `"${text}" in the saved page`).toBeGreaterThanOrEqual(0);
  return all.slice(at, at + [...text].length);
}

/** Within `within` of `n` (closeTo's precision passes when the difference is under 10^-precision / 2). */
const near = (n: number, within = 0.5) => expect.closeTo(n, -Math.log10(2 * within));

test('click with Text places a box and typing fills it', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await textTool(page).click();
  await expect(textTool(page)).toHaveAttribute('aria-pressed', 'true');
  await clickPage(page, 0, { x: 100, y: 100 }, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Hello');
  await expect(editor(page)).toHaveText('Hello');
  // One box per click: the tool is back to Select.
  await expect(page.getByRole('button', { name: 'Select', pressed: true })).toBeVisible();
  // Pointer positions are whole CSS pixels, so the box lands within a pixel of the point.
  const px = 1 / (await scaleOf(page, 0));
  await expect.poll(() => objects(page)).toEqual([expect.objectContaining({ text: 'Hello', page: 0, x: near(100, px), y: near(100, px) })]);
  // The overlay draws the laid out line.
  await expect(boxes(page).locator('.line')).toHaveText(['Hello']);
});

test('double-clicking Text keeps the tool', async ({ page }, info) => {
  test.skip(isTouch(info), 'double-click is a pointer gesture');
  await openDoc(page, 'plain.pdf');
  await textTool(page).dblclick();
  await expect(textTool(page)).toHaveAttribute('aria-pressed', 'true');
  await clickPage(page, 0, { x: 100, y: 100 });
  await page.keyboard.type('One');
  await clickPage(page, 0, { x: 100, y: 200 });
  await page.keyboard.type('Two');
  await expect(textTool(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['One', 'Two']);
});

test('a box left empty is removed, and selecting then double-clicking edits', async ({ page }, info) => {
  test.skip(isTouch(info), 'double-click is a pointer gesture');
  await openDoc(page, 'plain.pdf');
  await textTool(page).click();
  await clickPage(page, 0, { x: 100, y: 100 });
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(boxes(page)).toHaveCount(0);
  expect(await objects(page)).toEqual([]);
  // Nothing to undo: an empty box never happened.
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveAttribute('aria-disabled', 'true');

  await addBox(page, { x: 100, y: 100 }, 'Hi');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  const box = boxes(page).first();
  await box.click();
  await expect(box).toHaveAttribute('aria-pressed', 'true');
  await expect(editor(page)).toHaveCount(0);
  await box.dblclick();
  await expect(editor(page)).toBeFocused();
  // The caret goes where the box was clicked; move it to the end of the line (Cmd+Right on a Mac).
  const mac = /Mac/.test(await page.evaluate(() => navigator.platform));
  await page.keyboard.press(mac ? 'Meta+ArrowRight' : 'End');
  await page.keyboard.type(' there');
  await expect(editor(page)).toHaveText('Hi there');
});

test('styling from the format row changes the box', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Styled', info);
  const props = row(page);
  await expect(props).toBeVisible();
  await props.getByRole('button', { name: 'Bold' }).click();
  await expect(props.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  await props.getByLabel('Size').fill('20');
  await chooseFont(page, 'Inter');
  await pickColour(page, 'Blue');
  await props.getByRole('button', { name: 'Align right' }).click();
  await expect
    .poll(() => objects(page))
    .toEqual([
      expect.objectContaining({
        text: 'Styled',
        color: '#1F4E8C',
        style: { font: 'inter', bold: true, italic: false, size: 20, align: 'right', underline: false },
      }),
    ]);
  const scale = await scaleOf(page, 0);
  const line = boxes(page).locator('.line').first();
  await expect(line).toHaveCSS('color', 'rgb(31, 78, 140)');
  await expect(line).toHaveCSS('font-family', /leaflet-inter-bold/);
  const size = parseFloat(await line.evaluate((el) => getComputedStyle(el).fontSize));
  expect(size).toBeCloseTo(20 * scale, 1);
  // Caveat has no italic: the toggle says so instead.
  await chooseFont(page, 'Caveat');
  await expect(props.getByRole('button', { name: 'Italic' })).toHaveAttribute('aria-disabled', 'true');
  await expect(props.getByRole('button', { name: 'Italic' })).toHaveAttribute('title', 'This font has no italic');
});

test('drag moves, arrows nudge, delete removes', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard and mouse; touch has nudge buttons');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Move me');
  await page.keyboard.press('Escape');
  const scale = await scaleOf(page, 0);
  const [start] = await objects(page);
  const box = (await boxes(page).first().boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5 + 30, box.y + box.height / 2 + 15, { steps: 5 });
  await page.mouse.move(box.x + 5 + 60, box.y + box.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0]).toMatchObject({ x: near(start.x + 60 / scale, 0.6), y: near(start.y + 30 / scale, 0.6) });
  const [moved] = await objects(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await objects(page))[0].x).toBeCloseTo(moved.x + 1, 6);
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(moved.y + 10, 6);
  // A drag is one step to undo.
  await page.keyboard.press('Delete');
  await expect(boxes(page)).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo' });
  await undo.click();
  await expect(boxes(page)).toHaveCount(1);
});

test('a box cannot be dragged off its page', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 20, y: 20 }, 'Edge');
  await page.keyboard.press('Escape');
  const box = (await boxes(page).first().boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x - 400, box.y - 400, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await objects(page))[0]).toMatchObject({ x: 0, y: 0 });
});

test('undo and redo from the keyboard and the bar', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard shortcuts');
  await openDoc(page, 'plain.pdf');
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toHaveAttribute('aria-disabled', 'true');
  await expect(redo).toHaveAttribute('aria-disabled', 'true');
  await addBox(page, { x: 100, y: 100 }, 'Typed');
  await page.keyboard.press('Escape');
  await expect(undo).toHaveAttribute('aria-disabled', 'false');
  const mod = /Mac/.test(await page.evaluate(() => navigator.platform)) ? 'Meta' : 'Control';
  // Creating the box and typing in it is one step.
  await page.keyboard.press(`${mod}+z`);
  await expect(boxes(page)).toHaveCount(0);
  await expect(redo).toHaveAttribute('aria-disabled', 'false');
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect(boxes(page).locator('.line')).toHaveText(['Typed']);
  await undo.click();
  await expect(boxes(page)).toHaveCount(0);
  await redo.click();
  await expect(boxes(page)).toHaveCount(1);
});

test('undo then save drops the box', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Hello', info);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(boxes(page)).toHaveCount(0);
  const bytes = await savedBytes(page);
  expect(savedChars(bytes).map((c) => c.c).join('')).not.toContain('Hello');
});

test('opening the saved file resumes the entry with editable boxes', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  // Stored first, so the saved file has an entry to resume.
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await addBox(page, { x: 100, y: 100 }, 'Resume', info);
  await page.keyboard.press('Escape');
  const saved = await savedBytes(page);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await page.locator('input.file-input').setInputFiles({ name: 'plain.pdf', mimeType: 'application/pdf', buffer: Buffer.from(saved) });
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The stored original with the box on top: one box, still a box.
  await expect(boxes(page)).toHaveCount(1);
  const box = boxes(page).first();
  await box.focus();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  const mac = /Mac/.test(await page.evaluate(() => navigator.platform));
  await page.keyboard.press(mac ? 'Meta+ArrowRight' : 'End');
  await page.keyboard.type(' me');
  await expect(editor(page)).toHaveText('Resume me');
  await page.keyboard.press('Escape');
  // Saving again draws it once, as it is now.
  const text = savedChars(await savedBytes(page)).map((c) => c.c).join('');
  expect(text).toContain('Resume me');
  expect(text.split('Resume').length - 1).toBe(1);
  // One remembered document.
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(page.getByRole('region', { name: 'Continue where you left off' }).getByRole('listitem')).toHaveCount(1);
});

test('saved PDF has the text where it was placed', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Invoice 42', info);
  const [obj] = await objects(page);
  const px = 1 / (await scaleOf(page, 0));
  expect(obj).toMatchObject({ x: near(100, px), y: near(100, px) });
  const bytes = await savedBytes(page);
  const [first] = charsOf(bytes, 'Invoice 42');
  const { ascent } = layoutText(obj.text, obj.style, obj.width);
  expect(first).toMatchObject({ c: 'I', x: near(obj.x), y: near(obj.y + ascent) });
});

test('placing on a rotated page', async ({ page }, info) => {
  await openDoc(page, 'rotated.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Turned', info);
  const [obj] = await objects(page);
  const px = 1 / (await scaleOf(page, 0));
  expect(obj).toMatchObject({ x: near(100, px), y: near(100, px) });
  const bytes = await savedBytes(page);
  const chars = charsOf(bytes, 'Turned');
  const { ascent } = layoutText(obj.text, obj.style, obj.width);
  expect(chars[0]).toMatchObject({ x: near(obj.x), y: near(obj.y + ascent) });
  // Upright as shown.
  expect(chars[5].x).toBeGreaterThan(chars[0].x + 10);
  expect(chars[5].y).toBeCloseTo(chars[0].y, 1);
});

test('composition text commits once', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'IME composition is driven through the Chrome DevTools Protocol');
  await openDoc(page, 'plain.pdf');
  await textTool(page).click();
  await clickPage(page, 0, { x: 100, y: 100 });
  await expect(editor(page)).toBeFocused();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'é' });
  await page.keyboard.type('t');
  await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.insertText', { text: '日本' });
  await expect(editor(page)).toHaveText('ét日本');
  await expect.poll(async () => (await objects(page)).map((o) => o.text)).toEqual(['ét日本']);
});

test('emoji shows the unsupported notice and saves, and Greek in Lora falls back with a notice', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Hi 😀', info);
  await expect(page.getByText("Leaflet can't add text in this script yet.")).toBeVisible();
  // On screen the missing character takes the missing glyph's width, as in the PDF.
  await expect(boxes(page).locator('.missing')).toHaveCount(1);
  const bytes = await savedBytes(page);
  expect(savedChars(bytes).map((c) => c.c).join('')).toContain('Hi');
  // A second box on the same page, in a font that lacks Greek.
  await page.keyboard.press('Escape');
  await addBox(page, { x: 100, y: 300 }, 'Ελληνικά', info);
  await chooseFont(page, 'Lora');
  await expect(page.getByText("Some characters aren't in Lora, so this text uses Tinos.")).toBeVisible();
  await expect(boxes(page).last().locator('.line').first()).toHaveCSS('font-family', /leaflet-tinos-regular/);
});

test('long text stays responsive', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 20, y: 20 }, 'Start', info);
  const line = 'The quick brown fox jumps over the lazy dog and keeps running far away. ';
  const long = Array.from({ length: 70 }, (_, i) => line + (i % 10 === 9 ? '\n' : '')).join('').slice(0, 5000);
  await page.keyboard.insertText(long);
  await expect.poll(async () => (await objects(page))[0].text.length).toBe(5 + long.length);
  const took = await page.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('[role="textbox"]')!;
    const start = performance.now();
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: 'Z', bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    if (!event.defaultPrevented) document.execCommand('insertText', false, 'Z');
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { ms: performance.now() - start, text: el.textContent ?? '' };
  });
  expect(took.text.endsWith('Z')).toBe(true);
  // A quadratic layout would take many times this; the bound is loose so a loaded machine doesn't fail it.
  expect(took.ms).toBeLessThan(2000);
  await page.keyboard.type('!');
  await expect.poll(async () => (await objects(page))[0].text.endsWith('Z!')).toBe(true);
});

test('an unfinished box typed in survives a reload', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  // Stored first, so the reload finds the document.
  await expect.poll(async () => (await storedRecentIds(page)).length).toBe(1);
  await textTool(page).click();
  await clickPage(page, 0, { x: 100, y: 100 }, info);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Hel');
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(boxes(page).locator('.line')).toHaveText(['Hel']);
});

/** The boxes' rectangle (the first box), and the bar's. */
const boxRect = async (page: Page) => (await boxes(page).first().boundingBox())!;
const barRect = async (page: Page) => (await row(page).boundingBox())!;
const viewerOf = (page: Page) => page.getByRole('region', { name: 'Document pages' });
const isPhone = (page: Page) => page.viewportSize()!.width < 768;

/**
 * Where the bar's left edge belongs: centred on the box, but kept 8 px inside the viewer (a bar as wide
 * as the iPad's pages needs the clamp even for a box well inside them).
 */
async function centredLeft(page: Page): Promise<{ left: number; clamped: boolean }> {
  const box = await boxRect(page);
  const bar = await barRect(page);
  const view = (await viewerOf(page).boundingBox())!;
  const clientWidth = await viewerOf(page).evaluate((el) => el.clientWidth);
  const centred = box.x + box.width / 2 - bar.width / 2;
  const left = Math.max(view.x + 8, Math.min(centred, view.x + clientWidth - bar.width - 8));
  return { left, clamped: Math.abs(left - centred) > 0.5 };
}

test('the bar shows only with a selected box', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const bar = page.locator('[role="toolbar"][aria-label="Text format"]');
  await expect(bar).toHaveCount(0);
  await addBox(page, { x: 100, y: 100 }, 'Shown', info);
  await expect(row(page)).toBeVisible();
  // Escape ends typing (the box stays selected), then deselects.
  await page.keyboard.press('Escape');
  await expect(row(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
});

test('pages do not move when the bar appears', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const before = (await page.locator('[data-page="0"]').boundingBox())!;
  await addBox(page, { x: 100, y: 100 }, 'Still', info);
  await page.keyboard.press('Escape');
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page)).toBeVisible();
  expect((await page.locator('[data-page="0"]').boundingBox())!).toEqual(before);
});

test('the bar floats above its box', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Above', info);
  await expect(row(page)).toBeVisible();
  await expect
    .poll(async () => {
      const box = await boxRect(page);
      const bar = await barRect(page);
      return Math.abs(bar.y + bar.height + 8 - box.y);
    })
    .toBeLessThanOrEqual(1);
  // Centred on the box, kept inside the viewer (on the iPad the bar is nearly as wide as the pages).
  const box = await boxRect(page);
  const bar = await barRect(page);
  const { left, clamped } = await centredLeft(page);
  expect(Math.abs(bar.x - left)).toBeLessThanOrEqual(1);
  if (page.viewportSize()!.width >= 1000) {
    expect(clamped).toBe(false);
    expect(Math.abs(bar.x + bar.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(1);
  }
});

test('the bar stays inside the viewer beside a box near its edge', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 2, y: 150 }, 'Edge', info);
  await expect(row(page)).toBeVisible();
  await expect
    .poll(async () => {
      const view = (await viewerOf(page).boundingBox())!;
      return Math.abs((await barRect(page)).x - (view.x + 8));
    })
    .toBeLessThanOrEqual(1);
  // Still above its box, and the box's own centre is left of the bar's.
  const box = await boxRect(page);
  const bar = await barRect(page);
  expect(Math.abs(bar.y + bar.height + 8 - box.y)).toBeLessThanOrEqual(1);
  expect(box.x + box.width / 2).toBeLessThan(bar.x + bar.width / 2);
});

test('the bar goes below a box at the top', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 4 }, 'Top', info);
  await expect(row(page)).toBeVisible();
  await expect
    .poll(async () => {
      const box = await boxRect(page);
      const bar = await barRect(page);
      return Math.abs(bar.y - (box.y + box.height + 8));
    })
    .toBeLessThanOrEqual(1);
  expect(Math.abs((await barRect(page)).x - (await centredLeft(page)).left)).toBeLessThanOrEqual(1);
  // Never under the top bar.
  const view = (await viewerOf(page).boundingBox())!;
  expect((await barRect(page)).y).toBeGreaterThanOrEqual(view.y - 1);
});

test('the bar follows its box when zooming and when scrolling', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 250 }, 'Follow', info);
  await page.keyboard.press('Escape');
  const attached = () =>
    expect
      .poll(async () => {
        const box = await boxRect(page);
        const bar = await barRect(page);
        return Math.abs(bar.y + bar.height + 8 - box.y);
      })
      .toBeLessThanOrEqual(1);
  await attached();
  const before = await boxRect(page);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await boxRect(page)).width).toBeGreaterThan(before.width + 1);
  await expect(row(page)).toBeVisible();
  await attached();
  await viewerOf(page).evaluate((el) => (el.scrollTop += 100));
  await attached();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await attached();
});

test('the bar hides when its box scrolls away', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Away', info);
  await page.keyboard.press('Escape');
  await expect(row(page)).toBeVisible();
  // A newly selected box scrolls itself into view a frame later: let that pass before scrolling away.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const top = await viewerOf(page).evaluate((el) => el.scrollTop);
  await viewerOf(page).evaluate((el) => (el.scrollTop += 2500));
  await expect(row(page)).toBeHidden();
  await viewerOf(page).evaluate((el, top) => (el.scrollTop = top), top);
  await expect(row(page)).toBeVisible();
});

test('the bar hides while dragging', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drag');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 250 }, 'Drag me', info);
  await page.keyboard.press('Escape');
  await expect(row(page)).toBeVisible();
  const box = await boxRect(page);
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5 + 30, box.y + box.height / 2 + 40, { steps: 5 });
  await expect(row(page)).toBeHidden();
  await page.mouse.up();
  await expect(row(page)).toBeVisible();
  await expect
    .poll(async () => {
      const now = await boxRect(page);
      const bar = await barRect(page);
      return Math.abs(bar.y + bar.height + 8 - now.y);
    })
    .toBeLessThanOrEqual(1);
  expect((await boxRect(page)).y).toBeGreaterThan(box.y + 20);
});

test('the bar never covers its box while typing', async ({ page }, info) => {
  test.skip(isPhone(page), 'wide screens only');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 300 }, 'One', info);
  const clear = async () => {
    const box = await boxRect(page);
    const bar = await barRect(page);
    const apart = bar.y + bar.height <= box.y || bar.y >= box.y + box.height || bar.x + bar.width <= box.x || bar.x >= box.x + box.width;
    return apart;
  };
  await expect.poll(clear).toBe(true);
  for (const word of ['Two', 'Three', 'Four', 'Five']) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(word);
    await expect(editor(page)).toContainText(word);
    await expect.poll(clear).toBe(true);
  }
  await expect(boxes(page).locator('.line')).toHaveCount(5);
  await expect(row(page)).toBeVisible();
  // A long line widens the box: the bar re-centres on it.
  await page.keyboard.type(' and then a much longer line that widens the box a good deal');
  await expect
    .poll(async () => Math.abs((await barRect(page)).x - (await centredLeft(page)).left))
    .toBeLessThanOrEqual(1);
  await expect.poll(clear).toBe(true);
  // Typing went on while the bar was beside it.
  await expect(editor(page)).toBeFocused();
});

test('Tab moves from the selected box to the bar and back', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Tab', info);
  await page.keyboard.press('Escape');
  await expect(boxes(page).first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(fontButton(page)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(boxes(page).first()).toBeFocused();
});

test('Delete is an icon', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Icon', info);
  const del = row(page).getByRole('button', { name: 'Delete text' });
  await del.scrollIntoViewIfNeeded();
  await expect(del).toHaveText('');
  await expect(del).toHaveAttribute('title', 'Delete text');
  const b = (await del.boundingBox())!;
  expect(b.width).toBeGreaterThanOrEqual(isPhone(page) ? 44 : 36);
  expect(b.height).toBeGreaterThanOrEqual(isPhone(page) ? 44 : 36);
  expect(Math.abs(b.width - b.height)).toBeLessThanOrEqual(1);
});

test('phone: the bar docks above the bottom tools, scrolls, Move buttons nudge', async ({ page }, info) => {
  // The iOS install hint (in flow above the tools) isn't what these are about.
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await page.setViewportSize({ width: 390, height: 844 });
  await openDoc(page, 'plain.pdf');
  // The viewer plus any PWA message under it (which comes and goes by itself) fill the same room.
  const room = () =>
    page.evaluate(() => {
      const viewer = document.querySelector('[data-doc-id]')!.getBoundingClientRect().height;
      return viewer + (document.querySelector('.pwa-slot')?.getBoundingClientRect().height ?? 0);
    });
  const roomBefore = await room();
  await addBox(page, { x: 100, y: 100 }, 'Phone', info);
  await page.keyboard.press('Escape');
  const format = row(page);
  await expect(format).toBeVisible();
  const tools = (await page.getByRole('group', { name: 'Tools' }).boundingBox())!;
  // Directly above the bottom tool row (a passing PWA message pushes it up while it shows: it settles once
  // that is gone), full width, one line.
  await expect
    .poll(async () => {
      const b = (await format.boundingBox())!;
      const gap = tools.y - (b.y + b.height);
      return gap >= -1 && gap < 20;
    })
    .toBe(true);
  const r = (await format.boundingBox())!;
  expect(r.height).toBeLessThan(70);
  expect(r.width).toBeGreaterThan(380);
  // It floats over the pages: out of the layout, so the viewer's height doesn't change.
  await expect(format).toHaveCSS('position', 'fixed');
  expect(await room()).toBe(roomBefore);
  // It scrolls sideways rather than wrapping.
  expect(await format.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const [start] = await objects(page);
  for (const name of ['Smaller', 'Larger', 'Bold', 'Move up', 'Move down', 'Move left', 'Move right', 'Delete text']) {
    const button = format.getByRole('button', { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    const b = (await button.boundingBox())!;
    expect(b.width, name).toBeGreaterThanOrEqual(44);
    expect(b.height, name).toBeGreaterThanOrEqual(44);
  }
  await format.getByRole('button', { name: 'Move right' }).click();
  await expect.poll(async () => (await objects(page))[0].x).toBeCloseTo(start.x + 1, 6);
  await format.getByRole('button', { name: 'Move down' }).click();
  await expect.poll(async () => (await objects(page))[0].y).toBeCloseTo(start.y + 1, 6);
  await format.getByRole('button', { name: 'Delete text' }).click();
  await expect(boxes(page)).toHaveCount(0);
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
});

test('phone: a selected box near the bottom is not under the bar', async ({ page }, info) => {
  // The iOS install hint (in flow above the tools) isn't what these are about.
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await page.setViewportSize({ width: 390, height: 520 });
  await openDoc(page, 'plain.pdf');
  // Place it in the zone the docked bar will cover: the viewer's lowest 20 px, as measured right before the
  // click (a PWA message can come and go below the viewer; the bar docks above it, so the zone moves with it).
  const pageRect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page, 0);
  await textTool(page).click();
  const view = (await viewerOf(page).boundingBox())!;
  const y = view.y + view.height - 20;
  if (isTouch(info)) await page.touchscreen.tap(pageRect.x + 60 * scale, y);
  else await page.mouse.click(pageRect.x + 60 * scale, y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Low');
  await expect(row(page)).toBeVisible();
  await expect
    .poll(async () => {
      const box = await boxRect(page);
      const bar = await barRect(page);
      return bar.y - (box.y + box.height);
    })
    .toBeGreaterThanOrEqual(-1);
});

/** On a phone-sized window: scrolled to the end of the document, a box typed near the last page's bottom edge. */
async function boxAtEnd(page: Page, info: TestInfo): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await page.setViewportSize({ width: 390, height: 520 });
  await openDoc(page, 'plain.pdf');
  // To the very end of the document: the last page's bottom edge, 16 px above the viewer's end. Scrolled
  // again on every poll, since the pages still settle into their final sizes after the first scroll (a
  // single scroll to the end the layout then outgrew left the viewer short of it on Firefox).
  const last = page.locator('[data-page]').last();
  await expect(last.locator('[data-scale]')).toBeVisible();
  await expect
    .poll(async () =>
      viewerOf(page).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      }),
    )
    .toBe(true);
  const pageRect = (await last.boundingBox())!;
  const scale = Number(await last.locator('[data-scale]').getAttribute('data-scale'));
  await textTool(page).click();
  // Near the page's bottom edge, which is where the docked bar will be.
  const y = pageRect.y + pageRect.height - 14;
  if (isTouch(info)) await page.touchscreen.tap(pageRect.x + 60 * scale, y);
  else await page.mouse.click(pageRect.x + 60 * scale, y);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('End');
  await expect(row(page)).toBeVisible();
}

test('phone: a box at the bottom of the last page is not under the bar', async ({ page }, info) => {
  await boxAtEnd(page, info);
  await expect
    .poll(async () => {
      const box = await boxRect(page);
      const bar = await barRect(page);
      return bar.y - (box.y + box.height);
    })
    .toBeGreaterThanOrEqual(-1);
});

test('phone: the pages stay put when the bar goes away', async ({ page }, info) => {
  await boxAtEnd(page, info);
  // Revealed: scrolled into the room the bar needs (the box clears it).
  await expect
    .poll(async () => (await barRect(page)).y - ((await boxRect(page)).y + (await boxRect(page)).height))
    .toBeGreaterThanOrEqual(-1);
  const last = page.locator('[data-page]').last();
  const before = (await last.boundingBox())!;
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
  // Give a clamped scroll position the frames it would need to show.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await last.boundingBox())!.y).toBe(before.y);
});

test('undo that removes the selected box closes the bar', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard shortcut');
  const errors: Error[] = [];
  page.on('pageerror', (e) => errors.push(e));
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Gone', info);
  await row(page).getByRole('button', { name: 'Text colour' }).click();
  await expect(page.getByRole('dialog', { name: 'Text colour' })).toBeVisible();
  const mod = /Mac/.test(await page.evaluate(() => navigator.platform)) ? 'Meta' : 'Control';
  for (let i = 0; i < 4 && (await boxes(page).count()) > 0; i++) await page.keyboard.press(`${mod}+z`);
  await expect(boxes(page)).toHaveCount(0);
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Text colour' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

const focusIsOnPage = (page: Page) => page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body);

test('Delete on the bar from the keyboard hands focus to the page and selects nothing', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'First', info);
  await page.keyboard.press('Escape');
  await addBox(page, { x: 100, y: 300 }, 'Second', info);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Delete text' }).focus();
  await page.keyboard.press('Enter');
  await expect(boxes(page)).toHaveCount(1);
  // Focus is on the viewer, and the other box is not selected: another Delete press removes nothing.
  await expect(viewerOf(page)).toBeFocused();
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
  await page.keyboard.press('Delete');
  await expect(boxes(page)).toHaveCount(1);
  expect(await focusIsOnPage(page)).toBe(true);
});

test('Escape on a bar button goes back to the box, a second one deselects', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Esc', info);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Bold' }).focus();
  await page.keyboard.press('Escape');
  await expect(boxes(page).first()).toBeFocused();
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'false');
});

test('undo from the bar that removes the box keeps focus on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 150 }, 'Undo me', info);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Bold' }).focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(boxes(page)).toHaveCount(0);
  await expect(page.locator('[role="toolbar"][aria-label="Text format"]')).toHaveCount(0);
  await expect(viewerOf(page)).toBeFocused();
  // Nothing became selected.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(boxes(page)).toHaveCount(1);
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'false');
});

/** Places box A, styles it Lora 18 bold caramel, and leaves nothing selected. */
async function styleBoxA(page: Page, info: TestInfo): Promise<void> {
  const format = row(page);
  await addBox(page, { x: 100, y: 100 }, 'First', info);
  await chooseFont(page, 'Lora');
  await format.getByLabel('Size').fill('18');
  await format.getByLabel('Size').press('Enter');
  await format.getByRole('button', { name: 'Bold' }).click();
  await pickColour(page, 'Caramel');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'false');
}

test("a new box takes the last styled box's style", async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await styleBoxA(page, info);
  await addBox(page, { x: 100, y: 300 }, 'Second', info);
  await expect.poll(async () => (await objects(page)).length).toBe(2);
  const [a, b] = await objects(page);
  expect(a.style).toEqual(expect.objectContaining({ font: 'lora', bold: true, size: 18 }));
  expect(a.color).not.toBe('#2A1E17');
  expect(b.style).toEqual(a.style);
  expect(b.color).toBe(a.color);
});

test("undo does not change the next box's style", async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await styleBoxA(page, info);
  const caramel = (await objects(page))[0].color;
  // The last step is the colour change.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await objects(page))[0].color).not.toBe(caramel);
  await addBox(page, { x: 100, y: 300 }, 'Third', info);
  await expect.poll(async () => (await objects(page)).length).toBe(2);
  expect((await objects(page))[1].color).toBe(caramel);
});

test('a new document starts from the default style', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await styleBoxA(page, info);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openDoc(page, 'offset.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Fresh', info);
  await expect
    .poll(() => objects(page))
    .toEqual([
      expect.objectContaining({
        color: '#2A1E17',
        style: { font: 'arimo', bold: false, italic: false, size: 12, align: 'left', underline: false },
      }),
    ]);
});

test('B, I and U are letters', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Letters', info);
  const format = row(page);
  for (const [name, letter] of [
    ['Bold', 'B'],
    ['Italic', 'I'],
    ['Underline', 'U'],
  ]) {
    const button = format.getByRole('button', { name, exact: true });
    await expect(button).toHaveText(letter);
    expect(await button.locator('svg').count()).toBe(0);
  }
  await expect(format.getByRole('button', { name: 'Bold' }).locator('span')).toHaveCSS('font-weight', '700');
  await expect(format.getByRole('button', { name: 'Italic' }).locator('span')).toHaveCSS('font-style', 'italic');
  // The underline is drawn (a rule under the letter), not text-decoration, so the letter keeps B's and I's baseline.
  const u = format.getByRole('button', { name: 'Underline' }).locator('span');
  await expect(u).toHaveCSS('text-decoration-line', 'none');
  expect(await u.evaluate((el) => getComputedStyle(el, '::after').height)).toBe('1.5px');
});

test("the U sits on B's and I's baseline", async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Letters', info);
  // A zero size inline probe in each letter's own line sits on its baseline.
  const baselines = await row(page)
    .locator('.letter span')
    .evaluateAll((spans) =>
      spans.map((span) => {
        const probe = document.createElement('i');
        probe.style.cssText = 'display:inline-block;width:0;height:0';
        span.appendChild(probe);
        const y = probe.getBoundingClientRect().bottom;
        probe.remove();
        return y;
      }),
    );
  expect(baselines).toHaveLength(3);
  expect(Math.abs(baselines[2] - baselines[0])).toBeLessThanOrEqual(0.25);
  expect(Math.abs(baselines[1] - baselines[0])).toBeLessThanOrEqual(0.25);
});

test('Smaller and Larger go to the whole size below and above, within 6 to 144', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Sized', info);
  const size = row(page).getByRole('spinbutton', { name: 'Size' });
  const set = async (value: string) => {
    await size.fill(value);
    await size.press('Enter');
    await expect.poll(async () => (await objects(page))[0].style.size).toBe(Number(value));
  };
  const step = async (name: 'Smaller' | 'Larger', expected: number) => {
    await row(page).getByRole('button', { name, exact: true }).click();
    await expect.poll(async () => (await objects(page))[0].style.size).toBe(expected);
  };
  await set('9.9');
  await step('Smaller', 9);
  await set('9.9');
  await step('Larger', 10);
  await set('10.2');
  await step('Smaller', 10);
  await step('Larger', 11);
  await set('6.4');
  await step('Smaller', 6);
  await step('Smaller', 6);
  await set('143.5');
  await step('Larger', 144);
  await step('Larger', 144);
});

test('Cmd+U or Ctrl+U in the size field toggles underline and never reaches the browser', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Under', info);
  await page.evaluate(() => {
    const w = window as unknown as { __prevented: boolean[] };
    w.__prevented = [];
    // The bubble phase of the document, after the format row's and before the window's own: what the browser would see.
    document.addEventListener('keydown', (e) => w.__prevented.push(e.defaultPrevented));
  });
  const size = row(page).getByRole('spinbutton', { name: 'Size' });
  await size.focus();
  const underline = row(page).getByRole('button', { name: 'Underline', exact: true });
  await expect(underline).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('ControlOrMeta+u');
  await expect(underline).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await objects(page))[0].style.underline).toBe(true);
  await expect(size).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { __prevented: boolean[] }).__prevented.at(-1))).toBe(true);
  await page.keyboard.press('ControlOrMeta+u');
  await expect.poll(async () => (await objects(page))[0].style.underline).toBe(false);
  // The field's own keys still work.
  await page.keyboard.press('End');
  await page.keyboard.type('4');
  await expect(size).toHaveValue('124');
});

test("a style or colour pick that changes nothing leaves the next box's style alone", async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const format = row(page);
  await addBox(page, { x: 100, y: 100 }, 'First', info);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await addBox(page, { x: 100, y: 300 }, 'Second', info);
  await format.getByRole('button', { name: 'Bold', exact: true }).click();
  await pickColour(page, 'Caramel');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // The first box is plain and roast: picking what it already has changes nothing, so it must not become the style new boxes take.
  await boxes(page).first().focus();
  await expect(format).toBeVisible();
  await format.getByRole('button', { name: 'Align left', exact: true }).click();
  await pickColour(page, 'Roast');
  await expect.poll(async () => (await objects(page)).length).toBe(2);
  const [first] = await objects(page);
  expect(first.style.bold).toBe(false);
  expect(first.color).toBe('#2A1E17');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await addBox(page, { x: 300, y: 200 }, 'Third', info);
  await expect.poll(async () => (await objects(page)).length).toBe(3);
  const third = (await objects(page))[2];
  expect(third.style.bold).toBe(true);
  expect(third.color).toBe((await objects(page))[1].color);
  expect(third.color).not.toBe('#2A1E17');
});

test('colour pop-up: swatch, custom, Escape returns focus', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Colour', info);
  await page.keyboard.press('Escape');
  const button = row(page).getByRole('button', { name: 'Text colour' });
  const popup = page.getByRole('dialog', { name: 'Text colour' });
  await expect(popup).toHaveCount(0);
  await button.click();
  await expect(popup).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(popup.getByRole('button')).toHaveCount(8);
  await expect(popup.getByRole('button', { name: 'Roast' })).toHaveAttribute('aria-pressed', 'true');
  await popup.getByRole('button', { name: 'Red' }).click();
  await expect(popup).toHaveCount(0);
  await expect.poll(async () => (await objects(page))[0].color).toBe('#B3261E');
  await button.click();
  await popup.getByLabel('Custom colour').fill('#123456');
  await expect.poll(async () => (await objects(page))[0].color).toBe('#123456');
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(button).toBeFocused();
  // The box is still selected: Escape closed only the pop-up.
  await expect(boxes(page).first()).toHaveAttribute('aria-pressed', 'true');
  // The button shows the current colour.
  await expect(button.locator('.chip')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
});

test('Delete and Backspace typed on a font option never remove the selected box', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Keep', info);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: /^Font/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('listbox', { name: 'Font' })).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expect(page.getByRole('listbox', { name: 'Font' })).toBeVisible();
  expect(await objects(page)).toHaveLength(1);
});

test('two custom text colours in a row are two undo steps', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Colour', info);
  await page.keyboard.press('Escape');
  const button = row(page).getByRole('button', { name: 'Text colour' });
  const popup = page.getByRole('dialog', { name: 'Text colour' });
  for (const value of ['#123456', '#654321']) {
    await button.click();
    await popup.getByLabel('Custom colour').fill(value);
    await expect.poll(async () => (await objects(page))[0].color).toBe(value.toUpperCase());
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
  }
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await objects(page))[0].color).toBe('#123456');
});

test('pressing row buttons while typing keeps typing', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'ab', info);
  const tap = async (name: string) => {
    const b = row(page).getByRole('button', { name, exact: true });
    if (isTouch(info)) await b.tap();
    else await b.click();
  };
  await tap('Bold');
  await tap('Align centre');
  await tap('Larger');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('c');
  await expect(editor(page)).toHaveText('abc');
  await expect
    .poll(async () => (await objects(page))[0])
    .toMatchObject({ text: 'abc', style: { bold: true, align: 'center', size: 13 } });
});

test('font menu: label not clipped, options in their own face, keyboard', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Fonts', info);
  // Typing ended, the box stays selected: the menu's keys go to the menu, not the box.
  await page.keyboard.press('Escape');
  const button = fontButton(page);
  const list = page.getByRole('listbox', { name: 'Font' });
  const names = ['Arimo', 'Tinos', 'Cousine', 'Inter', 'Roboto', 'Open Sans', 'Lora', 'Merriweather', 'Playfair Display', 'Roboto Mono', 'Caveat'];
  for (const name of names) {
    await chooseFont(page, name);
    await expect(button).toContainText(name);
    // Its face loaded, then the label fits.
    await page.evaluate(() => document.fonts.ready);
    const label = button.locator('.value');
    await expect
      .poll(() => label.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right))
      .toBe(true);
  }
  await button.click();
  await expect(list).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const options = list.getByRole('option');
  await expect(options).toHaveText(names);
  const families = await options.evaluateAll((els) => els.map((el) => getComputedStyle(el).fontFamily));
  expect(families.map((f) => /leaflet-([a-z-]+)-regular/.exec(f)?.[1])).toEqual([
    'arimo', 'tinos', 'cousine', 'inter', 'roboto', 'open-sans', 'lora', 'merriweather', 'playfair-display', 'roboto-mono', 'caveat',
  ]);
  await expect(list.getByRole('option', { name: 'Caveat' })).toHaveAttribute('aria-selected', 'true');
  if (!isTouch(info)) {
    // Keyboard: from the current one, Home goes to the first, ArrowDown on, Enter picks.
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(button).toContainText('Tinos');
    await expect(button).toBeFocused();
    await button.press('Enter');
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(button).toContainText('Tinos');
  }
});

test('the font list and colour pop-up are never clipped by the format row', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Clip', info);
  await fontButton(page).click();
  const list = page.getByRole('listbox', { name: 'Font' });
  await expect(list).toBeVisible();
  await expectUnclipped(list);
  await page.keyboard.press('Escape');
  await row(page).getByRole('button', { name: 'Text colour' }).click();
  const popup = page.getByRole('dialog', { name: 'Text colour' });
  await expect(popup).toBeVisible();
  await expectUnclipped(popup);
  // Its swatches keep the row's size: 44 px on phones, 36 px beside a box.
  const side = (await popup.locator('.swatch').first().boundingBox())!.width;
  expect(side).toBe(page.viewportSize()!.width < 768 ? 44 : 36);
  // Typing goes on while the custom colour field has focus, and a pick still styles the box.
  await popup.getByLabel('Custom colour').fill('#123456');
  await expect(editor(page)).toHaveCount(1);
  await expect.poll(async () => (await objects(page))[0].color).toBe('#123456');
});

test('Tab out of the colour pop-up closes it and goes back to its button', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Tab', info);
  await page.keyboard.press('Escape');
  const button = row(page).getByRole('button', { name: 'Text colour' });
  const popup = page.getByRole('dialog', { name: 'Text colour' });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(popup).toBeVisible();
  await expect(popup.locator('button').first()).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(popup).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(popup).toBeVisible();
  await popup.getByLabel('Custom colour').focus();
  await page.keyboard.press('Tab');
  await expect(popup).toHaveCount(0);
  await expect(button).toBeFocused();
});

/** Presses Tab (or Shift+Tab) until `target` has focus; fails after 30 presses. */
async function tabTo(page: Page, target: Locator, back = false): Promise<void> {
  for (let i = 0; i < 30; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  await expect(target).toBeFocused();
}

test('the format row moves focus with arrow keys', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Keys', info);
  await page.keyboard.press('Escape');
  const format = row(page);
  // One roving stop in the Tab order, plus the size field, which is a Tab stop of its own.
  await expect(format.locator('[tabindex="0"]')).toHaveCount(2);
  await tabTo(page, fontButton(page));
  await page.keyboard.press('ArrowRight');
  await expect(format.getByRole('button', { name: 'Smaller' })).toBeFocused();
  // The arrows pass over the size field (inside it they edit the number).
  await page.keyboard.press('ArrowRight');
  await expect(format.getByRole('button', { name: 'Larger' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(format.getByRole('button', { name: 'Bold' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(format.getByRole('button', { name: 'Larger' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(format.getByRole('button', { name: 'Delete text' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(fontButton(page)).toBeFocused();
});

test('the size field is no keyboard trap', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Keys', info);
  await page.keyboard.press('Escape');
  const format = row(page);
  const size = format.getByLabel('Size');
  await tabTo(page, fontButton(page));
  await page.keyboard.press('Tab');
  await expect(size).toBeFocused();
  // Arrows inside the field edit it, and leave focus there.
  await page.keyboard.press('ArrowLeft');
  await expect(size).toBeFocused();
  // Tab leaves the row, Shift+Tab comes back to the field, then to the roving stop.
  await page.keyboard.press('Tab');
  await expect(format.locator(':focus')).toHaveCount(0);
  await page.keyboard.press('Shift+Tab');
  await expect(size).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(fontButton(page)).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await expect(format.getByRole('button', { name: 'Bold' })).toBeFocused();
});

test('a roving stop hidden by widening falls back to the font menu', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await page.setViewportSize({ width: 390, height: 844 });
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Keys', info);
  await page.keyboard.press('Escape');
  const format = row(page);
  await tabTo(page, fontButton(page));
  await page.keyboard.press('End');
  await expect(format.getByRole('button', { name: 'Move right' })).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(format.getByRole('button', { name: 'Move right' })).toBeHidden();
  await expect(fontButton(page)).toHaveAttribute('tabindex', '0');
  await tabTo(page, fontButton(page));
});

test('no properties panel or sheet remains', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Gone', info);
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect(page.getByText('Text properties')).toHaveCount(0);
});

test('screen and saved layout agree', async ({ page }, info) => {
  test.skip(isTouch(info), 'drags the resize handle with a mouse');
  await openDoc(page, 'plain.pdf');
  const text = 'Leaflet keeps line breaks the same on screen and on paper, always.';
  await addBox(page, { x: 60, y: 120 }, text);
  // Fix the width by dragging the right edge in, so the text wraps.
  const handle = page.locator('[data-handle="right"]');
  const h = (await handle.boundingBox())!;
  const scale = await scaleOf(page, 0);
  const [before] = await objects(page);
  const target = 150; // points
  const fromX = h.x + h.width / 2;
  const startWidth = layoutText(before.text, before.style, null).width;
  await page.mouse.move(fromX, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(fromX - (startWidth - target) * scale, h.y + h.height / 2, { steps: 8 });
  await page.mouse.up();
  const [obj] = await objects(page);
  expect(obj.width).not.toBeNull();
  const layout = layoutText(obj.text, obj.style, obj.width);
  expect(layout.lines.length).toBeGreaterThanOrEqual(3);

  // On screen: each line's text and position (in points from the box's top-left).
  const shown = await boxes(page)
    .first()
    .evaluate((el, scale) => {
      const origin = el.getBoundingClientRect();
      return [...el.querySelectorAll<HTMLElement>('.line')].map((line) => {
        const r = line.getBoundingClientRect();
        return { text: line.textContent, x: (r.left - origin.left) / scale, y: (r.top - origin.top) / scale };
      });
    }, scale);
  expect(shown.map((l) => l.text)).toEqual(layout.lines.map((l) => l.text));
  layout.lines.forEach((line, i) => {
    expect(shown[i].x).toBeCloseTo(line.x, 0);
    expect(Math.abs(shown[i].y - i * layout.lineHeight)).toBeLessThan(0.5);
  });

  // Saved: each line starts where the layout put it.
  const bytes = await savedBytes(page);
  for (const [i, line] of layout.lines.entries()) {
    const [first] = charsOf(bytes, line.text.trimEnd());
    expect(first, line.text).toMatchObject({ x: near(obj.x + line.x), y: near(obj.y + i * layout.lineHeight + layout.ascent) });
  }
});

test('a box near the right edge wraps and stays on its page', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const width = 595;
  const sentence = 'This sentence is far too long to fit beside the edge of the page.';
  await addBox(page, { x: width - 20, y: 100 }, sentence, info);
  const [obj] = await objects(page);
  const layout = layoutText(obj.text, obj.style, obj.width);
  expect(obj.width).not.toBeNull();
  expect(obj.x + layout.width).toBeLessThanOrEqual(width + 1e-6);
  expect(obj.x).toBeGreaterThanOrEqual(0);
  expect(layout.lines.length).toBeGreaterThan(1);
  // Nothing drawn outside the page either.
  const pageRect = (await page.locator('[data-page="0"]').boundingBox())!;
  const lines = await boxes(page).locator('.line').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { right: r.right };
    }),
  );
  for (const l of lines) expect(l.right).toBeLessThanOrEqual(pageRect.x + pageRect.width + 1);
  const bytes = await savedBytes(page);
  const saved = savedChars(bytes).map((c) => c.c).join('');
  expect(saved.replace(/\s+/g, '')).toContain(sentence.replace(/\s+/g, ''));
});

test('a box near the bottom moves up as it grows', async ({ page }, info) => {
  // offset.pdf: 300 x 250 points, so its bottom edge is on screen.
  await openDoc(page, 'offset.pdf');
  const height = 250;
  await addBox(page, { x: 100, y: height - 10 }, 'One', info);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Two');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Three');
  const [obj] = await objects(page);
  const layout = layoutText(obj.text, obj.style, obj.width);
  expect(obj.y + layout.height).toBeLessThanOrEqual(height + 1e-6);
  expect(obj.y).toBeGreaterThanOrEqual(0);
});

test('resizing keeps a growing box on its page', async ({ page }, info) => {
  test.skip(isTouch(info), 'drags the resize handle with a mouse');
  await openDoc(page, 'offset.pdf');
  await addBox(page, { x: 100, y: 236 }, 'Narrow me down to many lines', info);
  const handle = page.locator('[data-handle="right"]');
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x - 120, h.y + h.height / 2, { steps: 6 });
  await page.mouse.up();
  const [obj] = await objects(page);
  const layout = layoutText(obj.text, obj.style, obj.width);
  expect(layout.lines.length).toBeGreaterThan(1);
  expect(obj.y + layout.height).toBeLessThanOrEqual(250 + 1e-6);
});

test('text inserted without key presses is kept', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'insertText and clipboard permissions are Chromium paths');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'A');
  await page.keyboard.insertText('BC');
  await expect(editor(page)).toHaveText('ABC');
  await expect.poll(async () => (await objects(page))[0].text).toBe('ABC');
});

test('pasting formatted text inserts it plain', async ({ page, browserName, context }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium only');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Start ');
  const paste = async (items: Record<string, string>) => {
    await page.evaluate(async (items) => {
      const blobs = Object.fromEntries(Object.entries(items).map(([type, text]) => [type, new Blob([text], { type })]));
      await navigator.clipboard.write([new ClipboardItem(blobs)]);
    }, items);
    await page.keyboard.press('ControlOrMeta+v');
  };
  await paste({ 'text/html': '<b>Bold</b> <i>words</i>', 'text/plain': 'Bold words' });
  await expect(editor(page)).toHaveText('Start Bold words');
  await paste({ 'text/html': '<p><b>Only</b> html</p>' });
  await expect.poll(async () => (await objects(page))[0].text).toMatch(/^Start Bold words\s*Only html\s*$/);
  // No formatting made it into the box, and the box shows what the model holds.
  expect(await editor(page).evaluate((el) => el.querySelectorAll('b, i, p, span, div').length)).toBe(0);
  const [obj] = await objects(page);
  await expect(editor(page)).toHaveText(obj.text);
});

/** Every content stream of a saved page, decoded and joined. */
function pageContent(bytes: Uint8Array, index = 0): string {
  const doc = new PDFDocument(bytes);
  try {
    const contents = doc.findPage(index).get('Contents');
    const streams = contents.isArray() ? Array.from({ length: contents.length }, (_, i) => contents.get(i)) : [contents];
    return streams.map((s) => s.readStream().asString()).join('\n');
  } finally {
    doc.destroy();
  }
}

test('underline toggles from the keyboard while typing and saves', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard shortcut');
  await openDoc(page, 'plain.pdf');
  await addBox(page, { x: 100, y: 100 }, 'Under');
  await page.keyboard.press('ControlOrMeta+u');
  // Still typing, in the same box.
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('lined');
  await expect(editor(page)).toHaveText('Underlined');
  const [obj] = await objects(page);
  expect(obj.style.underline).toBe(true);
  await expect(row(page).getByRole('button', { name: 'Underline' })).toHaveAttribute('aria-pressed', 'true');
  // On screen: one rectangle under the line, where the layout puts it.
  const scale = await scaleOf(page, 0);
  const layout = layoutText(obj.text, obj.style, obj.width);
  const mark = boxes(page).locator('.underline');
  await expect(mark).toHaveCount(1);
  const shown = await boxes(page)
    .first()
    .evaluate((el, scale) => {
      const origin = el.getBoundingClientRect();
      const r = el.querySelector('.underline')!.getBoundingClientRect();
      return { x: (r.left - origin.left) / scale, y: (r.top - origin.top) / scale, w: r.width / scale, h: r.height / scale };
    }, scale);
  expect(shown.x).toBeCloseTo(layout.lines[0].x, 0);
  expect(Math.abs(shown.y - (layout.ascent + layout.underline!.offset))).toBeLessThan(0.5);
  expect(Math.abs(shown.w - layout.lines[0].inkWidth)).toBeLessThan(0.5);
  // Saved: a filled rectangle in the box's marked content.
  const content = pageContent(await savedBytes(page));
  const drawn = content.slice(content.indexOf('/Leaflet <<'));
  expect(drawn).toMatch(/ re\s+f/);
  // Toggled off again from the keyboard: one more step to undo.
  await page.keyboard.press('ControlOrMeta+u');
  await expect(mark).toHaveCount(0);
  // Each toggle is its own step: undo turns the underline back on, then (past the typing of
  // 'lined') off, leaving the text as it was at each point.
  await page.keyboard.press('Escape');
  const undoButton = page.getByRole('button', { name: 'Undo' });
  await undoButton.click();
  await expect(mark).toHaveCount(1);
  await expect.poll(async () => (await objects(page))[0]).toMatchObject({ text: 'Underlined', style: { underline: true } });
  await undoButton.click();
  await expect.poll(async () => (await objects(page))[0]).toMatchObject({ text: 'Under', style: { underline: true } });
  await undoButton.click();
  await expect(mark).toHaveCount(0);
  await expect.poll(async () => (await objects(page))[0]).toMatchObject({ text: 'Under', style: { underline: false } });
});

test('the format row toggles underline, and it stays on the page', async ({ page }, info) => {
  await openDoc(page, 'plain.pdf');
  const width = 595;
  await addBox(page, { x: width - 30, y: 100 }, 'Underlined near the edge', info);
  await row(page).getByRole('button', { name: 'Underline' }).click();
  await expect.poll(async () => (await objects(page))[0].style.underline).toBe(true);
  const pageRect = (await page.locator('[data-page="0"]').boundingBox())!;
  const marks = await boxes(page).locator('.underline').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
  expect(marks.length).toBeGreaterThan(1);
  for (const right of marks) expect(right).toBeLessThanOrEqual(pageRect.x + pageRect.width + 1);
  await row(page).getByRole('button', { name: 'Underline' }).click();
  await expect(boxes(page).locator('.underline')).toHaveCount(0);
});
