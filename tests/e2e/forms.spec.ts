// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import { readForm } from '../../src/engine/forms';
import type { FormValue } from '../../src/engine/types';
import { captureSaves, openBytes, openFixture, savedBytes, scrollToPage, storedEdits } from './helpers';

// Filling a form on the page. form.pdf (A4, see the comment above `form()` in tests/fixtures/make.ts) has
// name, notes, zip, agree, size (S and L), color, fruit and shared on page 1, and fields left as drawn:
// fixed, sig, push, hidden, multi. Values are read through the test hook; every change goes through the UI.

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
  await captureSaves(page);
  await page.goto('/');
});

const isTouch = (info: TestInfo) => !!info.project.use.hasTouch;

const fieldValues = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { fields(): FormValue[] } }).__leafletTest.fields());
/** The values by field name. */
async function values(page: Page): Promise<Record<string, string>> {
  return Object.fromEntries((await fieldValues(page)).map((f) => [f.name, f.value]));
}
const objects = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { objects(): unknown[] } }).__leafletTest.objects());

/** The control of the field `name` (the first widget's, for a field with several). */
const control = (page: Page, name: string) => page.locator(`[data-field="${name}"] [data-form-field]`).first();
const undoButton = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Undo', exact: true });
const redoButton = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Redo', exact: true });

async function openForm(page: Page, name = 'form.pdf'): Promise<void> {
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Undoes (or redoes) with the keyboard where there is one, else with the bar's button. */
async function step(page: Page, info: TestInfo, what: 'undo' | 'redo'): Promise<void> {
  if (isTouch(info)) await (what === 'undo' ? undoButton(page) : redoButton(page)).click();
  else await page.keyboard.press(what === 'undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z');
}

async function fillEverything(page: Page): Promise<void> {
  await control(page, 'name').fill('Ada Lovelace');
  await control(page, 'notes').fill('first line\nsecond line');
  await control(page, 'zip').pressSequentially('1234567');
  await control(page, 'agree').click();
  await page.locator('[data-field="size"]').nth(1).locator('input').click();
  await control(page, 'color').selectOption({ label: 'Blue' });
  await control(page, 'fruit').selectOption({ label: 'Pear' });
}

/** The form values stored with the open document's edits, by field name: what a reload or a second tab reads. */
const storedValues = async (page: Page) =>
  Object.fromEntries(Object.values(await storedEdits(page)).flatMap((e) => e.fields ?? []).map((f) => [f.name, f.value]));

const FILLED = {
  name: 'Ada Lovelace',
  notes: 'first line\nsecond line',
  zip: '12345',
  agree: 'Yes',
  size: 'L',
  color: 'b',
  fruit: 'Pear',
};

test('a field\'s radio buttons belong to one named group', async ({ page }) => {
  await openForm(page);
  const group = page.getByRole('radiogroup', { name: 'size' });
  await expect(group).toHaveCount(1);
  // The group owns the field's buttons (a locator follows the DOM, not aria-owns, so the ids are checked).
  const owned = (await group.getAttribute('aria-owns'))!.split(' ');
  expect(owned).toHaveLength(2);
  for (const id of owned) await expect(page.locator(`[id="${id}"][type="radio"]`)).toHaveCount(1);
  await expect(group).not.toHaveAttribute('aria-required', 'true');
  await expect(page.locator('[data-field="preset"] input[type="radio"]').nth(1)).toBeChecked();
});

test('a check box or radio group the file shows on only through /AS opens ticked', async ({ page }) => {
  await openForm(page);
  await expect(control(page, 'ticked')).toBeChecked();
  expect(await values(page)).toEqual({});
});

test('the controls keep a border and a visible checked state in forced colours', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'forced colours emulation is Chromium only');
  await page.emulateMedia({ forcedColors: 'active' });
  await openForm(page);
  await expect(control(page, 'ticked')).toBeChecked();
  const style = await control(page, 'ticked').evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopWidth, image: s.backgroundImage, adjust: s.forcedColorAdjust };
  });
  expect(style.border).toBe('1px');
  expect(style.image).toContain('gradient');
  expect(style.adjust).toBe('none');
  expect(await control(page, 'name').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
});

