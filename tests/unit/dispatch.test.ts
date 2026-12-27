// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { createDispatcher } from '../../src/engine/dispatch';
import type { Response } from '../../src/engine/protocol';
import type { DocInfo, OpenOutcome, RenderedPage } from '../../src/engine/types';
import { fixture } from './helpers';

function value<T>(r: { response: Response }): T {
  if (!r.response.ok) throw new Error(r.response.error);
  return r.response.value as T;
}

test('opens, renders and saves, transferring result buffers', () => {
  const handle = createDispatcher();
  const opened = handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  expect(opened.response.id).toBe(1);
  expect(value<OpenOutcome>(opened).status).toBe('ok');

  const rendered = handle({ id: 2, op: 'render', index: 0, scale: 0.5 });
  const page = value<RenderedPage>(rendered);
  expect(page.index).toBe(0);
  expect(rendered.transfer).toEqual([page.data.buffer]);

  const saved = handle({ id: 3, op: 'save', objects: [] });
  const bytes = value<Uint8Array>(saved);
  expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe('%PDF-');
  expect(saved.transfer).toEqual([bytes.buffer]);
});

test('keeps a password-protected document open for unlock and allows retries', () => {
  const handle = createDispatcher();
  expect(value<OpenOutcome>(handle({ id: 1, op: 'open', bytes: fixture('user-password.pdf') }))).toEqual({
    status: 'needs-password',
  });
  expect(value<DocInfo | null>(handle({ id: 2, op: 'unlock', password: 'nope' }))).toBeNull();
  const info = value<DocInfo | null>(handle({ id: 3, op: 'unlock', password: 'open1' }));
  expect(info?.wasEncrypted).toBe(true);
});

test('hands out a copy of the unlocked original, which opens without a password', async () => {
  const { openPdf } = await import('../../src/engine/document');
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('user-password.pdf') });
  handle({ id: 2, op: 'unlock', password: 'open1' });
  const got = handle({ id: 3, op: 'original' });
  const bytes = value<Uint8Array>(got);
  expect(got.transfer).toEqual([bytes.buffer]);
  const reopened = openPdf(bytes);
  expect(reopened.outcome.status).toBe('ok');
  reopened.doc?.destroy();
  // A copy: the dispatcher still saves from its own.
  expect(handle({ id: 4, op: 'save', objects: [] }).response.ok).toBe(true);
  expect(handle({ id: 5, op: 'original' }).response.ok).toBe(true);
});

test('has no original to hand out without a document', () => {
  const handle = createDispatcher();
  expect(handle({ id: 1, op: 'original' }).response.ok).toBe(false);
});

test('turns failures into error responses instead of throwing', () => {
  const handle = createDispatcher();
  const noDoc = handle({ id: 1, op: 'render', index: 0, scale: 1 });
  expect(noDoc.response).toMatchObject({ id: 1, ok: false });

  handle({ id: 2, op: 'open', bytes: fixture('plain.pdf') });
  const badPage = handle({ id: 3, op: 'render', index: 99, scale: 1 });
  expect(badPage.response).toMatchObject({ id: 3, ok: false });
  if (!badPage.response.ok) expect(badPage.response.error.length).toBeGreaterThan(0);
});

test('close and unsupported open leave no document', () => {
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  expect(handle({ id: 2, op: 'close' }).response).toEqual({ id: 2, ok: true, value: undefined });
  expect(handle({ id: 3, op: 'save', objects: [] }).response.ok).toBe(false);

  handle({ id: 4, op: 'open', bytes: fixture('plain.pdf') });
  const bad = handle({ id: 5, op: 'open', bytes: fixture('not-a-pdf.pdf') });
  expect(value<OpenOutcome>(bad).status).toBe('unsupported');
  expect(handle({ id: 6, op: 'render', index: 0, scale: 1 }).response.ok).toBe(false);
});

test('passes a render request pixel limit to the renderer', () => {
  const handle = createDispatcher();
  handle({ id: 1, op: 'open', bytes: fixture('plain.pdf') });
  const page = value<RenderedPage>(handle({ id: 2, op: 'render', index: 0, scale: 4, maxPixels: 500_000 }));
  expect(page.width * page.height).toBeLessThanOrEqual(500_000);
});
