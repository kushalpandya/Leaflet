// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from '@playwright/test';
import { PDFDocument } from 'mupdf';
import { captureSaves, downloadFromPreview, firefoxPdfViewer, openFixture, previewDialog } from './helpers';

// The Save preview: on desktop browsers with a PDF viewer, Save builds the file, shows it in a dialog and
// only Download writes it. Most tests force the dialog (`preview: true`) so every engine takes the same
// path; `real detection` lets the browser decide and so needs Firefox's pdf.js (see firefoxPdfViewer).
// Only the dialog itself runs on desktop projects: the phones never show it.

test.use(firefoxPdfViewer);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('leaflet.installHintDismissed', 'true'));
});

const bar = (page: Page) => page.getByRole('toolbar', { name: 'Document toolbar' });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true });
type Hooks = { dirty(): boolean; objects(): unknown[] };
const dirty = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.dirty());
const objectCount = (page: Page) => page.evaluate(() => (window as unknown as { __leafletTest: Hooks }).__leafletTest.objects().length);
const savedCount = (page: Page) => page.evaluate(() => (window as unknown as { __saved: Blob[] }).__saved.length);
const previewedCount = (page: Page) => page.evaluate(() => (window as unknown as { __previewed: Blob[] }).__previewed.length);
const cancelButton = (page: Page) => previewDialog(page).getByRole('button', { name: 'Cancel', exact: true });
const downloadButton = (page: Page) => previewDialog(page).getByRole('button', { name: 'Download', exact: true });

async function openDoc(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await openFixture(page, name);
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  // The viewer has placed the document a frame or two after it shows.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Places a text box with the Text tool and types `text` into it, then ends typing. */
async function addText(page: Page, text: string): Promise<void> {
  await bar(page).getByRole('button', { name: 'Text', exact: true }).click();
  const rect = (await page.locator('[data-page="0"]').boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 3, rect.y + rect.height / 3);
  await expect(page.getByRole('textbox', { name: 'Text box' })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox', { name: 'Text box' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: 'Text format' })).toHaveCount(0);
}

/** Counts the calls to `URL.revokeObjectURL` for the URLs `URL.createObjectURL` handed to an iframe's blob. */
async function spyRevokes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __revoked: string[]; __madeFor: Record<string, string> };
    w.__revoked = [];
    w.__madeFor = {};
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      const url = create(obj);
      // A plain Blob (not a File) is the preview's.
      if (obj instanceof Blob && !(obj instanceof File) && obj.type === 'application/pdf') w.__madeFor[url] = 'preview';
      return url;
    };
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (url: string) => {
      if (w.__madeFor[url]) w.__revoked.push(url);
      revoke(url);
    };
  });
}
const previewUrls = (page: Page) =>
  page.evaluate(() => Object.keys((window as unknown as { __madeFor: Record<string, string> }).__madeFor));
const revoked = (page: Page) => page.evaluate(() => (window as unknown as { __revoked: string[] }).__revoked);

