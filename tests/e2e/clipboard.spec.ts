// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import type { PageObject } from '../../src/engine/types';
import { captureSaves, openFixture } from './helpers';

// Cut, copy and paste with the keyboard. The model is read through the test hook (positions in points); every
// change goes through the UI, and the clipboard is the browser's own (Chromium is granted access to it). Pastes
// from other apps, and payloads nobody should trust, are sent as synthetic paste events with a DataTransfer.

const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));

test.beforeEach(async ({ page, context, browserName }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;
/** The keys are the path on a computer; phones and tablets paste through the buttons (a later task). */
const keyboardOnly = (info: TestInfo) => test.skip(isTouch(info), 'keyboard');

type Obj = PageObject & Record<string, unknown>;
const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): unknown[] } }).__leafletTest.objects()) as Promise<Obj[]>;
const count = async (page: Page) => (await objects(page)).length;

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const button = (page: Page, name: string) => topBar(page).getByRole('button', { name, exact: true });

async function openDoc(page: Page, name = 'plain.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document (and so knows where its visible centre is) a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function scaleOf(page: Page): Promise<number> {
  return Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
}

/** Clicks view-space `at` on page 0. */
async function clickPage(page: Page, at: { x: number; y: number }): Promise<void> {
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = await scaleOf(page);
  await page.mouse.click(rect.x + at.x * scale, rect.y + at.y * scale);
}

/** The newest object's id once the model holds `n` objects. */
async function newest(page: Page, n: number): Promise<string> {
  await expect.poll(() => count(page)).toBe(n);
  return (await objects(page))[n - 1].id;
}

/** Focuses object `id`, which selects it, as Tab does. */
async function focusObject(page: Page, id: string): Promise<void> {
  await page.locator(`[data-object-id="${id}"]`).focus();
}

type Kind = { name: string; add(page: Page): Promise<void> };
const kinds: Kind[] = [
  {
    name: 'text box',
    async add(page) {
      await button(page, 'Text').click();
      await clickPage(page, { x: 200, y: 200 });
      await page.keyboard.type('Copy me');
      await page.keyboard.press('Escape');
    },
  },
  {
    name: 'shape',
    async add(page) {
      await button(page, 'Shapes').click();
      await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
      await clickPage(page, { x: 250, y: 300 });
    },
  },
  {
    name: 'line',
    async add(page) {
      await button(page, 'Shapes').click();
      await page.getByRole('menuitem', { name: 'Arrow', exact: true }).click();
      await clickPage(page, { x: 250, y: 300 });
    },
  },
  {
    name: 'signature (ink)',
    async add(page) {
      await page.evaluate(() =>
        (window as unknown as { __leafletTest: { placeInk(s: unknown, a: number): string | null } }).__leafletTest.placeInk(
          [{ points: [[0.1, 0.5, 0.5], [0.5, 0.2, 0.5], [0.9, 0.6, 0.5]] }],
          2.5,
        ),
      );
    },
  },
  {
    name: 'picture',
    async add(page) {
      await button(page, 'Image').click();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('menuitem', { name: 'Image from file' }).click();
      await (await chooser).setFiles(OUT + 'alpha.png');
    },
  },
  {
    name: 'comment',
    async add(page) {
      await button(page, 'Comment').click();
      await clickPage(page, { x: 300, y: 400 });
      await page.keyboard.type('A note');
      await page.keyboard.press('Escape');
    },
  },
  {
    name: 'redaction box',
    async add(page) {
      await button(page, 'Redact').click();
      await page.getByRole('menuitem', { name: 'Redact', exact: true }).click();
      await clickPage(page, { x: 250, y: 300 });
    },
  },
];

const GEOMETRY = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'tailX', 'tailY'];

/** `copy` is `orig` under a new id, every position moved by `step` points. */
function expectCopy(orig: Obj, copy: Obj, step: number): void {
  expect(copy.id).not.toBe(orig.id);
  expect(Object.keys(copy).sort()).toEqual(Object.keys(orig).sort());
  for (const key of Object.keys(orig)) {
    if (key === 'id') continue;
    if (GEOMETRY.includes(key)) expect(Math.abs((copy[key] as number) - ((orig[key] as number) + step)), key).toBeLessThanOrEqual(0.01);
    else expect(copy[key], key).toEqual(orig[key]);
  }
}

