// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dropFixture, leaveDrag, openFixture } from './helpers';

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
  await expect(bar.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0); // landing gone
});

test('close returns to the landing page', async ({ page }) => {
  await recordEngineOps(page);
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.getByRole('button', { name: 'Back to start' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Edit PDFs right here. They never leave your device.' }),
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

test('focus stays on Zoom in when it reaches the maximum', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  await zoomIn.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('Enter');
  await expect(page.locator('output')).toHaveText('400%');
  await expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
  await expect(zoomIn).toBeFocused();
  // Pressing again at the limit changes nothing.
  await page.keyboard.press('Enter');
  await expect(page.locator('output')).toHaveText('400%');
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
  // The tools come before the zoom group and Save in the page, as on wide screens.
  for (const name of ['Undo', 'Redo', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact', 'Zoom out', 'Zoom in', 'Fit width', 'Save']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name, exact: true }), name).toBeFocused();
  }
});

/** Renders CSS colours through a canvas, so any syntax the browser computes (rgb, color(), color-mix) reads as sRGB. */
async function hoverColours(page: Page, name: string) {
  const button = page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name, exact: true });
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
    // What the button sits on: every ancestor's background up to the bar, outermost painted first
    // (Zoom in sits on the zoom group's --bg, not the bar's --surface).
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
      for (const name of ['Zoom in', 'Back to start', 'Save']) {
        const hover = await hoverColours(page, name);
        // A tint you can actually see: at least a 1.12:1 step from what it sits on.
        expect(hover.tint, name).toBeGreaterThanOrEqual(1.12);
        expect(hover.iconContrast, name).toBeGreaterThanOrEqual(3);
      }
    });
  });
}

test('the tools row reads Undo, Redo, Select, Text, Edit text, Image, Shapes, Pen, Highlighter, Markup, Comment, Redact, and its buttons are as big as each other', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByRole('button', { name: 'Select' })).toBeVisible();
  const names = await bar.getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names).toEqual(['Undo', 'Redo', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact']);
  const text = (await bar.getByRole('button', { name: 'Text', exact: true }).boundingBox())!;
  const image = (await bar.getByRole('button', { name: 'Image', exact: true }).boundingBox())!;
  expect(image.height).toBeCloseTo(text.height, 1);
  expect(image.width).toBeCloseTo(text.width, 1);
  expect(image.height).toBeGreaterThanOrEqual(43.9);
  expect(image.x).toBeGreaterThan(text.x);
});

test('the bottom bar at 375 px holds twelve full 44 px targets, which scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openFixture(page, 'plain.pdf');
  const tools = page.locator('.tools');
  await expect(tools).toBeVisible();
  // Twelve tools are wider than the screen here (the row scrolls sideways), and the page never does.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(tools.getByRole('button')).toHaveCount(12);
  const boxes = await tools.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
  for (const b of boxes) {
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.left).toBeGreaterThanOrEqual(0);
  }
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

test('wide screens: Back, name, tools, then zoom directly before Save, in the page and on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByRole('button', { name: 'Save' })).toBeVisible();
  const expected = ['Back to start', 'Undo', 'Redo', 'Select', 'Text', 'Edit text', 'Image', 'Shapes', 'Pen', 'Highlighter', 'Markup', 'Comment', 'Redact', 'Zoom out', 'Zoom in', 'Fit width', 'Save'];
  expect(await buttonNames(page)).toEqual(expected);
  // The same left to right on screen, with the file name after Back to start and before the tools.
  const lefts = await bar.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  const name = (await bar.getByText('plain.pdf').boundingBox())!;
  expect(name.x).toBeGreaterThan((await bar.getByRole('button', { name: 'Back to start' }).boundingBox())!.x);
  expect(name.x + name.width).toBeLessThanOrEqual((await bar.getByRole('button', { name: 'Undo' }).boundingBox())!.x);
  // One row: every button sits on the same line.
  const tops = await bar.getByRole('button').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBeLessThanOrEqual(2);
  // The zoom group ends right where Save begins (a gap, not other controls).
  const fit = (await bar.getByRole('button', { name: 'Fit width' }).boundingBox())!;
  const save = (await bar.getByRole('button', { name: 'Save' }).boundingBox())!;
  expect(save.x - (fit.x + fit.width)).toBeLessThan(40);
});

for (const [width, height] of [[375, 667], [360, 640]]) {
  test(`phones at ${width} px: the slim header holds Back, the name, the zoom buttons and Save; the bottom row the tools`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openFixture(page, 'plain.pdf');
    const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
    const tools = bar.locator('.tools');
    await expect(tools).toBeVisible();

    const header = ['Back to start', 'Zoom out', 'Zoom in', 'Fit width', 'Save'];
    let previousRight = 0;
    for (const name of header) {
      const box = (await bar.getByRole('button', { name, exact: true }).boundingBox())!;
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
    // The percentage is announced but takes no room.
    const percent = bar.locator('output');
    await expect(percent).toHaveText(/^\d+%$/);
    const small = (await percent.boundingBox())!;
    expect(small.width).toBeLessThanOrEqual(1);
    expect(await percent.getAttribute('aria-live')).toBe('polite');

    // The bottom row: the twelve tools, each a full 44 px target, scrolling sideways (the page itself never does).
    expect(await tools.getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual([
      'Undo',
      'Redo',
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
    // Twelve tools may hold more than fits (at 360 px they do): the row scrolls sideways, the page never does,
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
  for (let i = 0; i < 11; i++) await page.keyboard.press('Tab');
  const markup = page.getByRole('button', { name: 'Redact', exact: true });
  await expect(markup).toBeFocused();
  const [row, last] = [(await tools.boundingBox())!, (await markup.boundingBox())!];
  expect(last.x).toBeGreaterThanOrEqual(row.x - 1);
  expect(last.x + last.width).toBeLessThanOrEqual(row.x + row.width + 1);
  expect(await tools.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
});

test('the zoom buttons change the zoom on wide and on phone layouts', async ({ page }) => {
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await openFixture(page, 'plain.pdf');
    const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
    const percent = bar.locator('output');
    await expect(percent).toHaveText(/^\d+%$/);
    const level = async () => Number.parseInt((await percent.textContent())!, 10);
    const start = await level();
    await bar.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(level).toBeGreaterThan(start);
    await bar.getByRole('button', { name: 'Zoom out' }).click();
    await bar.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(level).toBeLessThan(start);
  }
});
