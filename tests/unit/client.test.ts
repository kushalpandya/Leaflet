// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { EngineClient, EngineError, type WorkerLike } from '../../src/engine/client';
import type { Request, Response } from '../../src/engine/protocol';
import type { RenderedPage } from '../../src/engine/types';

/** Records posted messages and lets the test reply as the worker would. */
class FakeWorker implements WorkerLike {
  posted: { message: Request; transfer: Transferable[] }[] = [];
  terminated = false;
  private listeners = new Map<string, ((event: Event) => void)[]>();

  postMessage(message: unknown, options?: Transferable[] | StructuredSerializeOptions): void {
    const transfer = Array.isArray(options) ? options : (options?.transfer ?? []);
    this.posted.push({ message: message as Request, transfer });
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    const fn = typeof listener === 'function' ? listener : (e: Event) => listener.handleEvent(e);
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(response: Response): void {
    this.emit('message', new MessageEvent('message', { data: response }));
  }

  emit(type: string, event: Event): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
}

function page(index: number): RenderedPage {
  return { index, width: 1, height: 1, scale: 1, data: new Uint8ClampedArray(4) };
}

test('matches responses to requests by id', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const first = client.render(0, 1);
  const second = client.render(1, 2);
  const [a, b] = worker.posted.map((p) => p.message);
  expect(a).toMatchObject({ op: 'render', index: 0, scale: 1 });
  expect(b).toMatchObject({ op: 'render', index: 1, scale: 2 });
  expect(a.id).not.toBe(b.id);

  worker.reply({ id: b.id, ok: true, value: page(1) });
  worker.reply({ id: a.id, ok: true, value: page(0) });
  expect((await first).index).toBe(0);
  expect((await second).index).toBe(1);
});

test('rejects with EngineError when the worker reports an error', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.save();
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'boom' });
  await expect(result).rejects.toBeInstanceOf(EngineError);
  await expect(result).rejects.toThrow('boom');
});

test('transfers byte buffers instead of copying', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const bytes = new Uint8Array([1, 2, 3]);
  const result = client.open(bytes);
  const { message, transfer } = worker.posted[0];
  expect(message).toMatchObject({ op: 'open', bytes });
  expect(transfer).toEqual([bytes.buffer]);
  worker.reply({ id: message.id, ok: true, value: { status: 'needs-password' } });
  expect(await result).toEqual({ status: 'needs-password' });
});

test('rejects all pending requests if the worker crashes', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const a = client.render(0, 1);
  const b = client.unlock('secret');
  worker.emit('error', new Event('error'));
  await expect(a).rejects.toBeInstanceOf(EngineError);
  await expect(b).rejects.toBeInstanceOf(EngineError);
  // Later requests fail too instead of hanging forever.
  await expect(client.close()).rejects.toBeInstanceOf(EngineError);
});

test('onCrash fires once when the worker dies, and alive turns false', () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const crashes: string[] = [];
  client.onCrash((message) => crashes.push(message));
  expect(client.alive).toBe(true);
  worker.emit('error', new Event('error'));
  worker.emit('messageerror', new Event('messageerror'));
  expect(crashes).toHaveLength(1);
  expect(client.alive).toBe(false);
  expect(worker.terminated).toBe(true);
});

test('onCrash registered after a crash fires straight away', () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  worker.emit('error', new Event('error'));
  let fired = 0;
  client.onCrash(() => fired++);
  expect(fired).toBe(1);
});

test('a fatal response is a crash: it rejects everything and fires onCrash', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  let fired = 0;
  client.onCrash(() => fired++);
  const a = client.open(new Uint8Array([1]));
  const b = client.render(0, 1);
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'wasm failed', fatal: true });
  await expect(a).rejects.toThrow('wasm failed');
  await expect(b).rejects.toBeInstanceOf(EngineError);
  expect(fired).toBe(1);
  expect(client.alive).toBe(false);
  await expect(client.save()).rejects.toBeInstanceOf(EngineError);
});

test('an ordinary error response is not a crash', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  let fired = 0;
  client.onCrash(() => fired++);
  const result = client.save();
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'No document is open' });
  await expect(result).rejects.toBeInstanceOf(EngineError);
  expect(fired).toBe(0);
  expect(client.alive).toBe(true);
});

test('render sends an optional pixel limit', () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  void client.render(0, 2, 6_000_000);
  void client.render(1, 2);
  expect(worker.posted[0].message).toEqual({ id: 1, op: 'render', index: 0, scale: 2, maxPixels: 6_000_000 });
  expect(worker.posted[1].message).toEqual({ id: 2, op: 'render', index: 1, scale: 2 });
});
