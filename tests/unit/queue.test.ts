// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Font, PDFDocument } from 'mupdf';
import { createDispatcher, type Handled } from '../../src/engine/dispatch';
import type { Request, Response } from '../../src/engine/protocol';
import { createQueue, type Engine } from '../../src/engine/queue';
import { openPdf } from '../../src/engine/document';
import { SCAN_PAGES, TextFonts, pageRuns, prepareRuns } from '../../src/engine/runs';
import type { PageRuns } from '../../src/engine/types';
import { fixture } from './helpers';

const render = (id: number, index = 0): Request => ({ id, op: 'render', index, scale: 0.2 });
const runs = (id: number, index = 0): Request => ({ id, op: 'runs', index });

type Sent = { response: Response; transfer: Transferable[] };

/** A fake engine: `steps` maps a request id to how many steps its preparation takes; `log` records the work done, in order. */
function fake(steps: Record<number, number> = {}, log: string[] = []) {
  const engine = ((request: Request): Handled => {
    log.push(`handle ${request.id}`);
    if (request.id === 99) throw new Error('boom');
    return { response: { id: request.id, ok: true, value: request.op }, transfer: [] };
  }) as Engine;
  engine.prepare = (request) => {
    const total = steps[request.id];
    if (total === undefined) return null;
    if (total < 0) throw new Error('cannot prepare');
    let n = 0;
    return () => {
      n++;
      log.push(`step ${request.id}.${n}`);
      if (n === 2 && steps[request.id] === 1000) throw new Error('step failed');
      return n >= total;
    };
  };
  return { engine, log };
}

/** A queue over `engine`; `tick` resolves on the next macrotask, as the worker's message channel does. */
function setup(engine: Engine | Promise<Engine>, post?: (r: Response, t: Transferable[]) => void) {
  const sent: Sent[] = [];
  const enqueue = createQueue({
    load: Promise.resolve(engine),
    post: post ?? ((response, transfer) => void sent.push({ response, transfer })),
    tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
  });
  const ids = () => sent.map((s) => s.response.id);
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30));
  return { enqueue, sent, ids, settle };
}

