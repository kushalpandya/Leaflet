// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import type { ImageObject, InkObject, PageObject } from '../../src/engine/types';
import type { RememberedSignature } from '../../src/recents/store';
import { captureSaves, openFixture } from './helpers';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

// "Ready to work offline" and the install hint would move the pages the placement tests measure.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const inks = async (page: Page) => (await objects(page)).filter((o): o is InkObject => o.type === 'ink');
const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const imageButton = (page: Page) => topBar(page).getByRole('button', { name: 'Image', exact: true });
const pad = (page: Page) => page.getByRole('dialog', { name: 'Draw your signature' });
const preview = (page: Page) => page.getByRole('dialog', { name: 'Your signature' });
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Image format' });
const remembered = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __leafletTest: { store: { listSignatures(): Promise<RememberedSignature[]> } } }).__leafletTest.store.listSignatures(),
  );

async function openDoc(page: Page, name = 'plain.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

type Pt = [number, number];

/**
 * Draws one stroke on the pad through `points` (fractions of the canvas's width and height). A mouse on
 * desktop; elsewhere (and for a pen) pointer events dispatched on the canvas, which Playwright can't send.
 */
async function stroke(page: Page, info: TestInfo, points: Pt[], opts: { pen?: number } = {}): Promise<void> {
  const canvas = pad(page).locator('canvas');
  const box = (await canvas.boundingBox())!;
  const at = ([fx, fy]: Pt) => ({ x: box.x + fx * box.width, y: box.y + fy * box.height });
  if (!isTouch(info) && opts.pen === undefined) {
    const [first, ...rest] = points.map(at);
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    for (const p of rest) await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.up();
    return;
  }
  await canvas.evaluate(
    (el, { pts, type, pressure }) => {
      const rect = el.getBoundingClientRect();
      const fire = (name: string, [fx, fy]: [number, number], buttons: number) =>
        el.dispatchEvent(
          new PointerEvent(name, {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            pointerType: type,
            isPrimary: true,
            pressure,
            buttons,
            clientX: rect.left + fx * rect.width,
            clientY: rect.top + fy * rect.height,
          }),
        );
      fire('pointerdown', pts[0], 1);
      for (const p of pts.slice(1)) fire('pointermove', p, 1);
      fire('pointerup', pts[pts.length - 1], 0);
    },
    { pts: points, type: opts.pen === undefined ? 'touch' : 'pen', pressure: opts.pen ?? 0.5 },
  );
}

/** A wavy line across the pad, the first of two strokes. */
const WAVE: Pt[] = Array.from({ length: 12 }, (_, i): Pt => [0.15 + i * 0.06, 0.45 + 0.12 * Math.sin(i)]);
const DASH: Pt[] = [[0.2, 0.7], [0.4, 0.68], [0.7, 0.66]];

/** Image, Draw signature, two strokes, Done. */
async function sign(page: Page, info: TestInfo): Promise<void> {
  const before = (await inks(page)).length;
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await expect(pad(page)).toBeVisible();
  await stroke(page, info, WAVE);
  await stroke(page, info, DASH);
  await pad(page).getByRole('button', { name: 'Done' }).click();
  await expect(pad(page)).toHaveCount(0);
  await expect.poll(async () => (await inks(page)).length).toBe(before + 1);
}

/** The bytes of an all-white JPEG, drawn in the page. */
const whiteJpeg = (page: Page): Promise<number[]> =>
  page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 200;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 300, 200);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });

test('drawing a signature places ink', async ({ page }, info) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  const dialog = pad(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(dialog.getByText('Sign above the line')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-disabled', 'true');
  await stroke(page, info, WAVE);
  await stroke(page, info, DASH);
  await expect(dialog.getByRole('button', { name: 'Done' })).not.toHaveAttribute('aria-disabled', 'true');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);

  const placed = await objects(page);
  expect(placed).toHaveLength(1);
  const [ink] = placed as InkObject[];
  expect(ink.type).toBe('ink');
  expect(ink.width).toBe(144);
  expect(ink.color).toBe('#2A1E17');
  expect(ink.strokes).toHaveLength(2);
  for (const s of ink.strokes) for (const [x, y] of s.points) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(1);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(1);
  }
  await expect(page.locator('[data-item-type="ink"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page)).toBeVisible();
  // Focus is back on the Image button, in the page and not lost to the body.
  await expect(imageButton(page)).toBeFocused();
});

test('the pad is full screen on a phone and a card elsewhere', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  const box = (await pad(page).boundingBox())!;
  const view = page.viewportSize()!;
  if (view.width < 768) {
    expect(box.width).toBeCloseTo(view.width, 0);
    expect(box.height).toBeCloseTo(view.height, 0);
  } else {
    // A card around a 560 by 240 pad.
    const surface = (await pad(page).locator('canvas').boundingBox())!;
    expect(surface.width).toBeCloseTo(560, 0);
    expect(surface.height).toBeCloseTo(240, 0);
    expect(box.width).toBeLessThan(view.width);
  }
  const done = (await pad(page).getByRole('button', { name: 'Done' }).boundingBox())!;
  expect(done.height).toBeGreaterThanOrEqual(44);
  expect(done.width).toBeGreaterThanOrEqual(44);
  await expect(pad(page).locator('canvas')).toHaveCSS('touch-action', 'none');
});

test('Done with nothing drawn does nothing', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await pad(page).getByRole('button', { name: 'Done' }).click({ force: true });
  await expect(pad(page)).toBeVisible();
  expect(await objects(page)).toHaveLength(0);
});

test('Clear empties the pad', async ({ page }, info) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await stroke(page, info, WAVE);
  await expect(pad(page).getByRole('button', { name: 'Done' })).not.toHaveAttribute('aria-disabled', 'true');
  await pad(page).getByRole('button', { name: 'Clear' }).click();
  await expect(pad(page).getByRole('button', { name: 'Done' })).toHaveAttribute('aria-disabled', 'true');
});

test('Escape cancels the pad', async ({ page }, info) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await stroke(page, info, WAVE);
  await page.keyboard.press('Escape');
  await expect(pad(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
  await expect(imageButton(page)).toBeFocused();
  // Cancel does the same.
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await pad(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(pad(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
  expect(await remembered(page)).toHaveLength(0);
});

test('ink colour changes in one step', async ({ page }, info) => {
  await openDoc(page);
  await sign(page, info);
  await bar(page).getByRole('button', { name: 'Blue' }).click();
  await expect.poll(async () => (await inks(page))[0].color).toBe('#1F4E8C');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await inks(page))[0].color).toBe('#2A1E17');
});

test('pen pressure widens the ink', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'synthesised pen events');
  await openDoc(page);
  const line: Pt[] = [[0.2, 0.5], [0.4, 0.5], [0.6, 0.5], [0.8, 0.5]];
  for (const pressure of [1, 0.2]) {
    await imageButton(page).click();
    await page.getByRole('menuitem', { name: 'Draw signature' }).click();
    await stroke(page, info, line, { pen: pressure });
    await pad(page).getByRole('button', { name: 'Done' }).click();
    await expect(pad(page)).toHaveCount(0);
  }
  await expect.poll(async () => (await inks(page)).length).toBe(2);
  const [heavy, light] = await page.locator('[data-item-type="ink"] path').evaluateAll((paths) =>
    paths.map((p) => {
      const b = (p as SVGGraphicsElement).getBBox();
      return b.height;
    }),
  );
  expect(heavy).toBeGreaterThan(light * 2);
  // Pressure is kept in the points.
  const [first, second] = await inks(page);
  expect(first.strokes[0].points[1][2]).toBeCloseTo(1, 5);
  expect(second.strokes[0].points[1][2]).toBeCloseTo(0.2, 5);
});

