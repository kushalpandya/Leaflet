// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, test } from 'vitest';
import { chooseSaveStrategy, copyName, flattenedName, shouldPreview, unlockedName } from '../../src/files/save';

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

describe('shouldPreview', () => {
  const desktop = { pdfViewerEnabled: true, isTouchApple: false, webdriver: false, forced: undefined } as const;

  test('forced true previews whatever the browser says', () => {
    expect(shouldPreview({ pdfViewerEnabled: false, isTouchApple: true, webdriver: true, forced: true })).toBe(true);
  });

  test('forced false never previews', () => {
    expect(shouldPreview({ ...desktop, forced: false })).toBe(false);
  });

  test('a desktop browser with a PDF viewer previews', () => {
    expect(shouldPreview(desktop)).toBe(true);
  });

  test('an automated browser does not preview unless asked', () => {
    expect(shouldPreview({ ...desktop, webdriver: true })).toBe(false);
  });

  test('no viewer, an unknown viewer or a touch Apple device does not preview', () => {
    expect(shouldPreview({ ...desktop, pdfViewerEnabled: false })).toBe(false);
    expect(shouldPreview({ ...desktop, pdfViewerEnabled: undefined })).toBe(false);
    expect(shouldPreview({ ...desktop, isTouchApple: true })).toBe(false);
  });

  test('detect ignores the automation flag but not the browser', () => {
    expect(shouldPreview({ ...desktop, webdriver: true, forced: 'detect' })).toBe(true);
    expect(shouldPreview({ ...desktop, isTouchApple: true, forced: 'detect' })).toBe(false);
    expect(shouldPreview({ ...desktop, pdfViewerEnabled: false, forced: 'detect' })).toBe(false);
  });
});
