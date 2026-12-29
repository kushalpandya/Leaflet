// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { ZOOM_STEPS } from '../../src/viewer/layout';
import { dropFixture, leaveDrag, openFixture, zoomBy, zoomButton, zoomPercent } from './helpers';

/**
 * Records the `op` of every request the page sends to the engine worker in `window.__engineOps`.
 * Requests whose op is in `drop` are recorded but never sent, so their promises never settle.
 */
async function recordEngineOps(page: Page, drop: string[] = []): Promise<void> {
  await page.addInitScript((drop) => {
    const ops: string[] = [];
    (window as unknown as { __engineOps: string[] }).__engineOps = ops;
    const post = Worker.prototype.postMessage as (this: Worker, ...args: unknown[]) => void;
    Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
      const op = (args[0] as { op?: unknown } | null)?.op;
      if (typeof op === 'string') {
        ops.push(op);
        if (drop.includes(op)) return;
      }
      post.apply(this, args);
    } as Worker['postMessage'];
  }, drop);
}

const engineOps = (page: Page) => page.evaluate(() => (window as unknown as { __engineOps: string[] }).__engineOps);

test('open document shows the editor bar', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByText('plain.pdf')).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Select', pressed: true })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Save' })).toBeEnabled();
  await expect(zoomButton(page)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0); // landing gone
});

test('close returns to the landing page', async ({ page }) => {
  await recordEngineOps(page);
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Edit PDFs in your browser. Works offline.' }),
  ).toBeVisible();
  // The document is freed in the engine, not just hidden until the next open replaces it.
  await expect.poll(() => engineOps(page)).toContain('close');
  // Keyboard users land on the way to open another file.
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeFocused();
  await openFixture(page, 'rotated.pdf');
  await expect(page.locator('[data-page]')).toHaveCount(1);
  const ops = (await engineOps(page)).filter((op) => op === 'open' || op === 'close');
  expect(ops).toEqual(['open', 'close', 'open']);
});

test('a save cut short by Close leaves the next document savable', async ({ page }) => {
  // The engine never answers the save, so it stays in progress.
  await recordEngineOps(page, ['save']);
  await openFixture(page, 'plain.pdf');
  const save = page.getByRole('button', { name: 'Save' });
  await save.click();
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openFixture(page, 'rotated.pdf');
  await expect(page.locator('[data-page]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-disabled', 'true');
});

test('dropping a PDF on an open document replaces it', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  expect(await dropFixture(page, 'plain.pdf')).toEqual({ dragover: true, drop: true });
  await expect(page.locator('[data-page]')).toHaveCount(2);
});