test('a signature from a photo is cleaned', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Signature from photo' }).click();
  await (await chooser).setFiles(OUT + 'signature-photo.jpg');
  const dialog = preview(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('img')).toBeVisible();
  expect(await objects(page)).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Use signature' }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(async () => (await objects(page)).length).toBe(1);
  const placed = (await objects(page)) as ImageObject[];
  expect(placed[0].type).toBe('image');
  expect(placed[0].signature).toBe(true);
  expect(placed[0].width).toBe(144);
  // Stored as a PNG whose paper corner is clear.
  const result = await page.evaluate(async (hash) => {
    const hooks = (window as unknown as { __leafletTest: { store: { getImage(h: string): Promise<Blob | null> } } }).__leafletTest;
    const blob = await hooks.store.getImage(hash);
    if (!blob) return null;
    const head = [...new Uint8Array(await blob.slice(0, 4).arrayBuffer())];
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return { type: blob.type, head, corner: [...ctx.getImageData(1, 1, 1, 1).data] };
  }, placed[0].image);
  expect(result).not.toBeNull();
  expect(result!.type).toBe('image/png');
  expect(result!.head).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(result!.corner[3]).toBeLessThan(10);
  expect(await remembered(page)).toHaveLength(1);
});

test('cancelling the photo preview places nothing', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Signature from photo' }).click();
  await (await chooser).setFiles(OUT + 'signature-photo.jpg');
  await preview(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(preview(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
  expect(await remembered(page)).toHaveLength(0);
  await expect(imageButton(page)).toBeFocused();
});

test('a photo with no ink says so', async ({ page }) => {
  await openDoc(page);
  const bytes = await whiteJpeg(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Signature from photo' }).click();
  await (await chooser).setFiles({ name: 'blank.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(bytes) });
  await expect(page.getByText("Couldn't find a signature in that photo. Try dark ink on plain paper, in even light.")).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
  expect(await objects(page)).toHaveLength(0);
});

test('signatures are remembered and reused', async ({ page }, info) => {
  await openDoc(page);
  await sign(page, info);
  const [drawn] = await inks(page);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openDoc(page, 'rotated.pdf');

  await imageButton(page).click();
  const first = page.getByRole('menuitem', { name: 'Signature 1' });
  await expect(first).toBeVisible();
  await first.click();
  await expect.poll(async () => (await inks(page)).length).toBe(1);
  const [again] = await inks(page);
  expect(again.strokes).toEqual(drawn.strokes);
  expect(again.width).toBe(144);
  expect((await remembered(page))).toHaveLength(1);

  // Three more: four were drawn, three stay (the newest first).
  await sign(page, info);
  await sign(page, info);
  await sign(page, info);
  await imageButton(page).click();
  await expect(page.getByRole('menuitem', { name: /^Signature \d$/ })).toHaveCount(3);
  await expect(page.getByRole('menuitem', { name: 'Signature 4' })).toHaveCount(0);
  expect(await remembered(page)).toHaveLength(3);

  await page.getByRole('button', { name: 'Forget signature 1' }).click();
  await expect(page.getByRole('menuitem', { name: /^Signature \d$/ })).toHaveCount(2);
  expect(await remembered(page)).toHaveLength(2);
});

test('the remove buttons are reachable with Tab inside the menu', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await sign(page, info);
  await imageButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Forget signature 1' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toHaveCount(0);
  expect(await remembered(page)).toHaveLength(0);
  // The menu is still open with focus in it.
  await expect(page.getByRole('menuitem', { name: 'Draw signature' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('a remembered photo signature is reused', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Signature from photo' }).click();
  await (await chooser).setFiles(OUT + 'signature-photo.jpg');
  await preview(page).getByRole('button', { name: 'Use signature' }).click();
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  await page.getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(async () => (await objects(page)).length).toBe(0);

  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Signature 1' }).click();
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  const [image] = (await objects(page)) as ImageObject[];
  expect(image.signature).toBe(true);
  expect(image.width).toBe(144);
  await expect(page.locator('[data-item-type="image"] img')).toHaveCount(1);
});

test('undoing a placement keeps it remembered', async ({ page }, info) => {
  await openDoc(page);
  await sign(page, info);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await objects(page)).length).toBe(0);
  await imageButton(page).click();
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeVisible();
  expect(await remembered(page)).toHaveLength(1);
});

test('a password document remembers signatures too', async ({ page }, info) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await sign(page, info);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openDoc(page, 'plain.pdf');
  await imageButton(page).click();
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeVisible();
});

test('images are never remembered', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + 'alpha.png');
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  expect(await remembered(page)).toHaveLength(0);
  await imageButton(page).click();
  await expect(page.getByRole('menuitem', { name: /^Signature \d$/ })).toHaveCount(0);
});

test('the menu lists its entries in order', async ({ page }, info) => {
  await openDoc(page);
  await sign(page, info);
  await imageButton(page).click();
  // The menu opens at once; the remembered signature's row arrives when storage answers.
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeVisible();
  const names = await page.getByRole('menuitem').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim()));
  expect(names).toEqual(['Signature 1', 'Draw signature', 'Signature from photo', 'Image from file']);
});

test('the menu never waits on storage', async ({ page }) => {
  // Reading the remembered signatures never settles: the rest of the menu works all the same.
  await page.addInitScript(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores: string | string[], mode?: IDBTransactionMode) {
      if (stores === 'signatures' && mode === 'readonly') {
        return { objectStore: () => ({ getAll: () => ({}) }), commit() {}, abort() {} } as unknown as IDBTransaction;
      }
      return original.call(this, stores, mode);
    } as typeof original;
  });
  await page.reload();
  await openDoc(page);
  await imageButton(page).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitem')).toHaveCount(3);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + 'alpha.png');
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await expect(pad(page)).toBeVisible();
});

