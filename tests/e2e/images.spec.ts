// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { Device, Matrix, PDFDocument } from 'mupdf';
import { rotatedBounds } from '../../src/engine/geometry';
import type { ImageObject, InkObject, PageObject } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes } from './helpers';

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

type Prepared = { bytes: number[]; type: string; width: number; height: number; hash: string };
type Hooks = {
  prepare(file: Blob): Promise<Prepared>;
  prepareSignaturePhoto(file: Blob): Promise<Prepared | null>;
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

/**
 * Image preparation is decoding, canvas and encoding work that differs by engine, not by device: it runs on
 * Chromium, Firefox and WebKit, and not again on the iPhone and iPad profiles, which are the same WebKit.
 */
const onEnginesOnly = (info: TestInfo) =>
  test.skip(info.project.name === 'mobile-safari' || info.project.name === 'ipad', 'same engine as webkit');

/** Runs the app's `prepare` (or `prepareSignaturePhoto`) on a fixture file; rejects with the error's message. */
async function run(page: Page, hook: keyof Hooks, name: string, type: string): Promise<Prepared | null> {
  const bytes = [...readFileSync(OUT + name)];
  return page.evaluate(
    async ({ bytes, name, type, hook }) => {
      const file = new File([new Uint8Array(bytes)], name, { type });
      const hooks = (window as unknown as { __leafletTest: Hooks }).__leafletTest;
      try {
        return await hooks[hook](file);
      } catch (e) {
        throw new Error((e as Error).message);
      }
    },
    { bytes, name, type, hook },
  );
}

const prepare = (page: Page, name: string, type: string) => run(page, 'prepare', name, type) as Promise<Prepared>;

/** The decoded RGBA pixel at (x, y) of `bytes`, read back through a canvas in the page. */
async function pixelAt(page: Page, prepared: Prepared, points: [number, number][]): Promise<number[][]> {
  return page.evaluate(
    async ({ bytes, type, points }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type }), { imageOrientation: 'none' });
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      return points.map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
    },
    { bytes: prepared.bytes, type: prepared.type, points },
  );
}

const contains = (bytes: number[], needle: number[]): boolean => {
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
};

test('an EXIF-rotated JPEG is upright and stripped', async ({ page }, info) => {
  onEnginesOnly(info);
  // The fixture really carries the metadata the output must not.
  const source = [...readFileSync(OUT + 'photo-exif6.jpg')];
  expect(contains(source, [0x45, 0x78, 0x69, 0x66])).toBe(true);
  expect(contains(source, [0xff, 0xe1])).toBe(true);

  const out = await prepare(page, 'photo-exif6.jpg', 'image/jpeg');
  expect(out.width).toBe(32);
  expect(out.height).toBe(64);
  // The red half (left in the file) is on top once turned upright; the other half is blue below it.
  const [top, bottom] = await pixelAt(page, out, [[16, 16], [16, 48]]);
  expect(top[0]).toBeGreaterThan(200);
  expect(top[2]).toBeLessThan(60);
  expect(bottom[2]).toBeGreaterThan(200);
  expect(bottom[0]).toBeLessThan(60);
  expect(contains(out.bytes, [0x45, 0x78, 0x69, 0x66])).toBe(false);
  expect(contains(out.bytes, [0xff, 0xe1])).toBe(false);
});

test('big images are scaled to 2400 px', async ({ page }, info) => {
  onEnginesOnly(info);
  const out = await prepare(page, 'big.png', 'image/png');
  expect(out.width).toBe(2400);
  expect(out.height).toBe(1200);
  expect(out.type).toBe('image/jpeg');
  expect(out.bytes.slice(0, 2)).toEqual([0xff, 0xd8]);
});

test('a large sideways photo comes out upright at 2400 px, and is never decoded at full size', async ({ page }, info) => {
  onEnginesOnly(info);
  // Records the size of every bitmap the browser hands back while the photo is prepared.
  await page.evaluate(() => {
    const sizes: number[][] = [];
    (window as unknown as { __bitmaps: number[][] }).__bitmaps = sizes;
    const original = window.createImageBitmap.bind(window) as (...a: unknown[]) => Promise<ImageBitmap>;
    window.createImageBitmap = (async (...args: unknown[]) => {
      const bitmap = await original(...args);
      sizes.push([bitmap.width, bitmap.height]);
      return bitmap;
    }) as typeof window.createImageBitmap;
  });
  // Stored 6000 by 4000 with Orientation 6: shown 4000 by 6000, red on top.
  const out = await prepare(page, 'photo-6000-exif6.jpg', 'image/jpeg');
  // The bitmaps the browser handed back while it was prepared: none at full size.
  const sizes = await page.evaluate(() => (window as unknown as { __bitmaps: number[][] }).__bitmaps);
  expect(sizes.length).toBeGreaterThan(0);
  for (const [w, h] of sizes) expect(Math.max(w, h)).toBeLessThanOrEqual(2400);
  expect(out.width).toBe(1600);
  expect(out.height).toBe(2400);
  const [top, bottom] = await pixelAt(page, out, [[800, 600], [800, 1800]]);
  expect(top[0]).toBeGreaterThan(200);
  expect(top[2]).toBeLessThan(60);
  expect(bottom[2]).toBeGreaterThan(200);
  expect(bottom[0]).toBeLessThan(60);
});