test('every fillable field is a control, and the others are left as drawn', async ({ page }) => {
  await openForm(page);
  for (const name of ['name', 'notes', 'zip', 'agree', 'color', 'fruit', 'shared']) {
    await expect(control(page, name)).toHaveCount(1);
  }
  await expect(page.locator('[data-field="size"] input[type="radio"]')).toHaveCount(2);
  for (const name of ['fixed', 'sig', 'push', 'hidden', 'multi']) {
    await expect(page.locator(`[data-field="${name}"]`)).toHaveCount(0);
  }
  await expect(control(page, 'name')).toHaveAttribute('aria-label', 'Full name');
  await expect(control(page, 'name')).toHaveAttribute('aria-required', 'true');
  await expect(control(page, 'name')).toHaveValue('Old name');
  await expect(control(page, 'zip')).toHaveAttribute('maxlength', '5');
  await expect(control(page, 'notes')).toHaveJSProperty('tagName', 'TEXTAREA');
  await expect(control(page, 'fruit')).toHaveAttribute('size', /^\d+$/);
  expect(await fieldValues(page)).toEqual([]);
});

test('widgets of one field on two pages share its value', async ({ page }) => {
  await openForm(page);
  await control(page, 'shared').fill('Both pages');
  await scrollToPage(page, 2);
  await expect(page.locator('[data-page="1"] [data-field="shared"] input')).toHaveValue('Both pages');
  expect(await values(page)).toEqual({ shared: 'Both pages' });
});

test('filling the fields puts each value in the model', async ({ page }) => {
  await openForm(page);
  await fillEverything(page);
  expect(await values(page)).toEqual(FILLED);
  await expect(control(page, 'agree')).toBeChecked();
  await expect(control(page, 'zip')).toHaveValue('12345');
});

test('undo and redo go to the document, one step per pick and per stretch of typing', async ({ page }, info) => {
  await openForm(page);
  await control(page, 'color').selectOption({ label: 'Blue' });
  await control(page, 'fruit').selectOption({ label: 'Pear' });
  expect(await values(page)).toEqual({ color: 'b', fruit: 'Pear' });
  await step(page, info, 'undo');
  expect(await values(page)).toEqual({ color: 'b' });
  await expect(control(page, 'fruit')).toHaveValue('');
  await step(page, info, 'redo');
  expect(await values(page)).toEqual({ color: 'b', fruit: 'Pear' });
  await expect(control(page, 'fruit')).toHaveValue('Pear');

  // Three letters typed in one go are one step, and undoing returns the file's value.
  await control(page, 'name').click();
  await control(page, 'name').pressSequentially('abc');
  expect((await values(page)).name).toBe('Old nameabc');
  await step(page, info, 'undo');
  expect((await values(page)).name).toBeUndefined();
  await expect(control(page, 'name')).toHaveValue('Old name');
  await step(page, info, 'redo');
  await expect(control(page, 'name')).toHaveValue('Old nameabc');
});

test('radio buttons of a field are one group and keyboard arrows move between them', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a keyboard');
  await openForm(page);
  const small = page.locator('[data-field="size"]').nth(0).locator('input');
  const large = page.locator('[data-field="size"]').nth(1).locator('input');
  await small.click();
  // Safari doesn't focus a radio button on click.
  await small.focus();
  expect((await values(page)).size).toBe('S');
  await page.keyboard.press('ArrowRight');
  await expect(large).toBeChecked();
  expect((await values(page)).size).toBe('L');
  await expect(small).not.toBeChecked();
  await step(page, info, 'undo');
  expect((await values(page)).size).toBe('S');
  await expect(small).toBeChecked();
  await expect(large).not.toBeChecked();
});

