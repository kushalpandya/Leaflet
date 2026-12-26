// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { isOpenShortcut, shortcutLabel } from '../../src/landing/shortcut';

test('shortcutLabel picks the platform key', () => {
  expect(shortcutLabel('MacIntel')).toBe('or press ⌘O');
  expect(shortcutLabel('iPad')).toBe('or press ⌘O');
  expect(shortcutLabel('Win32')).toBe('or press Ctrl+O');
  expect(shortcutLabel('Linux x86_64')).toBe('or press Ctrl+O');
});

test('isOpenShortcut matches Cmd+O on Apple and Ctrl+O elsewhere', () => {
  const k = (o: Partial<KeyboardEvent>) => ({
    key: 'o',
    code: 'KeyO',
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...o,
  });
  expect(isOpenShortcut(k({ metaKey: true }), 'MacIntel')).toBe(true);
  expect(isOpenShortcut(k({ ctrlKey: true }), 'MacIntel')).toBe(false);
  expect(isOpenShortcut(k({ ctrlKey: true }), 'Win32')).toBe(true);
  expect(isOpenShortcut(k({ ctrlKey: true, shiftKey: true }), 'Win32')).toBe(false);
  expect(isOpenShortcut(k({ key: 'O', metaKey: true }), 'MacIntel')).toBe(true);
});

test('isOpenShortcut uses the physical O key on non-Latin layouts only', () => {
  const k = (o: Partial<KeyboardEvent>) => ({
    key: 'o',
    code: 'KeyO',
    metaKey: false,
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    ...o,
  });
  // Russian layout: the O key types щ.
  expect(isOpenShortcut(k({ key: 'щ' }), 'Win32')).toBe(true);
  expect(isOpenShortcut(k({ key: 'щ', metaKey: true, ctrlKey: false }), 'MacIntel')).toBe(true);
  // Dvorak: the O position types r, so Ctrl+R stays the browser's reload.
  expect(isOpenShortcut(k({ key: 'r' }), 'Win32')).toBe(false);
  // Latin layouts that move O elsewhere still match by key.
  expect(isOpenShortcut(k({ key: 'o', code: 'KeyS' }), 'Win32')).toBe(true);
});