test('a failed encode or read is an unreadable image', async ({ page }, info) => {
  onEnginesOnly(info);
  // A canvas that can't be read back or encoded must still read as one error for the UI.
  const message = await page.evaluate(async () => {
    const hooks = (window as unknown as { __leafletTest: Hooks }).__leafletTest;
    const original = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = function () {
      throw new Error('boom');
    } as typeof original;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
      await hooks.prepare(blob);
      return 'accepted';
    } catch (e) {
      return (e as Error).message;
    } finally {
      OffscreenCanvas.prototype.getContext = original;
    }
  });
  expect(message).toBe('unreadable-image');
});

test('transparency keeps PNG', async ({ page }, info) => {
  onEnginesOnly(info);
  const out = await prepare(page, 'alpha.png', 'image/png');
  expect(out.type).toBe('image/png');
  expect(out.width).toBe(40);
  expect(out.height).toBe(20);
  const [opaque, clear] = await pixelAt(page, out, [[5, 10], [35, 10]]);
  expect(opaque[3]).toBe(255);
  expect(clear[3]).toBe(0);
  // No colour profile, colour hint, text or time chunk, whichever of them this browser writes.
  const chunkTypes: string[] = [];
  for (let at = 8; at + 8 <= out.bytes.length; ) {
    chunkTypes.push(String.fromCharCode(...out.bytes.slice(at + 4, at + 8)));
    at += 12 + ((out.bytes[at] << 24) | (out.bytes[at + 1] << 16) | (out.bytes[at + 2] << 8) | out.bytes[at + 3]);
  }
  for (const name of ['iCCP', 'sRGB', 'gAMA', 'cHRM', 'eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']) expect(chunkTypes).not.toContain(name);
  expect(chunkTypes[0]).toBe('IHDR');
  expect(chunkTypes.at(-1)).toBe('IEND');
});

test('hash is of the output bytes', async ({ page }, info) => {
  onEnginesOnly(info);
  for (const [name, type] of [['photo-exif6.jpg', 'image/jpeg'], ['alpha.png', 'image/png']]) {
    const out = await prepare(page, name, type);
    expect(out.hash).toBe(createHash('sha256').update(Uint8Array.from(out.bytes)).digest('hex'));
  }
});

test('unreadable files are refused', async ({ page }, info) => {
  onEnginesOnly(info);
  const bytes = [...Buffer.from('this is not an image')];
  const message = await page.evaluate(async (bytes) => {
    const file = new File([new Uint8Array(bytes)], 'note.txt', { type: 'text/plain' });
    try {
      await (window as unknown as { __leafletTest: Hooks }).__leafletTest.prepare(file);
      return 'accepted';
    } catch (e) {
      return (e as Error).message;
    }
  }, bytes);
  expect(message).toBe('unreadable-image');
});

test('a signature photo loses its paper and is cropped', async ({ page }, info) => {
  onEnginesOnly(info);
  const out = (await run(page, 'prepareSignaturePhoto', 'signature-photo.jpg', 'image/jpeg'))!;
  expect(out.type).toBe('image/png');
  // The scribble is 200 wide and about 72 tall; with 24 px margins each side.
  expect(out.width).toBeGreaterThan(230);
  expect(out.width).toBeLessThan(270);
  expect(out.height).toBeGreaterThan(110);
  expect(out.height).toBeLessThan(150);
  const grid: [number, number][] = [];
  for (let y = 0; y < out.height; y += 4) for (let x = 0; x < out.width; x += 4) grid.push([x, y]);
  const pixels = await pixelAt(page, out, grid);
  expect(pixels[0][3]).toBeLessThan(10);
  // The ink is there, opaque, and still its dark blue.
  const ink = pixels.filter((p) => p[3] > 240);
  expect(ink.length).toBeGreaterThan(10);
  for (const p of ink) expect(p[2]).toBeGreaterThan(p[0]);
  expect(out.hash).toBe(createHash('sha256').update(Uint8Array.from(out.bytes)).digest('hex'));
});

