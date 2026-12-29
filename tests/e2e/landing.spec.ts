// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect, type Page } from '@playwright/test';
import { dropFixture, leaveDrag, openFixture } from './helpers';

// The floating PWA messages (offline ready, install hint) are part of what this checks.
test.use({ serviceWorkers: 'allow' });

/** Chromium has showOpenFilePicker, which Playwright can't see; use the file input path instead. */
async function forceInputPicker(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __leafletForceInputPicker?: boolean }).__leafletForceInputPicker = true;
  });
}

test('landing shows the hero, drop zone, chips and footer', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Edit PDFs right here. They never leave your device.' }),
  ).toBeVisible();
  await expect(page.getByText('Free, private and unlimited. No uploads, no account.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  // Six small cards of one size, each a thing Leaflet does, and nothing else between them and the footer.
  const cards = page.locator('.chips .chip');
  await expect(cards.locator('.chip-title')).toHaveText(['Sign it', 'Fill in forms', 'Fix a typo', 'Redact', 'Mark it up', 'Nothing uploaded']);
  const sizes = await cards.evaluateAll((els) => els.map((el) => [Math.round(el.getBoundingClientRect().width), Math.round(el.getBoundingClientRect().height)]));
  expect(new Set(sizes.map((s) => s.join('x'))).size).toBe(1);
  for (const gone of ['Coming soon', 'How it works', 'Your files stay with you']) {
    await expect(page.getByRole('heading', { name: gone })).toHaveCount(0);
  }
  await expect(page.getByRole('link', { name: 'How it works' })).toHaveCount(0);
  const foot = page.getByRole('contentinfo');
  await expect(foot.getByRole('link')).toHaveText(['GitHub', 'AGPL 3', /^Made in \S+$/]);
  await expect(foot.getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', 'https://github.com/kushalpandya/Leaflet');
  await expect(foot.getByRole('link', { name: 'AGPL 3', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/kushalpandya/Leaflet/blob/main/LICENSE',
  );
  // The flag shows the country; the link's name spells it out.
  await expect(foot.getByRole('link', { name: 'Made in Canada', exact: true })).toHaveAttribute('href', 'https://doublslash.com/');
  await expect(page.getByRole('link', { name: 'Host your own copy' })).toHaveCount(0);
  await expect(page.getByRole('banner').getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute(
    'href',
    'https://github.com/kushalpandya/Leaflet',
  );
});

test('dropping a PDF on the landing page opens it', async ({ page }) => {
  await page.goto('/');
  // Not prevented, the browser would navigate away to the dropped file.
  expect(await dropFixture(page, 'plain.pdf')).toEqual({ dragover: true, drop: true });
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});

test('drag over shows the active drop state', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no drop text on touch devices');
  await page.goto('/');
  await expect(page.getByText('Drop a PDF on the page')).toBeVisible();
  await dropFixture(page, 'plain.pdf', { drop: false });
  await expect(page.getByText('Drop to open')).toBeVisible();
  await leaveDrag(page);
  await expect(page.getByText('Drop a PDF on the page')).toBeVisible();
});

test('dropping a non-PDF shows the error', async ({ page }) => {
  await page.goto('/');
  expect(await dropFixture(page, 'not-a-pdf.pdf')).toEqual({ dragover: true, drop: true });
  await expect(page.getByRole('alert')).toHaveText("This file isn't a PDF Leaflet can open.");
});

test('drop after an error opens the PDF', async ({ page }) => {
  await page.goto('/');
  await dropFixture(page, 'not-a-pdf.pdf');
  await expect(page.getByRole('alert')).toBeVisible();
  await dropFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('drop zone is keyboard operable', async ({ page }) => {
  await forceInputPicker(page);
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open PDF' }).focus();
  await page.keyboard.press('Enter');
  await chooser;
});

/** Presses the platform's Open shortcut; resolves whether the browser's own handling was prevented. */
async function pressOpenShortcut(page: Page): Promise<boolean> {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  // Added after the app's listener, so it runs after it and sees the final defaultPrevented.
  await page.evaluate(() => {
    window.addEventListener('keydown', (e) => {
      (window as unknown as { __openPrevented?: boolean }).__openPrevented = e.defaultPrevented;
    });
  });
  await page.keyboard.press(apple ? 'Meta+o' : 'Control+o');
  return page.evaluate(() => (window as unknown as { __openPrevented?: boolean }).__openPrevented === true);
}

test.describe('Ctrl or Cmd+O', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!!testInfo.project.use.isMobile || testInfo.project.name === 'ipad', 'no hardware shortcut on touch devices');
  });

  test('opens the picker on the landing page', async ({ page }) => {
    await forceInputPicker(page);
    await page.goto('/');
    const chooser = page.waitForEvent('filechooser');
    expect(await pressOpenShortcut(page)).toBe(true);
    await chooser;
  });

  test('does nothing while a file is opening', async ({ page }) => {
    await forceInputPicker(page);
    // Reading the dropped file never finishes, so the session stays loading.
    await page.addInitScript(() => {
      File.prototype.arrayBuffer = () => new Promise<ArrayBuffer>(() => {});
    });
    await page.goto('/');
    await dropFixture(page, 'plain.pdf');
    await expect(page.getByRole('button', { name: 'Open PDF' })).toHaveAttribute('aria-busy', 'true');
    let chose = false;
    page.on('filechooser', () => (chose = true));
    expect(await pressOpenShortcut(page)).toBe(true);
    await page.waitForTimeout(500);
    expect(chose).toBe(false);
  });

  test('opens the picker with a document open', async ({ page }) => {
    await forceInputPicker(page);
    await openFixture(page, 'plain.pdf');
    await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    expect(await pressOpenShortcut(page)).toBe(true);
    await chooser;
  });
});

test('no horizontal scroll at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeInViewport();
});