for (const kind of kinds) {
  test(`copy then paste duplicates a ${kind.name}, 12 pt right and down, then 24 pt`, async ({ page }, info) => {
    keyboardOnly(info);
    await openDoc(page);
    await kind.add(page);
    const id = await newest(page, 1);
    const [orig] = await objects(page);
    await focusObject(page, id);
    await page.keyboard.press('ControlOrMeta+C');
    // Copying changes nothing.
    expect(await count(page)).toBe(1);
    await page.keyboard.press('ControlOrMeta+V');
    await newest(page, 2);
    expectCopy(orig, (await objects(page))[1], 12);
    // The pasted copy is selected and focused, so its own keys act on it; a second paste is of the same copy.
    await page.keyboard.press('ControlOrMeta+V');
    await newest(page, 3);
    expectCopy(orig, (await objects(page))[2], 24);
    // One paste is one undo step.
    await button(page, 'Undo').click();
    expect(await count(page)).toBe(2);
  });
}

test('cut removes the object in one step, undo brings it back, and the next paste lands where it was', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await kinds[1].add(page);
  const id = await newest(page, 1);
  const before = await objects(page);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+X');
  await expect.poll(() => count(page)).toBe(0);
  await button(page, 'Undo').click();
  expect(await objects(page)).toEqual(before);
  // Cut again and paste: exactly where it was (the first paste after a cut does not move), later ones cascade.
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+X');
  await expect.poll(() => count(page)).toBe(0);
  await page.keyboard.press('ControlOrMeta+V');
  await newest(page, 1);
  expectCopy(before[0], (await objects(page))[0], 0);
  await page.keyboard.press('ControlOrMeta+V');
  await newest(page, 2);
  expectCopy(before[0], (await objects(page))[1], 12);
});

test('paste in another document is centred on the view with the same contents', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await kinds[1].add(page);
  const id = await newest(page, 1);
  const [orig] = await objects(page);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+C');
  await openDoc(page, 'offset.pdf');
  expect(await count(page)).toBe(0);
  await page.keyboard.press('ControlOrMeta+V');
  await newest(page, 1);
  const [pasted] = await objects(page);
  expect(pasted.id).not.toBe(orig.id);
  for (const key of Object.keys(orig)) if (!GEOMETRY.includes(key) && key !== 'id') expect(pasted[key], key).toEqual(orig[key]);
  const width = (orig.width as number) ?? 0;
  const pageWidth = (await page.locator('[data-page="0"]').boundingBox())!.width / (await scaleOf(page));
  // The view's centre, horizontally the page's middle (the page fits the width).
  expect(Math.abs((pasted.x as number) + width / 2 - pageWidth / 2)).toBeLessThanOrEqual(2);
  expect(pasted.x as number).not.toBeCloseTo((orig.x as number) + 12, 0);
});

test('paste works in a second tab', async ({ page, context }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await kinds[1].add(page);
  const id = await newest(page, 1);
  const [orig] = await objects(page);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+C');
  const other = await context.newPage();
  await other.addInitScript(() => {
    localStorage.setItem('leaflet.installHintDismissed', 'true');
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
  });
  await other.goto('/');
  await openDoc(other, 'offset.pdf');
  await other.bringToFront();
  await other.keyboard.press('ControlOrMeta+V');
  await expect.poll(() => count(other)).toBe(1);
  const [pasted] = await objects(other);
  expect(pasted.type).toBe(orig.type);
  expect(pasted.id).not.toBe(orig.id);
  expect(pasted.fill).toEqual(orig.fill);
});

test('a read-only tab pastes nothing', async ({ page, context }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await kinds[1].add(page);
  const id = await newest(page, 1);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+C');
  await page.evaluate(() => (window as unknown as { __leafletTest: { settled(): Promise<void> } }).__leafletTest.settled());
  const other = await context.newPage();
  await other.addInitScript(() => {
    localStorage.setItem('leaflet.installHintDismissed', 'true');
    (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
  });
  await other.goto(page.url());
  await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
  const before = await count(other);
  await other.bringToFront();
  await other.keyboard.press('ControlOrMeta+V');
  await other.waitForTimeout(300);
  expect(await count(other)).toBe(before);
  await page.bringToFront();
  expect(await count(page)).toBe(1);
});

test('a picture copied in one document pastes in another, as the same picture', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await kinds[4].add(page);
  const id = await newest(page, 1);
  const [orig] = await objects(page);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+C');
  // Opening another document empties the picture memory: the copy is found in storage by its hash.
  await openDoc(page, 'offset.pdf');
  await page.keyboard.press('ControlOrMeta+V');
  await newest(page, 1);
  const [pasted] = await objects(page);
  expect(pasted.type).toBe('image');
  expect(pasted.image).toBe(orig.image);
  await expect(page.locator(`[data-object-id="${pasted.id}"] img`)).toBeVisible();
});

