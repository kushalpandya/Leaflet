// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { openFixture } from './helpers';

test('large PDF renders only nearby pages', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await expect(page.locator('[data-page]')).toHaveCount(300);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  expect(await page.locator('[data-rendered="true"]').count()).toBeLessThanOrEqual(8);
});

test('wrong password can be retried', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  for (const pw of ['nope', 'still-wrong']) {
    await dialog.getByLabel('Password').fill(pw);
    await dialog.getByRole('button', { name: 'Open' }).click();
    await expect(dialog.getByText("That password didn't work. Try again.")).toBeVisible();
  }
  await dialog.getByLabel('Password').fill('open1');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByText("The copy you save won't need a password.")).toBeVisible();
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});

test('shows notices for signed and restricted PDFs', async ({ page }) => {
  await openFixture(page, 'signed.pdf');
  await expect(
    page.getByText('This PDF is digitally signed. Saving any change will invalidate the signature.'),
  ).toBeVisible();
  await openFixture(page, 'signed-certified.pdf');
  await expect(
    page.getByText('This PDF is digitally signed. Saving any change will invalidate the signature.'),
  ).toBeVisible();
  await openFixture(page, 'owner-restricted.pdf');
  await expect(
    page.getByText("This PDF restricts editing. The copy you save won't have those restrictions."),
  ).toBeVisible();
});

test('shows an error for a non-PDF file', async ({ page }) => {
  await openFixture(page, 'not-a-pdf.pdf');
  await expect(page.getByText("This file isn't a PDF Leaflet can open.")).toBeVisible();
});

test('shows an error for dynamic XFA', async ({ page }) => {
  await openFixture(page, 'xfa-dynamic.pdf');
  await expect(page.getByText(/Adobe-only form format \(XFA\)/)).toBeVisible();
});

test('opening another file replaces the first', async ({ page }) => {
  await openFixture(page, 'large.pdf');
  await openFixture(page, 'plain.pdf'); // immediately, while large is still rendering
  await expect(page.locator('[data-page]')).toHaveCount(2);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(page.locator('[data-doc-id]').first()).toHaveAttribute('data-doc-id', '2');
});

test('a file whose bytes cannot be read says so, not that it is no PDF', async ({ page }) => {
  // Reading a file named cloud.pdf fails, as for an iCloud placeholder that hasn't downloaded.
  await page.addInitScript(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function (this: File) {
      return this.name === 'cloud.pdf' ? Promise.reject(new DOMException('not downloaded', 'NotReadableError')) : read.call(this);
    };
  });
  await page.goto('/');
  await page.locator('input.file-input').setInputFiles({ name: 'cloud.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(
    page.getByText("This file couldn't be read. If it's in iCloud or another cloud folder, make sure it has downloaded, then try again."),
  ).toBeVisible();
  await expect(page.getByText("This file isn't a PDF Leaflet can open.")).toHaveCount(0);
  // The landing page still opens a readable file afterwards.
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});

test('a password dialog the browser closes without a cancel event cancels the open', async ({ page }) => {
  await openFixture(page, 'user-password.pdf');
  const dialog = page.getByRole('dialog', { name: 'This PDF is password protected' });
  await expect(dialog).toBeVisible();
  // What Chrome's close watcher does: closes the dialog with no `cancel` event first.
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('dialog[open]')?.close());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  // A file with the same name can be opened again.
  await openFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});
