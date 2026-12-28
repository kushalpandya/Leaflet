// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { chooseSaveStrategy, copyName, flattenedName, unlockedName } from '../../src/files/save';

test('overwrites when a writable handle exists', () => {
  expect(chooseSaveStrategy({ hasFileHandle: true, canWriteHandle: true, canShareFiles: false, isTouchApple: false })).toBe('overwrite');
});

test('uses the share sheet on iPhone and iPad', () => {
  expect(chooseSaveStrategy({ hasFileHandle: false, canWriteHandle: false, canShareFiles: true, isTouchApple: true })).toBe('share');
});

test('downloads everywhere else', () => {
  expect(chooseSaveStrategy({ hasFileHandle: false, canWriteHandle: false, canShareFiles: true, isTouchApple: false })).toBe('download');
});

test('a handle that cannot be written is not overwritten', () => {
  expect(chooseSaveStrategy({ hasFileHandle: true, canWriteHandle: false, canShareFiles: false, isTouchApple: false })).toBe('download');
});

test('a touch Apple device without file sharing downloads', () => {
  expect(chooseSaveStrategy({ hasFileHandle: false, canWriteHandle: false, canShareFiles: false, isTouchApple: true })).toBe('download');
});

test('unlockedName adds a suffix once', () => {
  expect(unlockedName('report.pdf')).toBe('report (unlocked).pdf');
  expect(unlockedName('report (unlocked).pdf')).toBe('report (unlocked).pdf');
  expect(unlockedName('scan')).toBe('scan (unlocked).pdf');
});

test('unlockedName keeps a differently cased extension off the stem', () => {
  expect(unlockedName('REPORT.PDF')).toBe('REPORT (unlocked).pdf');
});

test('copyName adds a copy suffix once', () => {
  expect(copyName('report.pdf')).toBe('report (copy).pdf');
  expect(copyName('report (copy).pdf')).toBe('report (copy).pdf');
  expect(copyName('scan')).toBe('scan (copy).pdf');
  expect(copyName('REPORT.PDF')).toBe('REPORT (copy).pdf');
});

test('flattenedName adds a suffix once', () => {
  expect(flattenedName('report.pdf')).toBe('report (flattened).pdf');
  expect(flattenedName('report (flattened).pdf')).toBe('report (flattened).pdf');
  expect(flattenedName('scan')).toBe('scan (flattened).pdf');
  expect(flattenedName('REPORT.PDF')).toBe('REPORT (flattened).pdf');
});