/** Firefox lets a page build a paste event but empties its clipboardData for the handlers (an untrusted event), so a paste "from another app" can't be sent there. */
const syntheticOnly = (browserName: string) => test.skip(browserName === 'firefox', 'Firefox hides the data of an untrusted paste event');

/** A paste event with `data` on the clipboard, sent to the page as a browser sends one for a paste from another app. */
async function syntheticPaste(page: Page, data: { html?: string; text?: string; file?: { name: string; type: string; bytes: number[] } }) {
  return page.evaluate(({ html, text, file }) => {
    const dt = new DataTransfer();
    if (html !== undefined) dt.setData('text/html', html);
    if (text !== undefined) dt.setData('text/plain', text);
    if (file) dt.items.add(new File([new Uint8Array(file.bytes)], file.name, { type: file.type }));
    const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event.defaultPrevented;
  }, data);
}

const wrap = (json: unknown, picture?: string) =>
  `<meta charset="utf-8"><div data-leaflet-clipboard="1" data-payload="${Buffer.from(JSON.stringify(json)).toString('base64')}"${picture ? ` data-picture="${picture}"` : ''}></div>`;

const IMAGE = { id: 'x', type: 'image', x: 100, y: 100, width: 60, height: 40, rotation: 0, signature: false };

test('a payload for a picture this browser has never seen is prepared again and gets a new hash', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  const unknown = 'a'.repeat(64);
  const html = wrap(
    { v: 1, kind: 'leaflet-object', copyId: 'foreign1', object: { ...IMAGE, image: unknown }, from: { page: 0 }, picture: { hash: unknown, type: 'image/png' } },
    readFileSync(OUT + 'alpha.png').toString('base64'),
  );
  await syntheticPaste(page, { html });
  await expect.poll(() => count(page)).toBe(1);
  const [pasted] = await objects(page);
  expect(pasted.type).toBe('image');
  expect(pasted.image).not.toBe(unknown);
  expect(pasted.image).toMatch(/^[0-9a-f]{64}$/);
});

test('a payload for an unknown picture with no bytes, or bytes that are not a picture, pastes nothing', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const unknown = 'b'.repeat(64);
  const json = { v: 1, kind: 'leaflet-object', copyId: 'foreign2', object: { ...IMAGE, image: unknown }, from: { page: 0 }, picture: { hash: unknown, type: 'image/png' } };
  await syntheticPaste(page, { html: wrap(json) });
  await syntheticPaste(page, { html: wrap(json, Buffer.from('not a picture').toString('base64')) });
  await page.waitForTimeout(300);
  expect(await count(page)).toBe(0);
  expect(errors).toEqual([]);
});

