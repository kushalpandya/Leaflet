// SPDX-License-Identifier: AGPL-3.0-only
// Module worker entry. Listens straight away and loads MuPDF (which uses top-level await) in the
// background, so no message is lost while the engine starts. Requests are answered strictly in the
// order received: MuPDF is single-threaded and the UI relies on the ordering.
import { errorMessage, type Request } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const ready = import('./dispatch').then((m) => m.createDispatcher());
let queue: Promise<void> = Promise.resolve();

scope.addEventListener('message', (event: MessageEvent<Request>) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      const handle = await ready;
      const { response, transfer } = handle(request);
      scope.postMessage(response, transfer);
    } catch (err) {
      // Only reached if the engine failed to load.
      scope.postMessage({ id: request.id, ok: false, error: errorMessage(err) });
    }
  });
});