test('a control matches its widget rectangle at every zoom', async ({ page }) => {
  await openForm(page);
  // name: user space [72 700 272 720] on a 595 by 842 page, so view space x 72, y 122, 200 by 20 points.
  async function expectBox(): Promise<void> {
    const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
    const pageBox = (await page.locator('[data-page="0"]').boundingBox())!;
    const box = (await page.locator('[data-field="name"]').boundingBox())!;
    expect(Math.abs(box.x - (pageBox.x + 72 * scale))).toBeLessThan(1);
    expect(Math.abs(box.y - (pageBox.y + 122 * scale))).toBeLessThan(1);
    expect(Math.abs(box.width - 200 * scale)).toBeLessThan(1);
    expect(Math.abs(box.height - 20 * scale)).toBeLessThan(1);
  }
  await expectBox();
  const zoomIn = page.getByRole('button', { name: 'Zoom in' });
  await zoomIn.click();
  await zoomIn.click();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expectBox();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expectBox();
});

test('a control has a hit area of at least 44 px', async ({ page }) => {
  await openForm(page);
  // The checkbox is 14 pt wide. Just above it, still within 22 px of its centre and clear of every other control, a press reaches it.
  const box = (await control(page, 'agree').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2 - 12;
  await page.mouse.click(x, y);
  await expect(control(page, 'agree')).toBeChecked();
  expect((await values(page)).agree).toBe('Yes');
});

test('with the Text tool armed a press on a field places a text box there', async ({ page }, info) => {
  await openForm(page);
  await page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true }).click();
  const box = (await control(page, 'name').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (isTouch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  expect(await fieldValues(page)).toEqual([]);
  await expect(control(page, 'name')).toHaveValue('Old name');
});

const textTool = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' }).getByRole('button', { name: 'Text', exact: true });

test('a text box placed over a field stacks above it', async ({ page }, info) => {
  await openForm(page);
  await textTool(page).click();
  const box = (await control(page, 'name').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (isTouch(info)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await page.keyboard.type('over');
  await expect.poll(async () => (await objects(page)).length).toBe(1);
  const onBox = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('[data-object-id]') !== null, [x + 3, y + 3]);
  expect(onBox).toBe(true);
});

test('keys typed in a field never act on a selected object', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a keyboard');
  await openForm(page);
  await textTool(page).click();
  const spot = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  await page.mouse.click(spot.x + 450 * scale, spot.y + 300 * scale);
  await page.keyboard.type('hi');
  await page.keyboard.press('Escape');
  const before = (await objects(page)) as { id: string; x: number; y: number }[];
  expect(before).toHaveLength(1);
  await control(page, 'name').focus();
  for (const key of ['Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowRight']) await page.keyboard.press(key);
  expect(await objects(page)).toEqual(before);
  // The same for a radio button and a checkbox, which have no text of their own.
  await page.locator('[data-field="size"]').nth(0).locator('input').focus();
  for (const key of ['Delete', 'ArrowDown']) await page.keyboard.press(key);
  expect(await objects(page)).toEqual(before);
});

test('Escape in a field leaves it for the viewer, and its typing stays one step', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a keyboard');
  await openForm(page);
  await control(page, 'name').click();
  await control(page, 'name').pressSequentially('abc');
  await page.keyboard.press('Escape');
  await expect(control(page, 'name')).not.toBeFocused();
  await expect(page.locator('[data-doc-id]').first()).toBeFocused();
  expect((await values(page)).name).toBe('Old nameabc');
  // Typing was sealed by the blur: one undo takes all of it back.
  await step(page, info, 'undo');
  await expect(control(page, 'name')).toHaveValue('Old name');
  // Escape with focus on the viewer does nothing more.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-doc-id]').first()).toBeFocused();
});

test('Escape with Shift in a field is left alone', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a keyboard');
  await openForm(page);
  await control(page, 'name').click();
  await page.keyboard.press('Shift+Escape');
  await expect(control(page, 'name')).toBeFocused();
});