// Placing and editing images on a page. The model is read through the test hook (positions in
// points); every change goes through the UI.

type Item = ImageObject | InkObject;
const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): PageObject[] } }).__leafletTest.objects());
const items = async (page: Page) => (await objects(page)).filter((o): o is Item => o.type !== 'text');
const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const imageButton = (page: Page) => topBar(page).getByRole('button', { name: 'Image', exact: true });
const itemBoxes = (page: Page) => page.locator('[data-item-type]');
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Image format' });
const viewerOf = (page: Page) => page.getByRole('region', { name: 'Document pages' });

/** Opens a fixture and waits for page 1 to render. */
async function openDoc(page: Page, name = 'plain.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document (and so knows where its visible centre is) a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Image, Image from file, and picks `name` in the file chooser. */
async function addImage(page: Page, name: string): Promise<void> {
  const before = (await items(page)).length;
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + name);
  await expect.poll(async () => (await items(page)).length).toBe(before + 1);
}

/** Pixels per point on page `index`. */
async function scaleOf(page: Page, index = 0): Promise<number> {
  return Number(await page.locator(`[data-page="${index}"] [data-scale]`).getAttribute('data-scale'));
}

/** The item's box on screen. */
const boxOf = async (page: Page) => (await itemBoxes(page).first().boundingBox())!;
const centreOf = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/** Drags from `from` to `to` with the mouse, in a few steps. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}


test('image from file lands selected in the view', async ({ page }) => {
  await openDoc(page);
  // Where the visible part of the page is before the picture goes in (placing it docks the format bar, which scrolls).
  const scale = await scaleOf(page);
  const pageBox = (await page.locator('[data-page="0"]').boundingBox())!;
  const view = (await viewerOf(page).boundingBox())!;
  const top = Math.max(pageBox.y, view.y);
  const bottom = Math.min(pageBox.y + pageBox.height, view.y + view.height);
  const left = Math.max(pageBox.x, view.x);
  const right = Math.min(pageBox.x + pageBox.width, view.x + (await viewerOf(page).evaluate((el) => el.clientWidth)));
  await addImage(page, 'alpha.png');
  const [item] = await items(page);
  expect(item.type).toBe('image');
  expect(item.width).toBeLessThanOrEqual(306);
  expect(item.height).toBeLessThanOrEqual(396);
  expect(item.rotation).toBe(0);
  // Centred on the visible part of the page, within a point.
  expect(item.x + item.width / 2).toBeCloseTo((left + right) / 2 / scale - pageBox.x / scale, 0);
  expect(item.y + item.height / 2).toBeCloseTo((top + bottom) / 2 / scale - pageBox.y / scale, 0);
  await expect(itemBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(bar(page).getByRole('button', { name: 'Rotate left' })).toBeVisible();
  await expect(itemBoxes(page).locator('img')).toHaveCount(1);
});

test('move, resize, rotate are one undo step each', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await addImage(page, 'big.png');
  const placed = await objects(page);
  const scale = await scaleOf(page);
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });

  // Move by 50 px.
  const c = centreOf(await boxOf(page));
  await drag(page, c, { x: c.x + 50, y: c.y });
  await expect.poll(async () => (await items(page))[0].x).toBeCloseTo((placed[0] as Item).x + 50 / scale, 0);
  const moved = await objects(page);

  // Resize from the south-east corner by 30 px: bigger, same aspect.
  const se = centreOf((await page.locator('[data-handle="se"]').boundingBox())!);
  await drag(page, se, { x: se.x + 30, y: se.y + 30 });
  const resized = (await items(page))[0];
  expect(resized.width).toBeGreaterThan((placed[0] as Item).width);
  expect(resized.width / resized.height).toBeCloseTo((placed[0] as Item).width / (placed[0] as Item).height, 2);
  // The opposite corner (north-west) stays where it was.
  expect(resized.x).toBeCloseTo((moved[0] as Item).x, 3);
  expect(resized.y).toBeCloseTo((moved[0] as Item).y, 3);
  const afterResize = await objects(page);

  // Rotate a quarter turn clockwise with Shift: exactly 90.
  const handle = centreOf((await page.locator('[data-handle="rotate"]').boundingBox())!);
  const middle = centreOf(await boxOf(page));
  await page.keyboard.down('Shift');
  await drag(page, handle, { x: middle.x + 150, y: middle.y + 3 });
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await items(page))[0].rotation).toBe(90);
  const rotated = await objects(page);

  // One undo each, back to the placed state; redo replays them.
  await undo.click();
  expect(await objects(page)).toEqual(afterResize);
  await undo.click();
  expect(await objects(page)).toEqual(moved);
  await undo.click();
  expect(await objects(page)).toEqual(placed);
  await redo.click();
  await redo.click();
  await redo.click();
  expect(await objects(page)).toEqual(rotated);
});

test('Rotate left and right step 90', async ({ page }) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const rotation = async () => (await items(page))[0].rotation;
  await bar(page).getByRole('button', { name: 'Rotate right' }).click();
  await expect.poll(rotation).toBe(90);
  await bar(page).getByRole('button', { name: 'Rotate left' }).click();
  await expect.poll(rotation).toBe(0);
  await bar(page).getByRole('button', { name: 'Rotate left' }).click();
  await expect.poll(rotation).toBe(270);
});

test('an item stays on the page', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await addImage(page, 'big.png');
  await bar(page).getByRole('button', { name: 'Rotate right' }).click();
  const size = { width: 595, height: 842 };
  const inside = async () => {
    const b = rotatedBounds((await items(page))[0]);
    expect(b.x0).toBeGreaterThanOrEqual(-0.01);
    expect(b.y0).toBeGreaterThanOrEqual(-0.01);
    expect(b.x1).toBeLessThanOrEqual(size.width + 0.01);
    expect(b.y1).toBeLessThanOrEqual(size.height + 0.01);
  };
  const c = centreOf(await boxOf(page));
  // Past the right edge (to the window's edge: not every browser sends pointer moves beyond it), then to the left and down.
  const window = page.viewportSize()!;
  await drag(page, c, { x: window.width - 4, y: c.y });
  await inside();
  const right = (await items(page))[0];
  expect(right.x + right.width / 2).toBeGreaterThan(size.width / 2);
  const d = centreOf(await boxOf(page));
  await drag(page, d, { x: 4, y: window.height - 4 });
  await inside();
  expect(rotatedBounds((await items(page))[0]).x0).toBeCloseTo(0, 3);
  // Turning it in the corner keeps it on the page too.
  for (const name of ['Rotate left', 'Rotate right', 'Rotate right']) {
    await bar(page).getByRole('button', { name }).click();
    await inside();
  }
});

test('images survive a reload right after placing', async ({ page }) => {
  await openDoc(page);
  for (const name of ['alpha.png', 'big.png', 'photo-exif6.jpg']) await addImage(page, name);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(itemBoxes(page)).toHaveCount(3);
  await expect
    .poll(() => itemBoxes(page).locator('img').evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).naturalWidth > 0)))
    .toEqual([true, true, true]);
});

test('undoing a delete after another tab swept the picture stores it again', async ({ page }) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const [item] = await items(page);
  const hash = (item as ImageObject).image;
  const stored = () =>
    page.evaluate(
      (hash) =>
        new Promise<boolean>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const get = request.result.transaction('images').objectStore('images').getKey(hash);
            get.onsuccess = () => {
              request.result.close();
              resolve(get.result !== undefined);
            };
          };
        }),
      hash,
    );
  const editsNaming = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const get = request.result.transaction('edits').objectStore('edits').getAll();
            get.onsuccess = () => {
              request.result.close();
              resolve((get.result[0]?.objects ?? []).length);
            };
          };
        }),
    );
  await expect.poll(stored).toBe(true);
  await expect.poll(editsNaming).toBe(1);
  await bar(page).getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(editsNaming).toBe(0);
  // Another tab sweeps it after the grace period: no edits name it now.
  await page.evaluate(async () => {
    const now = Date.now;
    Date.now = () => now() + 120_000;
    await (window as unknown as { __leafletTest: { store: { sweep(): Promise<void> } } }).__leafletTest.store.sweep();
  });
  await expect.poll(stored).toBe(false);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(itemBoxes(page)).toHaveCount(1);
  await expect.poll(stored).toBe(true);
  await expect.poll(editsNaming).toBe(1);
});

test('leaving is unsafe while a picture the edits name is still being written', async ({ page }) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const unsafe = () => page.evaluate(() => (window as unknown as { __leafletTest: { unsafeToLeave(): boolean } }).__leafletTest.unsafeToLeave());
  const editsNaming = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open('leaflet');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const get = request.result.transaction('edits').objectStore('edits').getAll();
            get.onsuccess = () => {
              request.result.close();
              resolve((get.result[0]?.objects ?? []).length);
            };
          };
        }),
    );
  await expect.poll(editsNaming).toBe(1);
  await bar(page).getByRole('button', { name: 'Delete image' }).click();
  await expect.poll(editsNaming).toBe(0);
  // Another tab sweeps the picture after the grace period.
  await page.evaluate(async () => {
    const now = Date.now;
    Date.now = () => now() + 120_000;
    await (window as unknown as { __leafletTest: { store: { sweep(): Promise<void> } } }).__leafletTest.store.sweep();
  });
  // Storing a picture now takes 1.5 s: the transaction is kept open by reads until then.
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      const request = get.apply(this, args);
      if (this.name !== 'images') return request;
      const until = performance.now() + 1500;
      const store = this;
      Object.defineProperty(request, 'onsuccess', {
        configurable: true,
        set(handler: (this: IDBRequest, event: Event) => void) {
          request.addEventListener('success', function wait(event) {
            if (performance.now() >= until) {
              request.removeEventListener('success', wait);
              handler.call(request, event);
              return;
            }
            store.count().addEventListener('success', () => request.dispatchEvent(new Event('success')));
          });
        },
      });
      return request;
    };
  });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(itemBoxes(page)).toHaveCount(1);
  // The undo's edits name a picture whose write is running: leaving would lose it.
  await expect.poll(unsafe, { timeout: 1000 }).toBe(true);
  // Once it landed, nothing is lost by leaving.
  await expect.poll(unsafe, { timeout: 8000 }).toBe(false);
  await expect.poll(editsNaming).toBe(1);
});

test('an item whose image is missing shows a placeholder', async ({ page }) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  await expect(itemBoxes(page).locator('img')).toHaveCount(1);
  // Storage loses the picture (cleared, swept) before the next load.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('leaflet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('images', 'readwrite');
          tx.objectStore('images').clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(itemBoxes(page)).toHaveCount(1);
  await expect(page.getByText('Image not found on this device')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByText("This document can't be saved: an image in it isn't on this device any more. Delete it and add it again."),
  ).toBeVisible();
  // A failed save is announced at once, not politely.
  await expect(
    page.getByRole('alert').filter({ hasText: "This document can't be saved: an image in it isn't on this device any more." }),
  ).toHaveCount(1);
});

/** The image bounds MuPDF finds on page 1 of `bytes`: one entry per image drawn, in points (view space). */
function drawnImages(bytes: Uint8Array): { x0: number; y0: number; x1: number; y1: number }[] {
  const doc = PDFDocument.openDocument(bytes, 'application/pdf') as PDFDocument;
  const found: { x0: number; y0: number; x1: number; y1: number }[] = [];
  try {
    const pdfPage = doc.loadPage(0);
    const device = new Device({
      fillImage(_image, ctm) {
        const xs = [0, 1, 0, 1].map((u, i) => ctm[0] * u + ctm[2] * [0, 0, 1, 1][i] + ctm[4]);
        const ys = [0, 1, 0, 1].map((u, i) => ctm[1] * u + ctm[3] * [0, 0, 1, 1][i] + ctm[5]);
        found.push({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
      },
    });
    pdfPage.run(device, Matrix.identity);
    device.close();
    device.destroy();
    pdfPage.destroy();
  } finally {
    doc.destroy();
  }
  return found;
}

test('save draws the image where it was', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' && browserName !== 'webkit', 'chromium and webkit');
  await openDoc(page);
  await addImage(page, 'big.png');
  await bar(page).getByRole('button', { name: 'Rotate right' }).click();
  await expect.poll(async () => (await items(page))[0].rotation).toBe(90);
  const [item] = await items(page);
  const drawn = drawnImages(await savedBytes(page));
  expect(drawn).toHaveLength(1);
  const b = rotatedBounds(item);
  expect(drawn[0].x0).toBeCloseTo(b.x0, 0);
  expect(drawn[0].y0).toBeCloseTo(b.y0, 0);
  expect(drawn[0].x1).toBeCloseTo(b.x1, 0);
  expect(drawn[0].y1).toBeCloseTo(b.y1, 0);
  expect(Math.abs(drawn[0].x0 - b.x0)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(drawn[0].y1 - b.y1)).toBeLessThanOrEqual(0.5);
});

test('a large photo adds under 1.5 MB', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'chromium');
  await openDoc(page);
  await addImage(page, 'big.png');
  const bytes = await savedBytes(page);
  expect(bytes.byteLength - statSync(OUT + 'plain.pdf').size).toBeLessThan(1.5 * 1024 * 1024);
});