test('zoom menu button shows the percentage', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const button = zoomButton(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-label', /^Zoom, \d+%$/);
  await expect(button).toHaveAttribute('aria-haspopup', 'menu');
  const percent = await zoomPercent(page);
  await expect(button).toContainText(`${percent}%`);
  // The percentage is always visible, phones included.
  const label = (await button.getByText(`${percent}%`).boundingBox())!;
  expect(label.width).toBeGreaterThan(20);
  const box = (await button.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(43.9);
  expect(box.width).toBeGreaterThanOrEqual(43.9);
});

test('zoom menu steps and stays open', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await zoomBy(page, '100%');
  const start = ZOOM_STEPS.indexOf(1);
  await zoomButton(page).click();
  const menu = page.getByRole('menu', { name: 'Zoom' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Zoom in', exact: true }).click();
  await menu.getByRole('menuitem', { name: 'Zoom in', exact: true }).click();
  await expect(menu).toBeVisible();
  await expect(zoomButton(page)).toHaveAttribute('aria-label', `Zoom, ${ZOOM_STEPS[start + 2] * 100}%`);
  await menu.getByRole('menuitem', { name: 'Zoom out', exact: true }).click();
  await expect(menu).toBeVisible();
  await expect(zoomButton(page)).toHaveAttribute('aria-label', `Zoom, ${ZOOM_STEPS[start + 1] * 100}%`);
});

test('zoom changes are announced by a live region outside the button', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await zoomBy(page, '100%');
  const status = page.locator('.zoom-status');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveText('100%');
  // Not inside the button, whose own name is read once, as focus arrives.
  await expect(zoomButton(page).locator('.zoom-status')).toHaveCount(0);
  await zoomButton(page).click();
  await page.getByRole('menu', { name: 'Zoom' }).getByRole('menuitem', { name: 'Zoom in', exact: true }).click();
  await expect(status).toHaveText(`${ZOOM_STEPS[ZOOM_STEPS.indexOf(1) + 1] * 100}%`);
  // The status is visually hidden: it takes no room in the bar.
  const box = (await status.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(2);
  expect(box.height).toBeLessThanOrEqual(2);
});

test('zoom presets are radio items and close the menu', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await zoomButton(page).click();
  const menu = page.getByRole('menu', { name: 'Zoom' });
  const presets = menu.getByRole('menuitemradio');
  await expect(presets).toHaveCount(6);
  expect(await presets.evaluateAll((els) => els.map((el) => el.textContent!.trim()))).toEqual(['50%', '75%', '100%', '125%', '150%', '200%']);
  await menu.getByRole('menuitemradio', { name: '150%', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(zoomButton(page)).toHaveAttribute('aria-label', 'Zoom, 150%');
  await zoomButton(page).click();
  await expect(menu.getByRole('menuitemradio', { name: '150%', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.locator('[aria-checked="true"]')).toHaveCount(1);
});

test('Fit width closes the menu and goes back to the fitted percentage', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  const menu = page.getByRole('menu', { name: 'Zoom' });
  const fit = async () => {
    await zoomButton(page).click();
    await menu.getByRole('menuitem', { name: 'Fit width', exact: true }).click();
    await expect(menu).toBeHidden();
    return zoomPercent(page);
  };
  const fitted = await fit();
  await zoomBy(page, fitted === 50 ? '200%' : '50%');
  expect(await zoomPercent(page)).not.toBe(fitted);
  await zoomButton(page).click();
  await menu.getByRole('menuitem', { name: 'Fit width', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(zoomButton(page)).toHaveAttribute('aria-label', `Zoom, ${fitted}%`);
});

test('Zoom in is disabled at 400% and Zoom out at 25%', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no keyboard on touch devices');
  await openFixture(page, 'plain.pdf');
  const button = zoomButton(page);
  const menu = page.getByRole('menu', { name: 'Zoom' });
  const zoomIn = menu.getByRole('menuitem', { name: 'Zoom in', exact: true });
  await button.focus();
  await page.keyboard.press('ArrowDown');
  await expect(zoomIn).toBeFocused();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-label', 'Zoom, 400%');
  await expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
  await expect(zoomIn).toBeFocused();
  // Pressing again at the limit changes nothing, and the menu stays open.
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-label', 'Zoom, 400%');
  await expect(menu).toBeVisible();
  await expect(zoomIn).toBeFocused();
  // The other limit.
  const zoomOut = menu.getByRole('menuitem', { name: 'Zoom out', exact: true });
  await zoomOut.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-label', 'Zoom, 25%');
  await expect(zoomOut).toHaveAttribute('aria-disabled', 'true');
  await expect(zoomIn).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-label', 'Zoom, 25%');
  await expect(zoomOut).toBeFocused();
});

test('zoom menu keyboard', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no keyboard on touch devices');
  await openFixture(page, 'plain.pdf');
  const button = zoomButton(page);
  const menu = page.getByRole('menu', { name: 'Zoom' });
  const items = menu.getByRole('menuitem');
  const radios = menu.getByRole('menuitemradio');
  await button.focus();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(0)).toBeFocused();
  await expect(items.nth(0)).toHaveAccessibleName('Zoom in');
  // The separator is skipped: Fit width is followed by the first preset.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(2)).toBeFocused();
  await expect(menu.getByRole('separator')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(radios.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items.nth(2)).toBeFocused();
  await page.keyboard.press('End');
  await expect(radios.nth(5)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(items.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(radios.nth(5)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  // ArrowUp opens it too; Tab closes it.
  await page.keyboard.press('ArrowUp');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
});

test('dragging over an open document shows the drop overlay', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await dropFixture(page, 'rotated.pdf', { drop: false });
  await expect(page.getByText('Drop to open')).toBeVisible();
  await leaveDrag(page);
  await expect(page.getByText('Drop to open')).toHaveCount(0);
});

test('phone layout puts tools at the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'plain.pdf');
  const save = page.getByRole('button', { name: 'Save' });
  const tool = page.getByRole('button', { name: 'Select' });
  await expect(tool).toBeVisible();
  expect((await tool.boundingBox())!.y).toBeGreaterThan(700);
  expect((await save.boundingBox())!.y).toBeLessThan(80);
});

test('wide screens have one top bar, with no format row until a box is selected', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  const bar = (await page.getByRole('toolbar', { name: 'Document toolbar' }).boundingBox())!;
  await expect(page.getByRole('toolbar', { name: 'Text format' })).toHaveCount(0);
  // Pages start directly under the top bar.
  const viewer = (await page.getByRole('region', { name: 'Document pages' }).boundingBox())!;
  expect(Math.abs(viewer.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);
});

test('wide screens: the format bar is one line of 36 px controls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  const at = (await page.locator('[data-page="0"]').boundingBox())!;
  await page.mouse.click(at.x + 150, at.y + 200);
  const format = page.getByRole('toolbar', { name: 'Text format' });
  await expect(format).toBeVisible();
  expect((await format.boundingBox())!.height).toBeLessThan(56);
  expect(await format.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Every control is 36 px tall (Smaller, the size and Larger together as one field).
  const heights = await format
    .locator('[data-item]')
    .evaluateAll((els) =>
      els
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => (el.closest('.size') ?? el).getBoundingClientRect().height),
    );
  expect(new Set(heights)).toEqual(new Set([36]));
});

test('phone tab order walks the header and the bottom tools, with no stop of the scrolling row', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no Tab key on touch devices');
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'plain.pdf');
  await page.getByRole('button', { name: 'Back to start' }).focus();
  // The tools come before the zoom menu, Reset and Save in the page, as on wide screens.
  for (const name of ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name, exact: true }), name).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(zoomButton(page)).toBeFocused();
  await page.keyboard.press('Tab');
  // Reset is disabled but still a Tab stop (aria-disabled), as Undo and Redo are.
  await expect(page.getByRole('button', { name: 'Reset to original', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
});

/** Renders CSS colours through a canvas, so any syntax the browser computes (rgb, color(), color-mix) reads as sRGB. */
async function hoverColours(page: Page, name: string | RegExp) {
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  const button = typeof name === 'string' ? bar.getByRole('button', { name, exact: true }) : bar.getByRole('button', { name });
  await button.hover();
  // Let any background transition finish.
  await page.waitForTimeout(250);
  return button.evaluate((el) => {
    const bar = el.closest('[role="toolbar"]')!;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const paint = (...layers: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const fill of layers) {
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const luminance = ([r, g, b]: number[]) => {
      const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const contrast = (a: number[], b: number[]) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    // What the button sits on: every ancestor's background up to the bar, outermost painted first.
    const under: string[] = [];
    for (let node = el.parentElement; node; node = node.parentElement) {
      under.unshift(getComputedStyle(node).backgroundColor);
      if (node === bar) break;
    }
    const surface = paint(getComputedStyle(bar).backgroundColor);
    const parent = paint(...under);
    const background = paint(...under, getComputedStyle(el).backgroundColor);
    const icon = paint(...under, getComputedStyle(el).backgroundColor, getComputedStyle(el).color);
    return {
      surface,
      background,
      iconContrast: contrast(icon, background),
      tint: contrast(background, parent),
      onSurface: contrast(background, surface),
    };
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`hover in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('the pressed Select tool keeps its look and contrast', async ({ page }, testInfo) => {
      test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no hover on touch devices');
      await openFixture(page, 'plain.pdf');
      const select = await hoverColours(page, 'Select');
      // Pressed is an ink fill that stands out from the bar as a UI component (3:1).
      expect(select.onSurface).toBeGreaterThanOrEqual(3);
      expect(select.iconContrast).toBeGreaterThanOrEqual(3);
    });

    test('other buttons show a visible hover', async ({ page }, testInfo) => {
      test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no hover on touch devices');
      await openFixture(page, 'plain.pdf');
      for (const name of [/^Zoom, \d+%$/, 'Back to start', 'Save']) {
        const hover = await hoverColours(page, name);
        // A tint you can actually see: at least a 1.12:1 step from what it sits on.
        expect(hover.tint, String(name)).toBeGreaterThanOrEqual(1.12);
        expect(hover.iconContrast, String(name)).toBeGreaterThanOrEqual(3);
      }
    });
  });
}

test('the tools row reads Undo, Redo, Cut, Copy, Paste, Select, Text, Edit text, Image, Shapes, Pen, Highlighter, Markup, Comment, Redact, and its buttons are as big as each other', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByRole('button', { name: 'Select' })).toBeVisible();
  const names = await bar.getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names).toEqual(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact']);
  const text = (await bar.getByRole('button', { name: 'Text', exact: true }).boundingBox())!;
  const image = (await bar.getByRole('button', { name: 'Image', exact: true }).boundingBox())!;
  expect(image.height).toBeCloseTo(text.height, 1);
  expect(image.width).toBeCloseTo(text.width, 1);
  expect(image.height).toBeGreaterThanOrEqual(43.9);
  expect(image.x).toBeGreaterThan(text.x);
});

test('the image format bar has 36 px controls beside the picture and 44 px ones on phones', async ({ page }) => {
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await openFixture(page, 'plain.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Image', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'Image from file' }).click();
    await (await chooser).setFiles(fileURLToPath(new URL('../fixtures/out/alpha.png', import.meta.url)));
    const format = page.getByRole('toolbar', { name: 'Image format' });
    await expect(format).toBeVisible();
    const heights = await format
      .locator('[data-item]')
      .evaluateAll((els) => els.filter((el) => el.getClientRects().length > 0).map((el) => el.getBoundingClientRect().height));
    expect(new Set(heights)).toEqual(new Set([width >= 768 ? 36 : 44]));
    // The bar never covers the rotate handle.
    if (width >= 768) {
      const bar = (await format.boundingBox())!;
      const handle = (await page.locator('[data-handle="rotate"]').boundingBox())!;
      expect(bar.y + bar.height).toBeLessThanOrEqual(handle.y + 1);
    }
  }
});

/** The accessible names of the Document toolbar's buttons, in page order. */
const buttonNames = (page: Page) =>
  page
    .getByRole('toolbar', { name: 'Document toolbar' })
    .getByRole('button')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent!.trim()));

test('wide screens: Back, name, tools, then the zoom menu and Reset directly before Save, in the page and on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByRole('button', { name: 'Save' })).toBeVisible();
  const expected = ['Back to start', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact', 'Zoom', 'Reset to original', 'Save'];
  // The zoom menu's name carries the percentage.
  expect((await buttonNames(page)).map((n) => n.replace(/^Zoom, \d+%$/, 'Zoom'))).toEqual(expected);
  // The same left to right on screen, with the file name after Back to start and before the tools.
  const lefts = await bar.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  const name = (await bar.getByText('plain.pdf').boundingBox())!;
  expect(name.x).toBeGreaterThan((await bar.getByRole('button', { name: 'Back to start' }).boundingBox())!.x);
  expect(name.x + name.width).toBeLessThanOrEqual((await bar.getByRole('button', { name: 'Undo' }).boundingBox())!.x);
  // One row: every button sits on the same line.
  const tops = await bar.getByRole('button').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBeLessThanOrEqual(2);
  // The zoom menu, then Reset, then Save, close together (a gap, not other controls).
  const zoom = (await zoomButton(page).boundingBox())!;
  const reset = (await bar.getByRole('button', { name: 'Reset to original' }).boundingBox())!;
  const save = (await bar.getByRole('button', { name: 'Save' }).boundingBox())!;
  expect(reset.x - (zoom.x + zoom.width)).toBeLessThan(40);
  expect(save.x - (reset.x + reset.width)).toBeLessThan(40);
});

for (const [width, height] of [[375, 667], [360, 640]]) {
  test(`phones at ${width} px: the slim header holds Back, the name, the zoom menu, Reset and Save; the bottom row the tools`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFixture(page, 'plain.pdf');
    const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
    const tools = bar.locator('.tools');
    await expect(tools).toBeVisible();

    const header = ['Back to start', zoomButton(page), 'Reset to original', 'Save'];
    let previousRight = 0;
    for (const entry of header) {
      const name = typeof entry === 'string' ? entry : 'Zoom';
      const button = typeof entry === 'string' ? bar.getByRole('button', { name: entry, exact: true }) : entry;
      const box = (await button.boundingBox())!;
      expect(box.width, name).toBeGreaterThanOrEqual(43.9);
      expect(box.height, name).toBeGreaterThanOrEqual(43.9);
      expect(box.y + box.height, name).toBeLessThan(100);
      expect(box.x, name).toBeGreaterThanOrEqual(previousRight);
      expect(box.x + box.width, name).toBeLessThanOrEqual(width);
      previousRight = box.x + box.width;
    }
    // The name keeps what room is left, with an ellipsis.
    const name = bar.locator('.name');
    const nameBox = (await name.boundingBox())!;
    expect(nameBox.width).toBeGreaterThanOrEqual(40);
    expect(await name.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
    // The percentage is always visible: it is the zoom menu's label.
    await expect(zoomButton(page)).toContainText(/\d+%/);

    // The bottom row: the fifteen tools, each a full 44 px target, scrolling sideways (the page itself never does).
    expect(await tools.getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual([
      'Undo',
      'Redo',
      'Cut',
      'Copy',
      'Paste',
      'Select',
      'Text',
      'Edit text',
      'Image',
      'Shapes',
      'Pen',
      'Highlighter',
      'Markup',
      'Comment',
      'Redact',
    ]);
    for (const b of await tools.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()))) {
      expect(b.width).toBeGreaterThanOrEqual(43.9);
      expect(b.height).toBeGreaterThanOrEqual(43.9);
      expect(b.left).toBeGreaterThanOrEqual(0);
    }
    // Fifteen tools may hold more than fits (at 360 px they do): the row scrolls sideways, the page never does,
    // and the last tool can be brought into view.
    await tools.getByRole('button', { name: 'Redact', exact: true }).scrollIntoViewIfNeeded();
    const last = await tools.getByRole('button', { name: 'Redact', exact: true }).evaluate((el) => el.getBoundingClientRect());
    expect(last.right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('the bottom row scrolls sideways when it holds more than fits, and focus scrolls the control into view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 200, height: 600 });
  await openFixture(page, 'plain.pdf');
  const tools = page.getByRole('toolbar', { name: 'Document toolbar' }).locator('.tools');
  await expect(tools).toBeVisible();
  expect(await tools.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const style = await tools.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      overflowX: s.overflowX,
      scrollbarWidth: s.scrollbarWidth,
      overscrollX: s.overscrollBehaviorX,
      touchAction: s.touchAction,
      barWidth: (el as HTMLElement).offsetWidth - el.clientWidth,
      barHeight: (el as HTMLElement).offsetHeight - el.clientHeight - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth),
    };
  });
  expect(['auto', 'scroll']).toContain(style.overflowX);
  expect(style.overscrollX).toBe('contain');
  expect(style.touchAction).toContain('pan-x');
  // Its scrollbar is hidden (no room taken), in every engine.
  expect(style.barHeight).toBe(0);
  if (testInfo.project.name !== 'webkit' && !testInfo.project.use.isMobile) expect(style.scrollbarWidth).toBe('none');
  expect(await tools.evaluate((el) => el.scrollLeft)).toBe(0);
  // Tab to the last tool: the row follows focus, and Tab never stops on the row itself.
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no Tab key on touch devices');
  await page.getByRole('button', { name: 'Undo', exact: true }).focus();
  for (let i = 0; i < 14; i++) await page.keyboard.press('Tab');
  const markup = page.getByRole('button', { name: 'Redact', exact: true });
  await expect(markup).toBeFocused();
  const [row, last] = [(await tools.boundingBox())!, (await markup.boundingBox())!];
  expect(last.x).toBeGreaterThanOrEqual(row.x - 1);
  expect(last.x + last.width).toBeLessThanOrEqual(row.x + row.width + 1);
  expect(await tools.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
});

test('the zoom menu changes the zoom on wide and on phone layouts', async ({ page }) => {
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await openFixture(page, 'plain.pdf');
    await expect(zoomButton(page)).toBeVisible();
    await zoomBy(page, '100%');
    await zoomBy(page, 'Zoom in');
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(100);
    await zoomBy(page, 'Zoom out');
    await zoomBy(page, 'Zoom out');
    await expect.poll(() => zoomPercent(page)).toBeLessThan(100);
  }
});
