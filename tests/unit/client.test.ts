// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EngineClient, EngineError, type WorkerLike } from '../../src/engine/client';
import type { Request, Response } from '../../src/engine/protocol';
import type { ImageObject, RenderedPage, TextObject } from '../../src/engine/types';
import { FONT_MENU, fontFileUrl, fontKey } from '../../src/text/fonts';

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

test('restore posts the pages to take the earlier drawing out of', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.restore([0, 2]);
  expect(worker.posted[0].message).toMatchObject({ op: 'restore', pages: [0, 2] });
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: undefined });
  await expect(result).resolves.toBeUndefined();
});

test('pageRules posts the page and unwraps the rules', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.pageRules(2);
  expect(worker.posted[0].message).toMatchObject({ op: 'rules', index: 2 });
  const rules = [{ x0: 10, x1: 100, baseline: 50 }];
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: { rules } });
  await expect(result).resolves.toEqual(rules);
});

test('pageRuns posts the page and unwraps the runs', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.pageRuns(4);
  expect(worker.posted[0].message).toMatchObject({ op: 'runs', index: 4 });
  const runs = { runs: [], fonts: {} };
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: { runs } });
  await expect(result).resolves.toEqual(runs);
});

test('glyphOutlines posts the font and glyph ids and unwraps the paths', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.glyphOutlines('a'.repeat(32), [3, 7]);
  expect(worker.posted[0].message).toMatchObject({ op: 'glyphs', font: 'a'.repeat(32), gids: [3, 7] });
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: { outlines: { 3: 'M0 0Z', 7: '' } } });
  await expect(result).resolves.toEqual({ 3: 'M0 0Z', 7: '' });
});

test('glyphOutlines rejects with the engine`s error for an unknown font', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.glyphOutlines('b'.repeat(32), [1]);
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'missing-font:' + 'b'.repeat(32) });
  await expect(result).rejects.toThrow('missing-font:');
});

test('pageText posts the page and unwraps the text', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.pageText(3);
  expect(worker.posted[0].message).toMatchObject({ op: 'text', index: 3 });
  const text = { lines: [{ chars: ['a'], quads: [0, 0, 1, 0, 0, 1, 1, 1] }] };
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: { text } });
  await expect(result).resolves.toEqual(text);
});

test('pageText rejects when the worker reports an error', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.pageText(0);
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: 'No document is open' });
  await expect(result).rejects.toBeInstanceOf(EngineError);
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

test('render sends showFields only when asked', () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  void client.render(0, 2, undefined, true);
  void client.render(1, 2, 6_000_000, true);
  void client.render(2, 2, undefined, false);
  expect(worker.posted[0].message).toEqual({ id: 1, op: 'render', index: 0, scale: 2, showFields: true });
  expect(worker.posted[1].message).toEqual({ id: 2, op: 'render', index: 1, scale: 2, maxPixels: 6_000_000, showFields: true });
  expect(worker.posted[2].message).toEqual({ id: 3, op: 'render', index: 2, scale: 2 });
});

const textBox: TextObject = {
  id: 'b1', type: 'text', page: 0, x: 72, y: 72, width: null, text: 'Hi',
  style: { font: FONT_MENU[0].id, bold: false, italic: false, size: 12, align: 'left', underline: false }, color: '#000000',
};

test('save sends the font files its objects need once, before the save', async () => {
  const worker = new FakeWorker();
  const fetched: string[] = [];
  const client = new EngineClient(worker, async (url) => {
    fetched.push(url);
    return new Uint8Array([7]);
  });
  const first = client.save([textBox]);
  await new Promise((r) => setTimeout(r, 0));
  const key = fontKey(FONT_MENU[0].id, { bold: false, italic: false });
  expect(fetched).toEqual([fontFileUrl(FONT_MENU[0].id, { bold: false, italic: false })]);
  const fonts = worker.posted[0];
  expect(fonts.message).toMatchObject({ op: 'fonts', files: { [key]: new Uint8Array([7]) } });
  expect(fonts.transfer).toHaveLength(1);
  worker.reply({ id: fonts.message.id, ok: true, value: undefined });
  await new Promise((r) => setTimeout(r, 0));
  expect(worker.posted[1].message).toMatchObject({ op: 'save', objects: [textBox] });
  worker.reply({ id: worker.posted[1].message.id, ok: true, value: { bytes: new Uint8Array([1]), preview: null } });
  await first;

  void client.save([textBox]);
  await new Promise((r) => setTimeout(r, 0));
  expect(worker.posted[2].message).toMatchObject({ op: 'save' });
  expect(fetched).toHaveLength(1);
});

