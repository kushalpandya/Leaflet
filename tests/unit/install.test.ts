// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { shouldShowInstallHint, type InstallEnv } from '../../src/app/install';

const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const CHROME_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1';

const base: InstallEnv = { isTouchApple: true, standalone: false, userAgent: SAFARI_IPHONE, dismissed: false };

test('shows the hint in iOS Safari outside the Home Screen app', () => {
  expect(shouldShowInstallHint(base)).toBe(true);
});

test('hides the hint once installed, dismissed, off iOS, or in another iOS browser', () => {
  expect(shouldShowInstallHint({ ...base, standalone: true })).toBe(false);
  expect(shouldShowInstallHint({ ...base, dismissed: true })).toBe(false);
  expect(shouldShowInstallHint({ ...base, isTouchApple: false, standalone: undefined })).toBe(false);
  expect(shouldShowInstallHint({ ...base, userAgent: CHROME_IPHONE })).toBe(false);
});
