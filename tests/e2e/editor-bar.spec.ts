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

test('phone tab order reaches Save before the bottom tools', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no Tab key on touch devices');
  await page.setViewportSize({ width: 390, height: 844 });
  await openFixture(page, 'plain.pdf');
  await page.getByRole('button', { name: 'Back to start' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Save' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Select' })).toBeFocused();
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

test('the Image and Shapes buttons follow Text and are as big as the other tools', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  const bar = page.getByRole('toolbar', { name: 'Document toolbar' });
  await expect(bar.getByRole('button', { name: 'Select' })).toBeVisible();
  const names = await bar.getByRole('group', { name: 'Tools' }).getByRole('button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(names.slice(0, 5)).toEqual(['Select', 'Text', 'Image', 'Shapes', 'Undo']);
  const text = (await bar.getByRole('button', { name: 'Text', exact: true }).boundingBox())!;
  const image = (await bar.getByRole('button', { name: 'Image', exact: true }).boundingBox())!;
  expect(image.height).toBeCloseTo(text.height, 1);
  expect(image.width).toBeCloseTo(text.width, 1);
  expect(image.height).toBeGreaterThanOrEqual(43.9);
  expect(image.x).toBeGreaterThan(text.x);
});

test('the bottom bar still fits at 375 px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await openFixture(page, 'plain.pdf');
  const tools = page.locator('.tools');
  await expect(tools).toBeVisible();
  expect(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Every tool is a full 44 px target inside the window.
  const boxes = await tools.getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
  for (const b of boxes) {
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.right).toBeLessThanOrEqual(375);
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