test('the arrow keys from a remove button move from its row', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openDoc(page);
  await sign(page, info);
  await sign(page, info);
  await imageButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Forget signature 1' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Signature 2' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: 'Signature 1' })).toBeFocused();
});

test('a lost pointer ends the stroke', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  await pad(page).locator('canvas').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const fire = (name: string, id: number, fx: number, fy: number) =>
      el.dispatchEvent(
        new PointerEvent(name, {
          bubbles: true,
          cancelable: true,
          pointerId: id,
          pointerType: 'touch',
          isPrimary: true,
          buttons: 1,
          clientX: rect.left + fx * rect.width,
          clientY: rect.top + fy * rect.height,
        }),
      );
    fire('pointerdown', 7, 0.2, 0.4);
    fire('pointermove', 7, 0.4, 0.5);
    // The browser takes the pointer away without a pointerup.
    fire('lostpointercapture', 7, 0.4, 0.5);
    fire('pointerdown', 8, 0.5, 0.4);
    fire('pointermove', 8, 0.7, 0.5);
    fire('pointerup', 8, 0.7, 0.5);
  });
  await pad(page).getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await inks(page)).length).toBe(1);
  expect((await inks(page))[0].strokes).toHaveLength(2);
});

test('the pad cancels touches so Scribble never takes an Apple Pencil stroke', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  // iPadOS Scribble claims Pencil strokes (pointercancel after a point or two) unless the touch events
  // themselves are cancelled; touch-action alone doesn't stop it. Scribble can't be emulated, so check
  // the cancelling. A plain Event, since not every browser can construct a TouchEvent.
  const prevented = await pad(page)
    .locator('canvas')
    .evaluate((el) =>
      ['touchstart', 'touchmove'].map((type) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        el.dispatchEvent(event);
        return event.defaultPrevented;
      }),
    );
  expect(prevented).toEqual([true, true]);
});

test('the pad is full screen on a landscape phone', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  const box = (await pad(page).boundingBox())!;
  expect(box.width).toBeCloseTo(844, 0);
  expect(box.height).toBeCloseTo(390, 0);
  const done = (await pad(page).getByRole('button', { name: 'Done' }).boundingBox())!;
  expect(done.y + done.height).toBeLessThanOrEqual(390);
  const surface = (await pad(page).locator('canvas').boundingBox())!;
  expect(surface.height).toBeGreaterThan(150);
});

/** The thickness in CSS pixels of the ink at the canvas's middle column (`vertical` false) or row, and what the page will give it. */
async function inkThickness(page: Page, info: TestInfo, line: Pt[], vertical: boolean) {
  await stroke(page, info, line);
  return pad(page).locator('canvas').evaluate((el, { vertical }) => {
    const c = el as HTMLCanvasElement;
    const dpr = c.width / c.getBoundingClientRect().width;
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    let sum = 0;
    if (vertical) {
      // A row through the middle of a vertical line.
      const y = Math.round(c.height / 2);
      for (let x = 0; x < c.width; x++) sum += data.data[(y * c.width + x) * 4 + 3] / 255;
    } else {
      const x = Math.round(c.width / 2);
      for (let y = 0; y < c.height; y++) sum += data.data[(y * c.width + x) * 4 + 3] / 255;
    }
    return { thickness: sum / dpr, width: c.getBoundingClientRect().width, height: c.getBoundingClientRect().height };
  }, { vertical });
}

