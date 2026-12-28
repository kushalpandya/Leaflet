// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { openPdf, savePdf, unlock } from '../../src/engine/document';
import { decompressed, fixture, ok, pageText } from './helpers';

const A4 = { width: 595, height: 842, rotate: 0, box: [0, 0, 595, 842] };

test('openPdf opens a plain PDF', () => {
  const { outcome } = openPdf(fixture('plain.pdf'));
  expect(outcome).toEqual({ status: 'ok', info: {
    pageCount: 2, pages: [A4, A4],
    wasEncrypted: false, restricted: false, signed: false, xfa: 'none', repaired: false, restorable: [], fields: [] } });
});
test('openPdf reports rotated page size swapped', () => {
  expect(ok(openPdf(fixture('rotated.pdf'))).pages[0]).toEqual({ width: 842, height: 595, rotate: 90, box: [0, 0, 595, 842] });
});
test('openPdf asks for a password', () => {
  expect(openPdf(fixture('user-password.pdf')).outcome).toEqual({ status: 'needs-password' });
});
test('unlock rejects a wrong password and accepts the right one', () => {
  const { doc } = openPdf(fixture('user-password.pdf'));
  expect(unlock(doc!, 'nope')).toBeNull();
  expect(unlock(doc!, 'open1')).toMatchObject({ pageCount: 2, wasEncrypted: true });
});
test('owner-restricted PDF opens and is marked restricted', () => {
  expect(ok(openPdf(fixture('owner-restricted.pdf')))).toMatchObject({ restricted: true, wasEncrypted: false });
});
test('signed PDF is detected', () => { expect(ok(openPdf(fixture('signed.pdf'))).signed).toBe(true); });
test('a certified PDF (/Perms /DocMDP) counts as signed', () => {
  expect(ok(openPdf(fixture('signed-certified.pdf'))).signed).toBe(true);
  expect(ok(openPdf(fixture('plain.pdf'))).signed).toBe(false);
});
test('a cyclic field tree opens quickly and is not signed', () => {
  const start = performance.now();
  expect(ok(openPdf(fixture('cyclic-fields.pdf'))).signed).toBe(false);
  expect(performance.now() - start).toBeLessThan(2000);
}, 10_000);
test('dynamic XFA is unsupported', () => {
  expect(openPdf(fixture('xfa-dynamic.pdf')).outcome).toEqual({ status: 'unsupported', reason: 'xfa' });
});
test('hybrid XFA opens', () => { expect(ok(openPdf(fixture('xfa-hybrid.pdf'))).xfa).toBe('hybrid'); });
test('openPdf rejects non-PDF input', () => {
  expect(openPdf(fixture('not-a-pdf.pdf')).outcome).toEqual({ status: 'unsupported', reason: 'not-pdf' });
  expect(openPdf(fixture('empty.pdf')).outcome).toEqual({ status: 'unsupported', reason: 'not-pdf' });
});
test('openPdf rejects a PDF whose page tree is broken instead of throwing', () => {
  expect(openPdf(fixture('broken-page-tree.pdf')).outcome).toEqual({ status: 'unsupported', reason: 'not-pdf' });
});
test('openPdf rejects a PDF with no pages', () => {
  expect(openPdf(fixture('no-pages.pdf')).outcome).toEqual({ status: 'unsupported', reason: 'not-pdf' });
});
test('openPdf repairs a truncated file', () => {
  expect(ok(openPdf(fixture('truncated.pdf')))).toMatchObject({ pageCount: 2, repaired: true });
});
test('saved copy of a password PDF opens without a password and keeps text', () => {
  const { doc } = openPdf(fixture('user-password.pdf')); unlock(doc!, 'open1');
  const again = openPdf(savePdf(doc!));
  expect(again.outcome.status).toBe('ok');
  expect(pageText(again.doc!, 0)).toContain('Leaflet fixture page 1');
});
test('saved copy of a restricted PDF has no restrictions', () => {
  const { doc } = openPdf(fixture('owner-restricted.pdf'));
  expect(ok(openPdf(savePdf(doc!))).restricted).toBe(false);
});
test('save drops content from earlier revisions', () => {
  const original = fixture('revised.pdf');
  // The fixture really holds two revisions, the first with the old text in the clear.
  const before = Buffer.from(original).toString('latin1');
  expect(before).toContain('OLD SECRET');
  expect(before.split('%%EOF').length - 1).toBe(2);
  const { doc } = openPdf(original);
  const raw = decompressed(savePdf(doc!)); // reopen + saveToBuffer('decompress'), as latin1 string
  expect(raw).not.toContain('OLD SECRET');
  expect(raw).toContain('NEW TEXT');
  expect(raw.split('%%EOF').length - 1).toBe(1);
});