test('floating messages never cover the footer', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  const message = page.locator('.pwa-slot .message').first();
  // iOS Safari outside the Home Screen app always shows the install hint, so this is never vacuous there.
  if (testInfo.project.name === 'mobile-safari') await expect(message).toBeVisible();
  if ((await message.count()) === 0) test.skip(true, 'no floating message in this browser');
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  const slot = await page.locator('.pwa-slot').boundingBox();
  const last = await page.getByRole('link', { name: 'Made in Canada', exact: true }).boundingBox();
  expect(slot).not.toBeNull();
  expect(last).not.toBeNull();
  expect(last!.y + last!.height).toBeLessThanOrEqual(slot!.y);
});

test('the drop zone ignores clicks while a file is opening', async ({ page }) => {
  await forceInputPicker(page);
  // Reading the dropped file never finishes, so the session stays loading.
  await page.addInitScript(() => {
    File.prototype.arrayBuffer = () => new Promise<ArrayBuffer>(() => {});
  });
  await page.goto('/');
  await dropFixture(page, 'plain.pdf');
  const zone = page.getByRole('button', { name: 'Open PDF' });
  await expect(zone).toHaveAttribute('aria-busy', 'true');
  await expect(zone).toHaveAttribute('aria-disabled', 'true');
  let chose = false;
  page.on('filechooser', () => (chose = true));
  await zone.click({ force: true }); // Playwright waits for aria-disabled buttons otherwise
  await page.waitForTimeout(500);
  expect(chose).toBe(false);
});

test('a picker that fails falls back to the file input', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { showOpenFilePicker: () => Promise<never> }).showOpenFilePicker = async () => {
      throw new DOMException('Not allowed', 'SecurityError');
    };
  });
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open PDF' }).click();
  await (await chooser).setFiles('tests/fixtures/out/plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});

test('when no picker can open the landing page says so', async ({ page }) => {
  // The system picker fails, and the page has no user activation left for a file input.
  await page.addInitScript(() => {
    (window as unknown as { showOpenFilePicker: () => Promise<never> }).showOpenFilePicker = async () => {
      throw new DOMException('Not allowed', 'SecurityError');
    };
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false, hasBeenActive: true } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open PDF' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "The file picker couldn't open. Try again, or drag the file here." })).toBeVisible();
  // Dropping a file still works, and clears the message.
  await dropFixture(page, 'plain.pdf');
  await expect(page.locator('[data-page="0"][data-rendered="true"]')).toBeVisible();
});