/** The pen the page will give a stroke of `length` pad pixels along its longer side (pressure 0.5): `normalizeStrokes`' padding included. */
const placedPen = (length: number) => {
  const k = 0.012;
  const p = Math.max(2, (k * length) / (1 - 2 * k));
  return 0.008 * (length + 2 * p);
};

test('the pad draws the pen the page will have', async ({ page }, info) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  const r = await inkThickness(page, info, [[0.2, 0.5], [0.5, 0.5], [0.8, 0.5]], false);
  const expected = placedPen(0.6 * r.width);
  expect(r.thickness).toBeGreaterThan(expected * 0.8);
  expect(r.thickness).toBeLessThan(expected * 1.2 + 0.3);
});

test('a tall thin signature keeps a visible pen', async ({ page }, info) => {
  await openDoc(page);
  await imageButton(page).click();
  await page.getByRole('menuitem', { name: 'Draw signature' }).click();
  const r = await inkThickness(page, info, [[0.5, 0.2], [0.5, 0.5], [0.5, 0.8]], true);
  const expected = placedPen(0.6 * r.height);
  expect(expected).toBeGreaterThan(0.8);
  expect(r.thickness).toBeGreaterThan(expected * 0.8);
  expect(r.thickness).toBeLessThan(expected * 1.2 + 0.3);
  // On the page too: the placed ink's outline is no hairline.
  await pad(page).getByRole('button', { name: 'Done' }).click();
  await expect.poll(async () => (await inks(page)).length).toBe(1);
  const width = await page.locator('[data-item-type="ink"] path').evaluate((el) => (el as SVGGraphicsElement).getBBox().width);
  const [ink] = await inks(page);
  expect(width).toBeGreaterThan(ink.height * 0.008 * 0.8);
});

test('thumbnails read for an earlier list of signatures are released, not leaked', async ({ page }) => {
  await openDoc(page);
  await page.evaluate(async () => {
    const store = (window as unknown as { __leafletTest: { store: { putImage(h: string, t: string, b: Blob): Promise<boolean>; rememberSignature(s: object): Promise<boolean> } } }).__leafletTest.store;
    for (const [id, hash] of [['a', 'a'.repeat(64)], ['b', 'b'.repeat(64)]]) {
      await store.putImage(hash, 'image/png', new Blob([new Uint8Array([1])], { type: 'image/png' }));
      await store.rememberSignature({ id, kind: 'image', image: hash, aspect: 2 });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // Reads of pictures take a while to finish, so the menu's first list is still reading when the second one starts.
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      const tx = transaction.call(this, stores, mode, options);
      if (stores === 'images' && mode === 'readonly') {
        let handler: ((e: Event) => void) | null = null;
        Object.defineProperty(tx, 'oncomplete', { configurable: true, get: () => handler, set: (h) => (handler = h) });
        tx.addEventListener('complete', (e) => setTimeout(() => handler?.call(tx, e), 700));
      }
      return tx;
    };
    // The one-byte pictures' object URLs that are made and not yet released.
    const live = new Set<string>();
    (window as unknown as { __live: Set<string> }).__live = live;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      const url = create(obj);
      if (obj instanceof Blob && obj.size === 1) live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      live.delete(url);
      revoke(url);
    };
  });
  await imageButton(page).click();
  await expect(page.getByRole('menuitem', { name: 'Signature 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Forget signature 1' }).click();
  await expect(page.getByRole('menuitem', { name: /^Signature \d$/ })).toHaveCount(1);
  // Both lists' reads have finished by now.
  await page.waitForTimeout(2000);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __live: Set<string> }).__live.size)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __live: Set<string> }).__live.size)).toBe(0);
});
