// SPDX-License-Identifier: AGPL-3.0-only
// Module worker entry. Listens straight away and loads MuPDF (which uses top-level await) in the
// background, so no message is lost while the engine starts. Requests are answered strictly in the
// order received (MuPDF is single-threaded and the UI relies on the ordering), with one exception,
// kept in queue.ts: while the first `runs` request of a document scans fonts, in steps, the `render`
// requests directly behind it are answered between the steps.
import type { Request } from './protocol';
import { createQueue } from './queue';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const ready = import('./dispatch').then((m) => m.createDispatcher());

// A message channel round trip lets queued messages in without the clamping nested timers get.
const channel = new MessageChannel();
const ticks: (() => void)[] = [];
channel.port1.onmessage = () => ticks.shift()?.();
const tick = (): Promise<void> =>
  new Promise((resolve) => {
    ticks.push(resolve);
    channel.port2.postMessage(null);
  });

const enqueue = createQueue({ load: ready, post: (response, transfer) => scope.postMessage(response, transfer), tick });

scope.addEventListener('message', (event: MessageEvent<Request>) => enqueue(event.data));