test('Space toggles a checkbox', async ({ page }, info) => {
  test.skip(isTouch(info), 'needs a keyboard');
  await openForm(page);
  await control(page, 'agree').focus();
  await page.keyboard.press('Space');
  await expect(control(page, 'agree')).toBeChecked();
  expect((await values(page)).agree).toBe('Yes');
  await page.keyboard.press('Space');
  expect((await values(page)).agree).toBe('Off');
});

test('radio buttons are named by their state, and a list can be cleared', async ({ page }) => {
  await openForm(page);
  await expect(page.locator('[data-field="size"] input').nth(0)).toHaveAttribute('aria-label', 'size: S');
  await expect(page.locator('[data-field="size"] input').nth(1)).toHaveAttribute('aria-label', 'size: L');
  // A single checkbox keeps its plain label.
  await expect(control(page, 'agree')).toHaveAttribute('aria-label', 'agree');
  await control(page, 'fruit').selectOption({ label: 'Pear' });
  expect((await values(page)).fruit).toBe('Pear');
  await control(page, 'fruit').selectOption('');
  expect((await values(page)).fruit).toBe('');
  await control(page, 'color').selectOption({ label: 'Blue' });
  await control(page, 'color').selectOption('');
  expect((await values(page)).color).toBe('');
  await expect(control(page, 'name')).toHaveAttribute('autocomplete', 'off');
});

test('values survive a reload', async ({ page }) => {
  await openForm(page);
  await fillEverything(page);
  await expect.poll(() => storedValues(page)).toEqual(FILLED);
  await page.reload();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect.poll(() => values(page)).toEqual(FILLED);
  await expect(control(page, 'name')).toHaveValue('Ada Lovelace');
  await expect(control(page, 'agree')).toBeChecked();
  await expect(control(page, 'color')).toHaveValue('b');
  await expect(control(page, 'fruit')).toHaveValue('Pear');
});

test('saving writes the values into the fields, and reopening shows them', async ({ page }) => {
  await openForm(page);
  await fillEverything(page);
  const bytes = await savedBytes(page);
  const doc = PDFDocument.openDocument(Buffer.from(bytes), 'application/pdf') as PDFDocument;
  try {
    expect(doc.getTrailer().get('Root').get('AcroForm').isDictionary()).toBe(true);
    const saved = Object.fromEntries(readForm(doc).map((f) => [f.name, f.value]));
    expect(saved).toMatchObject(FILLED);
  } finally {
    doc.destroy();
  }
  await page.getByRole('button', { name: 'Back to start' }).click();
  await openBytes(page, 'filled.pdf', bytes);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(control(page, 'name')).toHaveValue('Ada Lovelace');
  await expect(control(page, 'notes')).toHaveValue('first line\nsecond line');
  await expect(control(page, 'zip')).toHaveValue('12345');
  await expect(control(page, 'agree')).toBeChecked();
  await expect(page.locator('[data-field="size"]').nth(1).locator('input')).toBeChecked();
  await expect(control(page, 'color')).toHaveValue('b');
  await expect(control(page, 'fruit')).toHaveValue('Pear');
});

test('a document with only form values saves them', async ({ page }) => {
  await openForm(page);
  await control(page, 'name').fill('Only a value');
  expect(await objects(page)).toEqual([]);
  const bytes = await savedBytes(page);
  const doc = PDFDocument.openDocument(Buffer.from(bytes), 'application/pdf') as PDFDocument;
  try {
    expect(readForm(doc).find((f) => f.name === 'name')?.value).toBe('Only a value');
  } finally {
    doc.destroy();
  }
});

// Save and flatten form: a separate copy with the answers locked in.

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const saveOptions = (page: Page) => bar(page).getByRole('button', { name: 'Save options', exact: true });
const flattenItem = (page: Page) => page.getByRole('menuitem', { name: 'Save and flatten form', exact: true });
const savedCount = (page: Page) => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length);
const dirty = (page: Page) =>
  page.evaluate(() => (window as unknown as { __leafletTest: { dirty(): boolean } }).__leafletTest.dirty());