test.describe('the dialog', () => {
  test.beforeEach(async ({ page, isMobile }) => {
    test.skip(isMobile, 'Phones and tablets never show the preview.');
    await captureSaves(page, { preview: true });
  });

  test('Save opens the preview, and Download saves', async ({ page }) => {
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();

    const dialog = previewDialog(page);
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'plain.pdf' })).toBeVisible();
    const frame = dialog.locator('iframe');
    await expect(frame).toHaveAttribute('title', 'Preview of plain.pdf');
    expect(await frame.getAttribute('src')).toMatch(/^blob:/);
    await expect.poll(() => previewedCount(page)).toBe(1);
    expect(await savedCount(page)).toBe(0);
    expect(await dirty(page)).toBe(true);

    // Cancel then Download, each a 44 px target; Download has focus.
    const buttons = dialog.getByRole('button');
    await expect(buttons).toHaveText(['Cancel', 'Download']);
    for (const b of [cancelButton(page), downloadButton(page)]) {
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(downloadButton(page)).toBeFocused();
    // Save shows busy behind the dialog.
    await expect(saveButton(page)).toHaveAttribute('aria-busy', 'true');

    const previewed = await page.evaluate(async () => {
      const blobs = (window as unknown as { __previewed: Blob[] }).__previewed;
      return [...new Uint8Array(await blobs[0].arrayBuffer())];
    });
    const saved = await downloadFromPreview(page);
    expect(String.fromCharCode(...saved.slice(0, 4))).toBe('%PDF');
    expect([...saved]).toEqual(previewed);
    await expect(dialog).toHaveCount(0);
    expect(await dirty(page)).toBe(false);
    await expect(saveButton(page)).toBeFocused();
    await expect(saveButton(page)).not.toHaveAttribute('aria-busy', 'true');
  });

  test('Cancel and Escape save nothing, and the blob URL is revoked each time', async ({ page }) => {
    await spyRevokes(page);
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');

    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await cancelButton(page).click();
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    expect(await dirty(page)).toBe(true);
    await expect(saveButton(page)).toBeFocused();
    await expect(saveButton(page)).not.toHaveAttribute('aria-busy', 'true');
    await expect(saveButton(page)).not.toHaveAttribute('aria-disabled', 'true');
    expect((await revoked(page)).length).toBe(1);

    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await expect(downloadButton(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    expect(await dirty(page)).toBe(true);
    await expect(saveButton(page)).toBeFocused();
    expect((await revoked(page)).length).toBe(2);

    // Download revokes its own URL too.
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await downloadFromPreview(page);
    await expect(previewDialog(page)).toHaveCount(0);
    expect((await revoked(page)).length).toBe(3);
    const urls = await previewUrls(page);
    expect(urls).toHaveLength(3);
    expect(new Set(await revoked(page))).toEqual(new Set(urls));
  });

  test('Tab stays in the dialog and keys never reach the page', async ({ page }) => {
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(downloadButton(page)).toBeFocused();
    // Frame, Cancel, Download, round again (a key pressed inside the frame belongs to the frame's own document).
    await page.keyboard.press('Shift+Tab');
    await expect(cancelButton(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(downloadButton(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');
    await downloadButton(page).focus();
    // Delete and Backspace never touch what is behind it.
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Delete');
    await expect(previewDialog(page)).toBeVisible();
    await cancelButton(page).click();
    expect(await objectCount(page)).toBe(1);
  });

  test('a second Save while the preview is open is ignored, and Save works after Cancel', async ({ page }) => {
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    // Behind the modal dialog the button can only be reached by script.
    await saveButton(page).evaluate((el: HTMLElement) => el.click());
    await expect(previewDialog(page)).toHaveCount(1);
    await expect.poll(() => previewedCount(page)).toBe(1);
    await cancelButton(page).click();
    await expect(saveButton(page)).not.toHaveAttribute('aria-busy', 'true');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await expect.poll(() => previewedCount(page)).toBe(2);
  });

  test('the redaction warning comes first', async ({ page }) => {
    await openDoc(page, 'redact.pdf');
    await bar(page).getByRole('button', { name: 'Redact', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Redact', exact: true }).click();
    await expect(bar(page).getByRole('button', { name: 'Redact', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const rect = (await page.locator('[data-page="0"]').boundingBox())!;
    await page.mouse.click(rect.x + rect.width / 2, rect.y + 200);
    await expect(page.locator('[data-item-type="redact"]')).toHaveCount(1);

    await saveButton(page).click();
    const warning = page.getByRole('dialog', { name: 'Save with redactions?' });
    await expect(warning).toBeVisible();
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await previewedCount(page)).toBe(0);
    await warning.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(warning).toHaveCount(0);
    await expect(previewDialog(page)).toBeVisible();
    expect(await savedCount(page)).toBe(0);
    const bytes = await downloadFromPreview(page);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('%PDF');
    await expect(previewDialog(page)).toHaveCount(0);
  });

  test('Save and flatten form previews a flattened copy', async ({ page }) => {
    await openDoc(page, 'form.pdf');
    await page.locator('[data-field="name"] [data-form-field]').first().fill('Ada Lovelace');
    expect(await dirty(page)).toBe(true);
    await bar(page).getByRole('button', { name: 'Save options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Save and flatten form', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'form (flattened).pdf' })).toBeVisible();
    expect(await savedCount(page)).toBe(0);
    const bytes = await downloadFromPreview(page);
    const name = await page.evaluate(() => (window as unknown as { __saved: File[] }).__saved[0].name);
    expect(name).toBe('form (flattened).pdf');
    const doc = PDFDocument.openDocument(Buffer.from(bytes), 'application/pdf') as PDFDocument;
    try {
      expect(doc.getTrailer().get('Root').get('AcroForm').isNull()).toBe(true);
    } finally {
      doc.destroy();
    }
    // A flattened copy changes nothing else: the document is still unsaved.
    expect(await dirty(page)).toBe(true);
    await expect(previewDialog(page)).toHaveCount(0);
    await expect(saveButton(page)).toBeFocused();
  });

  test('leaving the document closes the preview, and a later Save works', async ({ page }) => {
    await spyRevokes(page);
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await page.evaluate(() => history.back());
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    expect((await revoked(page)).length).toBe(1);
    // The edits were stored; reopening the document from the list brings it back, and Save previews again.
    await page.getByRole('region', { name: 'Continue where you left off' }).getByRole('button', { name: /plain\.pdf/ }).first().click();
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    await expect(saveButton(page)).not.toHaveAttribute('aria-busy', 'true');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await cancelButton(page).click();
  });

  test('another tab taking the document cancels the preview first, and nothing is saved', async ({ page, context }) => {
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    const address = page.url();

    const other = await context.newPage();
    await other.goto(address);
    await expect(other.getByRole('button', { name: 'Edit here instead' })).toBeVisible({ timeout: 10_000 });
    await other.getByRole('button', { name: 'Edit here instead' }).click();
    await expect(other.getByRole('button', { name: 'Edit here instead' })).toHaveCount(0);
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    await other.close();
  });

  test('the iframe loads with no request to another origin and no CSP violation', async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const foreign: string[] = [];
    // The frame's own document reports its violations to the console, which the page's listener doesn't see.
    const consoleCsp: string[] = [];
    page.on('console', (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) consoleCsp.push(m.text());
    });
    context.on('request', (r) => {
      const url = r.url();
      if (url.startsWith('blob:') || url.startsWith('data:')) return;
      if (new URL(url).origin !== origin) foreign.push(url);
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __csp?: string[]; __framed?: boolean };
      document.addEventListener('securitypolicyviolation', (e) => {
        w.__csp = [...(w.__csp ?? []), `${e.violatedDirective} ${e.blockedURI}`];
      });
      // Headless Chromium has no PDF viewer and downloads the frame's file instead: a load may never fire.
      new MutationObserver(() => {
        const f = document.querySelector<HTMLIFrameElement>('dialog.save-preview iframe');
        if (f && !f.dataset.watched) {
          f.dataset.watched = 'true';
          f.addEventListener('load', () => (w.__framed = true));
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    // Without a viewer (headless Chromium) the frame downloads the file and never loads.
    if (await page.evaluate(() => navigator.pdfViewerEnabled)) {
      await page.waitForFunction(() => (window as unknown as { __framed?: boolean }).__framed === true, undefined, { timeout: 10_000 });
    } else {
      await page.waitForTimeout(500);
    }
    await cancelButton(page).click();
    expect(foreign).toEqual([]);
    expect(consoleCsp).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual([]);
  });

  test('an engine crash closes the preview, and nothing is saved', async ({ page }) => {
    await spyRevokes(page);
    await openDoc(page, 'plain.pdf');
    await addText(page, 'Hello');
    await saveButton(page).click();
    await expect(previewDialog(page)).toBeVisible();
    await page.evaluate(() => (window as unknown as { __leafletTest: { crashEngine(): void } }).__leafletTest.crashEngine());
    await expect(previewDialog(page)).toHaveCount(0);
    await expect(page.getByText("Leaflet's PDF engine stopped", { exact: false }).first()).toBeVisible();
    expect(await savedCount(page)).toBe(0);
    expect((await revoked(page)).length).toBe(1);
  });
});

test('real detection: browsers with a PDF viewer preview, the rest save at once', async ({ page, browserName, isMobile }) => {
  await captureSaves(page, { preview: 'detect' });
  await openDoc(page, 'plain.pdf');
  await saveButton(page).click();
  const previews = browserName === 'webkit' || browserName === 'firefox';
  if (previews && !isMobile) {
    await expect(previewDialog(page)).toBeVisible();
    expect(await savedCount(page)).toBe(0);
    await downloadFromPreview(page);
    await expect(previewDialog(page)).toHaveCount(0);
  } else {
    // Headless Chromium has no viewer; the iPhone and iPad projects are touch Apple.
    await expect.poll(() => savedCount(page)).toBe(1);
    await expect(previewDialog(page)).toHaveCount(0);
    expect(await previewedCount(page)).toBe(0);
  }
});