/** Places `name`, nudges and turns it, saves, opens the saved file in a fresh context and checks the picture is a live item again. */
for (const name of ['big.png', 'alpha.png']) {
  test(`a saved image comes back live (${name})`, async ({ page, browser }, info) => {
    await openDoc(page);
    await addImage(page, name);
    await page.keyboard.press('ArrowRight');
    await bar(page).getByRole('button', { name: 'Rotate right' }).click();
    await expect.poll(async () => (await items(page))[0].rotation).toBe(90);
    const [saved] = await items(page);
    const bytes = await savedBytes(page);

    const context = await browser.newContext({ ...info.project.use });
    const fresh = await context.newPage();
    await captureSaves(fresh);
    await fresh.goto('/');
    await openBytes(fresh, 'plain.pdf', bytes);
    await expect(fresh.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(itemBoxes(fresh)).toHaveCount(1);
    const [back] = await items(fresh);
    expect(back).toMatchObject({ type: 'image', x: saved.x, y: saved.y, width: saved.width, height: saved.height, rotation: 90 });
    await expect(itemBoxes(fresh).locator('img')).toHaveCount(1);
    await expect.poll(() => itemBoxes(fresh).locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    // Selectable and movable.
    await itemBoxes(fresh).click();
    await expect(itemBoxes(fresh)).toHaveAttribute('aria-pressed', 'true');
    await fresh.keyboard.press('ArrowRight');
    await expect.poll(async () => (await items(fresh))[0].x).toBeCloseTo(saved.x + 1, 3);
    await context.close();
  });
}

test('a saved picture MuPDF can\'t read leaves its page as ordinary content, and the document still opens', async ({ page, browser }, info) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const saved = await savedBytes(page);
  // Damaged after the save in a way only decoding finds (the dictionary still passes every check).
  const doc = new PDFDocument(Uint8Array.from(saved));
  let damaged: Uint8Array;
  try {
    doc.findPage(0).getInheritable('Resources').get('XObject').get('LeafletImg1').put('BitsPerComponent', doc.newInteger(7));
    const buf = doc.saveToBuffer('');
    damaged = buf.asUint8Array().slice();
    buf.destroy();
  } finally {
    doc.destroy();
  }

  const context = await browser.newContext({ ...info.project.use });
  const fresh = await context.newPage();
  await captureSaves(fresh);
  await fresh.goto('/');
  await openBytes(fresh, 'plain.pdf', damaged);
  // The document opens (MuPDF can't draw the damaged page, as it couldn't without Leaflet; the next one is fine).
  await expect(topBar(fresh)).toBeVisible();
  await fresh.locator('[data-page="1"]').scrollIntoViewIfNeeded();
  await expect(fresh.locator('[data-page="1"][data-rendered="true"]')).toBeVisible();
  // The picture stays where the file drew it: no live item to select, and nothing is shown as unsaved.
  await expect(itemBoxes(fresh)).toHaveCount(0);
  expect(await objects(fresh)).toEqual([]);
  // Reload brings the document back the same way.
  await fresh.reload();
  await expect(topBar(fresh)).toBeVisible();
  await expect(itemBoxes(fresh)).toHaveCount(0);
  await context.close();
});

test("read-only tabs can't add images", async ({ page, context }) => {
  await openDoc(page);
  const other = await context.newPage();
  await other.addInitScript(() => {
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
  });
  await other.goto(page.url());
  await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
  await expect(imageButton(other)).toHaveAttribute('aria-disabled', 'true');
  await imageButton(other).click({ force: true });
  await expect(other.getByRole('menu')).toHaveCount(0);
  await expect(imageButton(page)).not.toHaveAttribute('aria-disabled', 'true');
});

test('the keyboard reaches, nudges and deletes an item', async ({ page }, info) => {
  test.skip(isTouch(info) || info.project.name === 'ipad', 'no Tab key on touch devices');
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const [start] = await items(page);
  // Tab from the Image button reaches the item (the viewer isn't a tab stop).
  await imageButton(page).focus();
  for (let i = 0; i < 12 && !(await itemBoxes(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(itemBoxes(page)).toBeFocused();
  await expect(itemBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  expect(await items(page)).toEqual([start]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await items(page))[0].x).toBeCloseTo(start.x + 1, 6);
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await items(page))[0].y).toBeCloseTo(start.y + 10, 6);
  // R turns it, Shift+R back.
  await page.keyboard.press('r');
  await expect.poll(async () => (await items(page))[0].rotation).toBe(90);
  await page.keyboard.press('Shift+R');
  await expect.poll(async () => (await items(page))[0].rotation).toBe(0);
  await page.keyboard.press('Delete');
  await expect(itemBoxes(page)).toHaveCount(0);
  await expect(viewerOf(page)).toBeFocused();
});

test('the menu opens from the keyboard and closes with Escape', async ({ page }, info) => {
  test.skip(isTouch(info) || info.project.name === 'ipad', 'keyboard');
  await openDoc(page);
  await imageButton(page).focus();
  await expect(imageButton(page)).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(imageButton(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('menuitem', { name: 'Draw signature' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(imageButton(page)).toBeFocused();
});

test('a file that is not an image shows a notice', async ({ page }) => {
  await openDoc(page);
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles({ name: 'note.png', mimeType: 'image/png', buffer: Buffer.from('not really a picture') });
  await expect(page.getByText("That file can't be used as an image.")).toBeVisible();
  expect(await items(page)).toEqual([]);
});

test('ink gets colour swatches, one undo step each', async ({ page }) => {
  await openDoc(page);
  await page.evaluate(() =>
    (window as unknown as { __leafletTest: { placeInk(s: unknown, a: number): string } }).__leafletTest.placeInk(
      [{ points: [[0.05, 0.6, 0.5], [0.3, 0.2, 0.5], [0.5, 0.8, 0.5], [0.95, 0.3, 0.5]] }],
      3,
    ),
  );
  await expect(itemBoxes(page)).toHaveAttribute('aria-label', 'Signature');
  const [ink] = await items(page);
  expect(ink).toMatchObject({ type: 'ink', color: '#2A1E17', width: 144 });
  expect(ink.height).toBeCloseTo(48, 6);
  const swatches = bar(page).getByRole('group', { name: 'Ink colour' });
  await expect(swatches.getByRole('button', { name: 'Roast' })).toHaveAttribute('aria-pressed', 'true');
  await swatches.getByRole('button', { name: 'Blue' }).click();
  await expect.poll(async () => ((await items(page))[0] as InkObject).color).toBe('#1F4E8C');
  await expect(swatches.getByRole('button', { name: 'Blue' })).toHaveAttribute('aria-pressed', 'true');
  await expect(itemBoxes(page).locator('svg path')).toHaveAttribute('fill', '#1F4E8C');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => ((await items(page))[0] as InkObject).color).toBe('#2A1E17');
});

test('a placed signature and Delete image', async ({ page }) => {
  await openDoc(page);
  await addImage(page, 'alpha.png');
  await bar(page).getByRole('button', { name: 'Delete image' }).click();
  await expect(itemBoxes(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});

/** How many rows the `edits` store holds. */
const storedEdits = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('leaflet');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction('edits').objectStore('edits').count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
  );

test('a picture placed in a password document survives saving it as an unlocked copy', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await addImage(page, 'big.png');
  await savedBytes(page);
  // The unlocked copy is remembered with its edits: the picture's bytes are stored before they are.
  await expect.poll(() => storedEdits(page)).toBe(1);
  await page.reload();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(itemBoxes(page)).toHaveCount(1);
  await expect.poll(() => itemBoxes(page).locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByText('Image not found on this device')).toHaveCount(0);
  // Saving again draws it.
  const again = await savedBytes(page);
  expect(drawnImages(again)).toHaveLength(1);
  await expect(page.getByText("This document can't be saved", { exact: false })).toHaveCount(0);
});

test('a picture still being picked is not placed into another document', async ({ page }) => {
  await openDoc(page);
  // Decoding waits until the test lets it go.
  await page.evaluate(() => {
    const real = window.createImageBitmap.bind(window);
    const w = window as unknown as { __release: () => void; __held: number };
    w.__held = 0;
    const gate = new Promise<void>((resolve) => (w.__release = resolve));
    window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
      // Only the picked file's decoding (the page renderer decodes pixel data).
      if (args[0] instanceof Blob) {
        (window as unknown as { __held: number }).__held++;
        await gate;
      }
      return real(...args);
    }) as typeof createImageBitmap;
  });
  await imageButton(page).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Image from file' }).click();
  await (await chooser).setFiles(OUT + 'alpha.png');
  // Decoding has started and is held.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __held: number }).__held)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openFixture(page, 'rotated.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await page.waitForTimeout(600);
  expect(await objects(page)).toEqual([]);
  await expect(itemBoxes(page)).toHaveCount(0);
  await expect(page.getByText("That file can't be used as an image.")).toHaveCount(0);
});

test("keys typed in the Image menu don't reach the selected item", async ({ page }, info) => {
  test.skip(isTouch(info) || info.project.name === 'ipad', 'keyboard');
  await openDoc(page);
  await addImage(page, 'alpha.png');
  const [start] = await items(page);
  await imageButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Draw signature' })).toBeFocused();
  for (const key of ['r', 'Shift+R', 't', 'Backspace', 'Delete', 'ArrowRight']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(50);
    expect(await items(page), `after ${key}`).toEqual([start]);
  }
  expect(await items(page)).toEqual([start]);
  await expect(itemBoxes(page)).toHaveAttribute('aria-pressed', 'true');
  // Text wasn't switched on either: Escape closes the menu and a click on the page just deselects.
  await page.keyboard.press('Escape');
  await expect(topBar(page).getByRole('button', { name: 'Text', exact: true })).toHaveAttribute('aria-pressed', 'false');
});

test('a rotation follows the pointer about the centre it was grabbed at, even where the page pushes the item back', async ({ page }, info) => {
  test.skip(isTouch(info), 'mouse drags');
  await openDoc(page);
  await addImage(page, 'big.png');
  // To the page's left edge: turned 45 degrees it is wider than the room it has, so it is pushed back right.
  const start = centreOf(await boxOf(page));
  await drag(page, start, { x: 4, y: start.y });
  const [atEdge] = await items(page);
  expect(atEdge.x).toBeCloseTo(0, 3);
  const box = await boxOf(page);
  const centre = centreOf(box);
  const handle = (await page.locator('[data-handle="rotate"]').boundingBox())!;
  const grip = centreOf(handle);
  const radius = Math.hypot(grip.x - centre.x, grip.y - centre.y);
  const pressed = Math.atan2(grip.y - centre.y, grip.x - centre.x);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  for (const turn of [10, 25, 45]) {
    const angle = pressed + (turn * Math.PI) / 180;
    await page.mouse.move(centre.x + radius * Math.cos(angle), centre.y + radius * Math.sin(angle), { steps: 3 });
  }
  await page.mouse.up();
  const [turned] = await items(page);
  // The item really was pushed back (its centre moved), and still the rotation is exactly the pointer's.
  expect(turned.x + turned.width / 2).toBeGreaterThan(atEdge.x + atEdge.width / 2 + 1);
  expect(turned.rotation).toBeCloseTo(45, 0);
});

test('restored pictures are stored before the first edits are', async ({ page, browser }, info) => {
  await openDoc(page);
  await addImage(page, 'big.png');
  const bytes = await savedBytes(page);

  const context = await browser.newContext({ ...info.project.use });
  const fresh = await context.newPage();
  await captureSaves(fresh);
  // The picture's write is kept open for a while; what happens to each store is logged in order.
  await fresh.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { __order: string[] }).__order = log;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      const request = put.apply(this, args);
      return request;
    };
    // A write of the edits is logged when it starts (a transaction on their store), the picture's when it is done.
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, stores: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite' && stores === 'edits') log.push('edits');
      return transaction.call(this, stores, mode, options);
    };
    // The picture's write waits: its transaction is kept busy for a while before it goes on.
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['get']>) {
      const request = get.apply(this, args);
      if (this.name !== 'images') return request;
      // Before the app's own handler is set, so it is logged before anything waiting on the write goes on.
      if (this.transaction.mode === 'readwrite') this.transaction.addEventListener('complete', () => log.push('images'));
      const store = this;
      let handler: ((e: Event) => void) | null = null;
      Object.defineProperty(request, 'onsuccess', { configurable: true, get: () => handler, set: (h) => (handler = h) });
      request.addEventListener('success', (e) => {
        const until = performance.now() + 1500;
        const spin = () => {
          if (performance.now() < until) get.call(store, 'none').onsuccess = spin;
          else handler?.call(request, e);
        };
        spin();
      });
      return request;
    };
  });
  await fresh.goto('/');
  await openBytes(fresh, 'plain.pdf', bytes);
  await expect(fresh.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(itemBoxes(fresh)).toHaveCount(1);
  // The first edit, while the picture is still being written.
  await itemBoxes(fresh).click();
  await fresh.evaluate(() => (window as unknown as { __order: string[] }).__order.push('edit'));
  await fresh.keyboard.press('ArrowRight');
  const log = () => fresh.evaluate(() => (window as unknown as { __order: string[] }).__order);
  await expect.poll(async () => (await log()).slice((await log()).indexOf('edit')).includes('edits')).toBe(true);
  await expect.poll(async () => (await log()).includes('images')).toBe(true);
  const order = await log();
  expect(order.indexOf('images')).toBeLessThan(order.indexOf('edits', order.indexOf('edit')));
  await context.close();
});

test('the Image menu is on top of the format bar, so every entry can be pressed', async ({ page }) => {
  await openDoc(page);
  // With an item selected the format bar is docked just above the bottom tool row on phones, where the menu opens.
  await addImage(page, 'alpha.png');
  await imageButton(page).click();
  const entry = page.getByRole('menuitem', { name: 'Image from file' });
  await expect(entry).toBeVisible();
  const covered = await entry.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  expect(covered).toBe(false);
});