/** The name and bytes of the newest captured save. */
async function lastSaved(page: Page): Promise<{ name: string; bytes: Uint8Array }> {
  const saved = await page.evaluate(async () => {
    const all = (window as unknown as { __saved: File[] }).__saved;
    const file = all[all.length - 1];
    return { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] };
  });
  return { name: saved.name, bytes: new Uint8Array(saved.bytes) };
}

/** Picks Save and flatten form and waits for the copy `count + 1`. */
async function flatten(page: Page, count: number): Promise<{ name: string; bytes: Uint8Array }> {
  await saveOptions(page).click();
  await flattenItem(page).click();
  await expect.poll(() => savedCount(page)).toBe(count + 1);
  return lastSaved(page);
}

function textOf(bytes: Uint8Array): string {
  const doc = new PDFDocument(bytes);
  let out = '';
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const p = doc.loadPage(i);
      const stext = p.toStructuredText('preserve-whitespace');
      try {
        stext.walk({ onChar: (c) => (out += c) });
      } finally {
        stext.destroy();
        p.destroy();
      }
    }
  } finally {
    doc.destroy();
  }
  return out;
}

test('Save and flatten form saves a copy with the answers locked in and changes nothing else', async ({ page }) => {
  await openForm(page);
  await control(page, 'name').fill('Ada Lovelace');
  const before = await dirty(page);
  expect(before).toBe(true);
  const { name, bytes } = await flatten(page, 0);
  expect(name).toBe('form (flattened).pdf');
  const doc = PDFDocument.openDocument(Buffer.from(bytes), 'application/pdf') as PDFDocument;
  try {
    expect(doc.getTrailer().get('Root').get('AcroForm').isNull()).toBe(true);
  } finally {
    doc.destroy();
  }
  expect(textOf(bytes)).toContain('Ada Lovelace');
  // The open document is as it was: still dirty, named as before, fields still fillable with their values.
  expect(await dirty(page)).toBe(true);
  await expect(bar(page).getByText('form.pdf', { exact: true })).toBeVisible();
  await expect(control(page, 'name')).toHaveValue('Ada Lovelace');
  await expect(bar(page).getByRole('button', { name: 'Save', exact: true })).not.toHaveAttribute('aria-busy', 'true');
  // A normal save afterwards still writes the fillable file under the open name.
  const saved = await savedBytes(page);
  expect((await lastSaved(page)).name).toBe('form.pdf');
  const fillable = PDFDocument.openDocument(Buffer.from(saved), 'application/pdf') as PDFDocument;
  try {
    expect(fillable.getTrailer().get('Root').get('AcroForm').isDictionary()).toBe(true);
  } finally {
    fillable.destroy();
  }
});

test('flattening after a save leaves the document saved', async ({ page }) => {
  await openForm(page);
  await control(page, 'name').fill('Ada Lovelace');
  await savedBytes(page);
  await expect.poll(() => dirty(page)).toBe(false);
  await flatten(page, 1);
  expect(await dirty(page)).toBe(false);
});