test('a save waits for fonts another save is still loading', async () => {
  const worker = new FakeWorker();
  let release!: (bytes: Uint8Array) => void;
  let fetches = 0;
  const client = new EngineClient(worker, () => {
    fetches++;
    return new Promise((resolve) => (release = resolve));
  });
  void client.save([textBox]);
  void client.save([textBox]);
  await new Promise((r) => setTimeout(r, 0));
  // Neither save goes out before the font has reached the worker.
  expect(worker.posted).toHaveLength(0);
  release(new Uint8Array([7]));
  await new Promise((r) => setTimeout(r, 0));
  expect(worker.posted.map((p) => p.message.op)).toEqual(['fonts']);
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: undefined });
  await new Promise((r) => setTimeout(r, 0));
  expect(worker.posted.map((p) => p.message.op)).toEqual(['fonts', 'save', 'save']);
  expect(fetches).toBe(1);
});

test('a font that fails to load is fetched again on the next save', async () => {
  const worker = new FakeWorker();
  let calls = 0;
  const client = new EngineClient(worker, async () => {
    calls++;
    throw new Error('offline');
  });
  await expect(client.save([textBox])).rejects.toBeInstanceOf(EngineError);
  await expect(client.save([textBox])).rejects.toThrow('offline');
  expect(calls).toBe(2);
  expect(worker.posted).toHaveLength(0);
});

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
function picture(image: string, id = 'p'): ImageObject {
  return { id, type: 'image', page: 0, x: 0, y: 0, width: 50, height: 20, rotation: 0, image, signature: false };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('save sends each image once', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const asked: string[] = [];
  const bytes = async (hash: string) => {
    asked.push(hash);
    return new Uint8Array([hash === HASH_A ? 1 : 2]);
  };
  const first = client.save([picture(HASH_A, 'one'), picture(HASH_A, 'two')], bytes);
  await tick();
  expect(asked).toEqual([HASH_A]);
  const images = worker.posted[0];
  expect(images.message).toMatchObject({ op: 'images', files: { [HASH_A]: new Uint8Array([1]) } });
  expect(images.transfer).toHaveLength(1);
  worker.reply({ id: images.message.id, ok: true, value: undefined });
  await tick();
  expect(worker.posted[1].message).toMatchObject({ op: 'save' });
  worker.reply({ id: worker.posted[1].message.id, ok: true, value: { bytes: new Uint8Array([1]), preview: null } });
  await first;

  // A second save needing that hash and a new one sends only the new one.
  void client.save([picture(HASH_A), picture(HASH_B, 'q')], bytes);
  await tick();
  expect(asked).toEqual([HASH_A, HASH_B]);
  expect(worker.posted.map((p) => p.message.op)).toEqual(['images', 'save', 'images']);
  expect(worker.posted[2].message).toMatchObject({ op: 'images', files: { [HASH_B]: new Uint8Array([2]) } });
});

test('a save waits for an image another save is still loading', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  let release!: (bytes: Uint8Array) => void;
  let reads = 0;
  const bytes = () => {
    reads++;
    return new Promise<Uint8Array>((resolve) => (release = resolve));
  };
  void client.save([picture(HASH_A)], bytes);
  void client.save([picture(HASH_A)], bytes);
  await tick();
  expect(worker.posted).toHaveLength(0);
  release(new Uint8Array([1]));
  await tick();
  expect(worker.posted.map((p) => p.message.op)).toEqual(['images']);
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: undefined });
  await tick();
  expect(worker.posted.map((p) => p.message.op)).toEqual(['images', 'save', 'save']);
  expect(reads).toBe(1);
});

test('an image whose bytes are missing rejects with its code and does not save', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.save([picture(HASH_A)], async () => null);
  await expect(result).rejects.toMatchObject({ name: 'EngineError', code: 'missing-image' });
  expect(worker.posted).toHaveLength(0);
  // Asked for again by the next save, which can succeed once the bytes exist.
  let found = false;
  const again = client.save([picture(HASH_A)], async () => (found ? new Uint8Array([1]) : null));
  await expect(again).rejects.toMatchObject({ code: 'missing-image' });
  found = true;
  void client.save([picture(HASH_A)], async () => new Uint8Array([1]));
  await tick();
  expect(worker.posted.map((p) => p.message.op)).toEqual(['images']);
});