describe('the request queue', () => {
  it('answers requests that have no preparation strictly in order', async () => {
    const { engine, log } = fake();
    const { enqueue, ids, settle } = setup(engine);
    for (const id of [1, 2, 3, 4]) enqueue(id % 2 ? render(id) : { id, op: 'close' });
    await settle();
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(log).toEqual(['handle 1', 'handle 2', 'handle 3', 'handle 4']);
  });

  it('answers renders directly behind a preparing request between its steps', async () => {
    const { engine, log } = fake({ 1: 3 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    enqueue(render(2));
    enqueue(render(3));
    await settle();
    // Both renders were waiting, so they go after the first step; the request itself is answered last.
    expect(log).toEqual(['step 1.1', 'handle 2', 'handle 3', 'step 1.2', 'step 1.3', 'handle 1']);
    expect(ids()).toEqual([2, 3, 1]);
  });

  it('answers a render that arrives while the request is preparing at the next turn', async () => {
    const { engine, log } = fake({ 1: 4 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    enqueue(render(2));
    await settle();
    expect(log.indexOf('handle 2')).toBeLessThan(log.indexOf('handle 1'));
    expect(log.indexOf('handle 2')).toBeLessThan(log.indexOf('step 1.4'));
    expect(ids()).toEqual([2, 1]);
  });

  it('keeps a render waiting behind any other request in order', async () => {
    const { engine, log } = fake({ 1: 2 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    enqueue({ id: 2, op: 'rules', index: 0 });
    enqueue(render(3));
    enqueue(render(4));
    await settle();
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(log).toEqual(['step 1.1', 'step 1.2', 'handle 1', 'handle 2', 'handle 3', 'handle 4']);
  });

  it('only lets renders overtake: a request behind a preparing one is never answered first', async () => {
    const { engine } = fake({ 1: 3 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    enqueue({ id: 2, op: 'glyphs', font: 'f', gids: [] });
    enqueue({ id: 3, op: 'close' });
    await settle();
    expect(ids()).toEqual([1, 2, 3]);
  });

  it('runs a second preparing request after the first, each with its own steps', async () => {
    const { engine, log } = fake({ 1: 2, 2: 2 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    enqueue(runs(2));
    await settle();
    expect(log).toEqual(['step 1.1', 'step 1.2', 'handle 1', 'step 2.1', 'step 2.2', 'handle 2']);
    expect(ids()).toEqual([1, 2]);
  });

  it('answers a request whose preparation throws, and one whose step throws', async () => {
    const { engine, log } = fake({ 1: -1, 2: 1000 });
    const { enqueue, ids, settle } = setup(engine);
    enqueue(runs(1));
    enqueue(runs(2));
    enqueue(render(3));
    await settle();
    // The failing step ends the preparation; the request still runs and the render behind it still answers.
    // 1's preparation fails, so it runs at once; the render overtakes 2 after its first step, whose second step then throws.
    expect(ids()).toEqual([1, 3, 2]);
    expect(log).toEqual(['handle 1', 'step 2.1', 'handle 3', 'step 2.2', 'handle 2']);
  });

  it('fails only the request whose reply fails', async () => {
    const { engine } = fake({ 1: 2 });
    const sent: Sent[] = [];
    const { enqueue, settle } = setup(engine, (response, transfer) => {
      // The reply to request 2 can't be cloned; its error reply can.
      if (response.id === 2 && response.ok) throw new Error('DataCloneError');
      sent.push({ response, transfer });
    });
    enqueue(runs(1));
    enqueue(render(2));
    enqueue(render(3));
    enqueue({ id: 4, op: 'close' });
    await settle();
    expect(sent.map((s) => [s.response.id, s.response.ok])).toEqual([[2, false], [3, true], [1, true], [4, true]]);
    const failed = sent[0].response;
    expect(failed.ok === false && failed.error).toBe('DataCloneError');
  });

  it('survives a handler that throws and an error reply that cannot be sent', async () => {
    const { engine } = fake();
    const sent: Sent[] = [];
    const { enqueue, settle } = setup(engine, (response, transfer) => {
      if (response.id === 99) throw new Error('nothing can be sent');
      sent.push({ response, transfer });
    });
    enqueue(render(99));
    enqueue(render(5));
    await settle();
    expect(sent.map((s) => s.response.id)).toEqual([5]);
  });

  it('answers every request fatal when the engine never loads', async () => {
    const sent: Sent[] = [];
    const enqueue = createQueue({
      load: Promise.reject(new Error('no wasm')),
      post: (response, transfer) => void sent.push({ response, transfer }),
      tick: () => Promise.resolve(),
    });
    enqueue(render(1));
    enqueue(runs(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.map((s) => s.response)).toEqual([
      { id: 1, ok: false, error: 'no wasm', fatal: true },
      { id: 2, ok: false, error: 'no wasm', fatal: true },
    ]);
  });
});

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));

/** A 320 page document with text in two embedded copies of one font, an embedded Tinos and Helvetica, a different mix on each page. */
function bigDocument(pages = 320): Uint8Array {
  const doc = new PDFDocument();
  const file = (family: string) => readFileSync(`${PUBLIC}fonts/${family}/regular.ttf`);
  const arimo = file('arimo');
  const fonts = {
    A: new Font('Arimo-Regular', arimo),
    B: new Font('Arimo-Regular', Uint8Array.from([...arimo, 0, 0, 0, 0])),
    T: new Font('Tinos', file('tinos')),
    H: new Font('Helvetica'),
  };
  const resources = doc.addObject({ Font: { A: doc.addFont(fonts.A), B: doc.addFont(fonts.B), T: doc.addSimpleFont(fonts.T), H: doc.addSimpleFont(fonts.H) } });
  const hex = (font: Font, text: string) => `<${[...text].map((c) => font.encodeCharacter(c).toString(16).padStart(4, '0')).join('')}>`;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let n = 0; n < pages; n++) {
    const word = (k: number) => alphabet.slice((n + k) % 20, ((n + k) % 20) + 12);
    // Enough lines per page that scanning all of them takes a good fraction of a second.
    const lines: string[] = [];
    for (let row = 0; row < 40; row++) {
      const y = 800 - row * 18;
      lines.push(
        `BT /${(n + row) % 2 ? 'A' : 'B'} 12 Tf 40 ${y} Td ${hex((n + row) % 2 ? fonts.A : fonts.B, word(row))} Tj ET`,
        `BT /${(n + row) % 3 ? 'A' : 'B'} 14 Tf 300 ${y} Td ${hex((n + row) % 3 ? fonts.A : fonts.B, word(row + 3))} Tj ET`,
        `BT /T 12 Tf 40 ${y - 8} Td (${word(row + 5)} ${n}) Tj ET`,
        `BT /H 12 Tf 300 ${y - 8} Td (Page ${n + 1} ${word(row + 7)}) Tj ET`,
      );
    }
    const content = lines.join('\n');
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, resources, content));
  }
  const bytes = doc.saveToBuffer('compress').asUint8Array().slice();
  doc.destroy();
  for (const f of Object.values(fonts)) f.destroy();
  return bytes;
}

const valueOf = <T,>(h: Handled): T => {
  if (!h.response.ok) throw new Error(h.response.error);
  return h.response.value as T;
};

describe('with the real dispatcher', () => {
  const big = bigDocument();

  const opened = (bytes: Uint8Array) => {
    const handle = createDispatcher();
    expect(valueOf<{ status: string }>(handle({ id: 1, op: 'open', bytes })).status).toBe('ok');
    return handle;
  };

  /** Runs the preparation to its end the way the queue does, then the request. */
  function prepared(bytes: Uint8Array, index: number, slices = 0): PageRuns {
    const handle = opened(bytes);
    const request: Request = { id: 2, op: 'runs', index };
    const step = handle.prepare(request);
    expect(step).not.toBeNull();
    let calls = 0;
    while (!step!()) calls++;
    expect(calls).toBeGreaterThanOrEqual(slices);
    // Nothing left to prepare once it is done.
    expect(handle.prepare(request)).toBeNull();
    const result = valueOf<{ runs: PageRuns }>(handle(request)).runs;
    handle({ id: 3, op: 'close' });
    return result;
  }

  function direct(bytes: Uint8Array, index: number): PageRuns {
    const handle = opened(bytes);
    const result = valueOf<{ runs: PageRuns }>(handle({ id: 2, op: 'runs', index })).runs;
    handle({ id: 3, op: 'close' });
    return result;
  }

  it('gives the same runs with and without the prepared scan on edit.pdf', () => {
    const bytes = fixture('edit.pdf');
    for (const index of [0, 1]) {
      const a = direct(bytes, index);
      expect(a.runs.length).toBeGreaterThan(0);
      expect(prepared(bytes, index)).toEqual(a);
    }
  });

  it('gives the same runs with and without the prepared scan on a 320 page document, picking a middle page', () => {
    for (const index of [150, 0, 319]) {
      const a = direct(big, index);
      expect(a.runs.length).toBeGreaterThan(0);
      expect(prepared(big, index, 1)).toEqual(a);
    }
  }, 60000);

  it('maps pages in the order pageRuns does, one page per step when the budget is spent', () => {
    const open = (bytes: Uint8Array) => {
      const result = openPdf(bytes);
      if (!result.doc) throw new Error('no document');
      return result.doc;
    };
    const plain = open(big);
    const a = new TextFonts(plain);
    pageRuns(plain, 150, a);
    const doc = open(big);
    const b = new TextFonts(doc);
    // A budget of nothing: every step reads exactly one page.
    const step = prepareRuns(b, doc, 150, 0)!;
    const sizes: number[] = [];
    do sizes.push(b.mapped.size);
    while (!step());
    expect(sizes.slice(0, 4)).toEqual([0, 1, 2, 3]);
    expect(sizes.length).toBe(SCAN_PAGES + 1);
    expect(b.othersMapped).toBe(true);
    expect([...b.mapped]).toEqual([...a.mapped]);
    expect([...b.mapped].slice(0, 3)).toEqual([150, 0, 1]);
    expect([...b.programs.keys()]).toEqual([...a.programs.keys()]);
    a.destroy();
    b.destroy();
    plain.destroy();
    doc.destroy();
  }, 60000);

  it('stops without mapping the other pages when the picked page cannot be read', () => {
    const result = openPdf(big);
    const doc = result.doc!;
    const fonts = new TextFonts(doc);
    const step = prepareRuns(fonts, doc, 5000)!;
    expect(step()).toBe(true);
    expect(fonts.mapped.size).toBe(0);
    expect(fonts.othersMapped).toBe(false);
    fonts.destroy();
    doc.destroy();
  });

  it('prepares nothing for other requests, a missing document or a finished scan', () => {
    const handle = createDispatcher();
    expect(handle.prepare({ id: 1, op: 'runs', index: 0 })).toBeNull();
    const open = opened(fixture('edit.pdf'));
    expect(open.prepare({ id: 2, op: 'render', index: 0, scale: 1 })).toBeNull();
    valueOf(open({ id: 3, op: 'runs', index: 0 }));
    expect(open.prepare({ id: 4, op: 'runs', index: 1 })).toBeNull();
  });

  it('lets a render overtake the scan: it answers before the runs, which equal the unchunked result', async () => {
    const handle = opened(big);
    const sent: Sent[] = [];
    const enqueue = createQueue({
      load: Promise.resolve(handle),
      post: (response, transfer) => void sent.push({ response, transfer }),
      tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    enqueue(runs(10, 150));
    enqueue(render(11, 150));
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (sent.length >= 2) {
          clearInterval(timer);
          resolve();
        }
      }, 5);
    });
    expect(sent.map((s) => s.response.id)).toEqual([11, 10]);
    const answered = sent[1].response;
    if (!answered.ok) throw new Error(answered.error);
    expect((answered.value as { runs: PageRuns }).runs).toEqual(direct(big, 150));
  }, 60000);

  // Not an assertion on time: prints how long the first render waits behind the first runs request, in strict
  // order (what the worker did before) and with the queue.
  it('measures the first render latency behind the first runs request', async () => {
    const strict = opened(big);
    const t0 = performance.now();
    strict(runs(10, 150));
    strict(render(11, 150));
    const before = performance.now() - t0;

    const handle = opened(big);
    const t1 = performance.now();
    let after = 0;
    let done: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => (done = resolve));
    const enqueue = createQueue({
      load: Promise.resolve(handle),
      post: (response) => {
        if (response.id === 11) after = performance.now() - t1;
        if (response.id === 10) done();
      },
      tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    enqueue(runs(10, 150));
    enqueue(render(11, 150));
    await finished;
    process.stderr.write(`first render latency behind runs on 320 pages: strict ${before.toFixed(0)} ms, queue ${after.toFixed(0)} ms\n`);
  }, 60000);
});