test('pasting plain text makes a text box with that text', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  expect(await syntheticPaste(page, { text: 'Hello from elsewhere' })).toBe(true);
  await expect.poll(() => count(page)).toBe(1);
  const [box] = await objects(page);
  expect(box.type).toBe('text');
  expect(box.text).toBe('Hello from elsewhere');
  expect(box.width).toBeNull();
  // It is selected and on the page, not being typed in.
  await expect(page.locator(`[data-object-id="${box.id}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'Text box' })).toHaveCount(0);
});

test('pasting HTML that is not Leaflet makes a text box of its text, and white space makes nothing', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  await syntheticPaste(page, { html: '<p>Hello</p><p>World</p>' });
  await expect.poll(() => count(page)).toBe(1);
  expect((await objects(page))[0].text).toBe('Hello\nWorld');
  await syntheticPaste(page, { text: '   \n  ' });
  await page.waitForTimeout(200);
  expect(await count(page)).toBe(1);
});

test('pasting an image file places a picture, not a signature', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  const bytes = [...readFileSync(OUT + 'alpha.png')];
  await syntheticPaste(page, { file: { name: 'shot.png', type: 'image/png', bytes } });
  await expect.poll(() => count(page)).toBe(1);
  const [pic] = await objects(page);
  expect(pic.type).toBe('image');
  expect(pic.signature).toBe(false);
});

test('a file that is not a picture shows the unreadable notice and places nothing', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  await syntheticPaste(page, { file: { name: 'shot.png', type: 'image/png', bytes: [1, 2, 3, 4] } });
  await expect(page.getByText("That file can't be used as an image.")).toBeVisible();
  expect(await count(page)).toBe(0);
});

test('hostile payloads paste nothing and throw nothing', async ({ page, browserName }) => {
  syntheticOnly(browserName);
  await openDoc(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = { v: 1, kind: 'leaflet-object', copyId: 'evil', from: { page: 0 } };
  const rect = { id: 'x', type: 'shape', kind: 'rectangle', x: 10, y: 10, width: 50, height: 40, rotation: 0, stroke: '#112233', thickness: 2, fill: null };
  const manyPoints = Array.from({ length: 30000 }, (_, i) => [(i % 100) / 100, 0.5, 0.5]);
  const htmls = [
    '<meta charset="utf-8"><div data-leaflet-clipboard="1" data-payload="!!!not base64"></div>',
    `<div data-leaflet-clipboard="1" data-payload="${Buffer.from('{ not json').toString('base64')}"></div>`,
    wrap({ ...base, v: 2, object: rect }),
    wrap({ ...base, object: { ...rect, x: 'NaN' } }),
    wrap({ ...base, object: { ...rect, width: -5 } }),
    wrap({ ...base, object: { id: 'm', type: 'markup', kind: 'highlight', color: '#FFE45C', quads: [[0, 0, 10, 0, 0, 10, 10, 10]] } }),
    wrap({ ...base, object: { id: 'i', type: 'ink', x: 10, y: 10, width: 50, height: 40, rotation: 0, color: '#000000', strokes: [{ points: manyPoints }] } }),
    // The plain text of a payload that fails is not a reason to make a box: this one has none.
    '<div data-leaflet-clipboard="1"></div>',
  ];
  for (const html of htmls) await syntheticPaste(page, { html });
  // A 9 MB HTML around a valid payload is ignored whole.
  await page.evaluate((html) => {
    const dt = new DataTransfer();
    dt.setData('text/html', html + '<!--' + 'x'.repeat(9 * 1024 * 1024) + '-->');
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, wrap({ ...base, object: rect }));
  await page.waitForTimeout(500);
  expect(await count(page)).toBe(0);
  expect(errors).toEqual([]);
  // The same page still pastes a good one.
  await syntheticPaste(page, { html: wrap({ ...base, object: rect }) });
  await expect.poll(() => count(page)).toBe(1);
});

test('typing in a text box keeps native copy and paste', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page);
  await button(page, 'Text').click();
  await clickPage(page, { x: 200, y: 200 });
  await page.keyboard.type('abc');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+C');
  // Collapses the selection to its end (End scrolls the page on a Mac).
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ControlOrMeta+V');
  await expect.poll(async () => (await objects(page))[0]?.text).toBe('abcabc');
  expect(await count(page)).toBe(1);
});

test('a form field keeps native copy and paste, and takes nothing of a copied object', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page, 'form.pdf');
  await button(page, 'Shapes').click();
  await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
  await clickPage(page, { x: 450, y: 60 });
  const id = await newest(page, 1);
  await focusObject(page, id);
  await page.keyboard.press('ControlOrMeta+C');
  const field = page.locator('[data-field="name"] [data-form-field]').first();
  // Pasting the copied shape's clipboard into a field pastes text, not a second shape.
  await field.click();
  await page.keyboard.press('ControlOrMeta+V');
  await page.waitForTimeout(200);
  expect(await count(page)).toBe(1);
  // Cut and copy inside the field are the field's own.
  await field.fill('abc');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+X');
  await expect(field).toHaveValue('');
  await page.keyboard.press('ControlOrMeta+V');
  await expect(field).toHaveValue('abc');
  expect(await count(page)).toBe(1);
});

test('a text mark is never copied: the keys leave the clipboard alone', async ({ page }, info) => {
  keyboardOnly(info);
  await openDoc(page, 'markup.pdf');
  await button(page, 'Shapes').click();
  await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click();
  await clickPage(page, { x: 450, y: 250 });
  const shapeId = await newest(page, 1);
  await focusObject(page, shapeId);
  await page.keyboard.press('ControlOrMeta+C');
  // A highlight over the first word of the first line (baseline 122 in view space).
  await button(page, 'Markup').click();
  await page.getByRole('menuitem', { name: 'Highlight', exact: true }).click();
  await clickPage(page, { x: 78, y: 116 });
  const markId = await newest(page, 2);
  expect((await objects(page))[1].type).toBe('markup');
  await page.locator(`[data-object-id="${markId}"]`).focus();
  await page.keyboard.press('ControlOrMeta+C');
  await page.keyboard.press('ControlOrMeta+X');
  // Cut did nothing either: the mark is still there.
  expect(await count(page)).toBe(2);
  await page.keyboard.press('ControlOrMeta+V');
  await newest(page, 3);
  const all = await objects(page);
  expect(all.map((o) => o.type)).toEqual(['shape', 'markup', 'shape']);
});