test('a save the worker fails for a missing image has the same code', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const result = client.render(0, 1);
  worker.reply({ id: worker.posted[0].message.id, ok: false, error: `missing-image:${HASH_A}` });
  await expect(result).rejects.toMatchObject({ code: 'missing-image' });
});

test('an imageBytes that throws rejects the save, and is asked again next time', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const broken = () => {
    throw new Error('storage is gone');
  };
  await expect(client.save([picture(HASH_A)], broken)).rejects.toMatchObject({ name: 'EngineError', message: 'storage is gone' });
  expect(worker.posted).toHaveLength(0);
  void client.save([picture(HASH_A)], async () => new Uint8Array([1]));
  await tick();
  expect(worker.posted.map((p) => p.message.op)).toEqual(['images']);
});

test('the caller keeps the bytes it handed over', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const cached = new Uint8Array([1, 2, 3]);
  void client.save([picture(HASH_A)], async () => cached);
  await tick();
  const sent = worker.posted[0];
  // A copy goes to the worker, so transferring it leaves the caller's cache alone.
  const files = (sent.message as Extract<Request, { op: 'images' }>).files;
  expect(files[HASH_A]).toEqual(cached);
  expect(files[HASH_A].buffer).not.toBe(cached.buffer);
  expect(sent.transfer).toEqual([files[HASH_A].buffer]);
});

test('opening or closing a document makes the next save send its images again', async () => {
  for (const forget of ['open', 'close'] as const) {
    const worker = new FakeWorker();
    const client = new EngineClient(worker);
    let reads = 0;
    const bytes = async () => {
      reads++;
      return new Uint8Array([1]);
    };
    void client.save([picture(HASH_A)], bytes);
    await tick();
    worker.reply({ id: worker.posted[0].message.id, ok: true, value: undefined });
    await tick();
    expect(reads).toBe(1);
    void (forget === 'open' ? client.open(new Uint8Array([1])) : client.close());
    void client.save([picture(HASH_A)], bytes);
    await tick();
    expect(reads, forget).toBe(2);
    expect(worker.posted.map((p) => p.message.op).filter((op) => op === 'images')).toHaveLength(2);
  }
});

test('save sends form values and the flatten flag, and sends neither when not given', () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const fields = [{ id: 'field:a', type: 'field' as const, name: 'a', value: 'x' }];
  void client.save([], async () => null, { fields, flatten: true });
  void client.save([]);
  expect(worker.posted[0].message).toMatchObject({ op: 'save', objects: [], fields, flatten: true });
  expect(worker.posted[1].message).toEqual({ id: worker.posted[1].message.id, op: 'save', objects: [] });
});

test('save resolves the bytes; saveWithPreview also the preview, and sends the size only when asked', async () => {
  const worker = new FakeWorker();
  const client = new EngineClient(worker);
  const plain = client.save([]);
  const bytes = new Uint8Array([9, 8]);
  const preview = page(0);
  worker.reply({ id: worker.posted[0].message.id, ok: true, value: { bytes, preview } });
  expect(await plain).toBe(bytes);
  expect(worker.posted[0].message).not.toHaveProperty('preview');

  const both = client.saveWithPreview([], async () => null, { preview: 160 });
  expect(worker.posted[1].message).toMatchObject({ op: 'save', objects: [], preview: 160 });
  worker.reply({ id: worker.posted[1].message.id, ok: true, value: { bytes, preview } });
  expect(await both).toEqual({ bytes, preview });
});

