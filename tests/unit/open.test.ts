// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { isPdfFile } from '../../src/files/open';

test('isPdfFile trusts the type or the .pdf name', () => {
  expect(isPdfFile({ name: 'report.pdf', type: '' })).toBe(true);
  expect(isPdfFile({ name: 'REPORT.PDF', type: '' })).toBe(true);
  expect(isPdfFile({ name: 'download', type: 'application/pdf' })).toBe(true);
  expect(isPdfFile({ name: 'photo.png', type: 'image/png' })).toBe(false);
  expect(isPdfFile({ name: 'notes.pdf.txt', type: 'text/plain' })).toBe(false);
});