test('the Save options menu opens from the keyboard, closes with Escape and keeps keys to itself', async ({ page }, info) => {
  test.skip(isTouch(info), 'keyboard');
  await openForm(page);
  await saveOptions(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu', { name: 'Save options' })).toBeVisible();
  await expect(flattenItem(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Save options' })).toHaveCount(0);
  await expect(saveOptions(page)).toBeFocused();
  await expect(saveOptions(page)).toHaveAttribute('aria-expanded', 'false');
  // Enter on the item saves the copy.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => savedCount(page)).toBe(1);
  expect((await lastSaved(page)).name).toBe('form (flattened).pdf');
});

test('the Save options button is a 44 px square joined to Save', async ({ page }) => {
  await openForm(page);
  const options = (await saveOptions(page).boundingBox())!;
  const save = (await bar(page).getByRole('button', { name: 'Save', exact: true }).boundingBox())!;
  expect(options.width).toBeGreaterThanOrEqual(43.9);
  expect(options.height).toBeGreaterThanOrEqual(43.9);
  expect(Math.abs(options.x - (save.x + save.width))).toBeLessThanOrEqual(1);
});

test('a document without fields has no Save options button', async ({ page }) => {
  await openFixture(page, 'plain.pdf');
  await expect(bar(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await expect(saveOptions(page)).toHaveCount(0);
});

test('a flattened copy with a redaction box asks first, and Cancel saves nothing', async ({ page }, info) => {
  await openForm(page);
  await control(page, 'name').fill('Ada Lovelace');
  await bar(page).getByRole('button', { name: 'Redact', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Redact', exact: true }).click();
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  const scale = Number(await page.locator('[data-page="0"] [data-scale]').getAttribute('data-scale'));
  const at = { x: rect.x + 500 * scale, y: rect.y + 190 * scale };
  if (isTouch(info)) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  await expect(page.locator('[data-item-type="redact"]')).toHaveCount(1);
  const dialog = page.getByRole('dialog', { name: 'Save with redactions?' });

  await saveOptions(page).click();
  await flattenItem(page).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await savedCount(page)).toBe(0);

  await saveOptions(page).click();
  await flattenItem(page).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => savedCount(page)).toBe(1);
  const { name, bytes } = await lastSaved(page);
  expect(name).toBe('form (flattened).pdf');
  const doc = PDFDocument.openDocument(Buffer.from(bytes), 'application/pdf') as PDFDocument;
  try {
    expect(doc.getTrailer().get('Root').get('AcroForm').isNull()).toBe(true);
  } finally {
    doc.destroy();
  }
  expect(textOf(bytes)).toContain('Ada Lovelace');
});

test('on a narrow phone the file name keeps room beside Save options', async ({ page }, info) => {
  test.skip(!isTouch(info) || page.viewportSize()!.width >= 768, 'phones');
  await page.setViewportSize({ width: 360, height: 740 });
  await openForm(page);
  await expect(saveOptions(page)).toBeVisible();
  const name = (await bar(page).locator('.name').boundingBox())!;
  expect(name.width).toBeGreaterThanOrEqual(40);
  const options = (await saveOptions(page).boundingBox())!;
  expect(options.x + options.width).toBeLessThanOrEqual(360);
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(noScroll).toBe(true);
});

test('the notice for a hybrid form shows', async ({ page }) => {
  await openForm(page, 'form-hybrid.pdf');
  await expect(page.getByText('This form also has an Adobe-only version (XFA).')).toBeVisible();
  await expect(control(page, 'name')).toHaveCount(1);
});

test('a form without the Adobe-only version has no such notice', async ({ page }) => {
  await openForm(page);
  await expect(control(page, 'name')).toHaveCount(1);
  await expect(page.getByText('Adobe-only version')).toHaveCount(0);
});

test.describe('two tabs', () => {
  /** A second tab in the same browser, with the test hooks. */
  async function secondTab(context: BrowserContext, url: string): Promise<Page> {
    const other = await context.newPage();
    await other.addInitScript(() => {
      (window as unknown as { __leafletTestHooks: boolean }).__leafletTestHooks = true;
    });
    await other.goto(url);
    await expect(other.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    return other;
  }

  test('a second tab shows the values with inert controls', async ({ page, context }) => {
    await openForm(page);
    await control(page, 'name').fill('Typed in the first tab');
    await expect.poll(async () => (await storedValues(page)).name).toBe('Typed in the first tab');
    const other = await secondTab(context, page.url());
    await expect(other.getByText('This document is open for editing in another tab.')).toBeVisible();
    await expect(other.locator('.layer').first()).toHaveAttribute('inert');
    await expect(control(other, 'name')).toHaveValue('Typed in the first tab');
    expect((await values(other)).name).toBe('Typed in the first tab');
    // The first tab still edits.
    await expect(page.getByText('This document is open for editing in another tab.')).toHaveCount(0);
    await control(page, 'name').fill('Still editable');
    expect((await values(page)).name).toBe('Still editable');
  });
});