describe('stall watch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A client that reports every change of its stalled state. */
  function watched(options?: ConstructorParameters<typeof EngineClient>[2]) {
    const worker = new FakeWorker();
    const client = new EngineClient(worker, undefined, options);
    const changes: boolean[] = [];
    client.onStall((stalled) => changes.push(stalled));
    return { worker, client, changes };
  }

  test('stalls after stallMs of silence while a request is waiting', () => {
    const { client, changes } = watched({ stallMs: () => 1000 });
    void client.render(0, 1).catch(() => {});
    vi.advanceTimersByTime(999);
    expect(client.stalled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(client.stalled).toBe(true);
    expect(changes).toEqual([true]);
  });

  test('is not stalled while idle, however long', () => {
    const { client, changes } = watched({ stallMs: () => 1000 });
    vi.advanceTimersByTime(60_000);
    expect(client.stalled).toBe(false);
    expect(changes).toEqual([]);
  });

  test('a response clears the stall and the clock restarts for what still waits', async () => {
    const { worker, client, changes } = watched({ stallMs: () => 1000 });
    const first = client.render(0, 1);
    void client.render(1, 1).catch(() => {});
    vi.advanceTimersByTime(1000);
    expect(client.stalled).toBe(true);
    worker.reply({ id: worker.posted[0].message.id, ok: true, value: page(0) });
    await first;
    expect(client.stalled).toBe(false);
    // The second request still waits: silence from the response on counts again.
    vi.advanceTimersByTime(999);
    expect(client.stalled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(client.stalled).toBe(true);
    expect(changes).toEqual([true, false, true]);
  });

  test('a response before the threshold keeps it from stalling, and idle afterwards never stalls', async () => {
    const { worker, client, changes } = watched({ stallMs: () => 1000 });
    const result = client.render(0, 1);
    vi.advanceTimersByTime(900);
    worker.reply({ id: worker.posted[0].message.id, ok: true, value: page(0) });
    await result;
    vi.advanceTimersByTime(60_000);
    expect(client.stalled).toBe(false);
    expect(changes).toEqual([]);
  });

  test('a request sent while others wait does not restart the clock', () => {
    const { client } = watched({ stallMs: () => 1000 });
    void client.render(0, 1).catch(() => {});
    vi.advanceTimersByTime(600);
    void client.render(1, 1).catch(() => {});
    vi.advanceTimersByTime(400);
    expect(client.stalled).toBe(true);
  });

  test('the threshold scales with the size of the open document', () => {
    const sizes: number[] = [];
    const { client } = watched({
      stallMs: (bytes) => {
        sizes.push(bytes);
        return 1000 + bytes;
      },
    });
    void client.open(new Uint8Array(5000)).catch(() => {});
    vi.advanceTimersByTime(5999);
    expect(client.stalled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(client.stalled).toBe(true);
    expect(sizes).toContain(5000);
  });

  test('the default threshold is 20 seconds plus 4 per megabyte', () => {
    const { client } = watched();
    void client.open(new Uint8Array(10 * 1024 * 1024)).catch(() => {});
    vi.advanceTimersByTime(60_000 - 1);
    expect(client.stalled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(client.stalled).toBe(true);
    const fresh = watched();
    void fresh.client.render(0, 1).catch(() => {});
    vi.advanceTimersByTime(19_999);
    expect(fresh.client.stalled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(fresh.client.stalled).toBe(true);
  });

  test('stop terminates the worker, rejects everything waiting and ends the watch', async () => {
    const { worker, client, changes } = watched({ stallMs: () => 1000 });
    const crashes: string[] = [];
    client.onCrash((m) => crashes.push(m));
    const waiting = client.render(0, 1);
    vi.advanceTimersByTime(1000);
    expect(client.stalled).toBe(true);
    client.stop('restarted');
    await expect(waiting).rejects.toThrow('restarted');
    expect(worker.terminated).toBe(true);
    expect(client.alive).toBe(false);
    expect(client.stalled).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(crashes).toEqual(['restarted']);
    await expect(client.render(1, 1)).rejects.toBeInstanceOf(EngineError);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a crash while waiting clears the timer', async () => {
    const { worker, client } = watched({ stallMs: () => 1000 });
    const waiting = client.render(0, 1);
    worker.emit('error', new Event('error'));
    await expect(waiting).rejects.toBeInstanceOf(EngineError);
    expect(vi.getTimerCount()).toBe(0);
    expect(client.stalled).toBe(false);
  });

  test('simulateStall holds until a request sent afterwards is answered', async () => {
    const { worker, client, changes } = watched({ stallMs: () => 1000 });
    const before = client.render(0, 1);
    client.simulateStall();
    expect(client.stalled).toBe(true);
    // A reply to something asked before doesn't clear a simulated stall.
    worker.reply({ id: worker.posted[0].message.id, ok: true, value: page(0) });
    await before;
    expect(client.stalled).toBe(true);
    const after = client.render(1, 1);
    worker.reply({ id: worker.posted[1].message.id, ok: true, value: page(1) });
    await after;
    expect(client.stalled).toBe(false);
    expect(changes).toEqual([true, false]);
  });
});
