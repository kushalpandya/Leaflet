// SPDX-License-Identifier: AGPL-3.0-only
// Module worker entry. Listens straight away and loads MuPDF (which uses top-level await) in the
// background, so no message is lost while the engine starts. Requests are answered strictly in the
// order received: MuPDF is single-threaded and the UI relies on the ordering.
import type { Dispatcher } from './dispatch';
import { errorMessage, type Request, type Response } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const ready = import('./dispatch').then((m) => m.createDispatcher());
let queue: Promise<void> = Promise.resolve();

scope.addEventListener('message', (event: MessageEvent<Request>) => {
  const request = event.data;
  queue = queue
    .then(async () => {
      let handle: Dispatcher;
      try {
        handle = await ready;
      } catch (err) {
        // The engine failed to load, so it never will: tell the client to give up on this worker.
        const response: Response = { id: request.id, ok: false, error: errorMessage(err), fatal: true };
        scope.postMessage(response);
        return;
      }
      // The dispatcher never throws; failures come back as ordinary error responses.
      const { response, transfer } = handle(request);
      scope.postMessage(response, transfer);
    })
    .catch((err) => {
      // postMessage can throw (a value that can't be cloned, a bad transfer list). Fail this request only: a
      // rejected queue would skip every later request and leave the app loading for ever.
      try {
        scope.postMessage({ id: request.id, ok: false, error: errorMessage(err) } satisfies Response);
      } catch {
        // Nothing more can be said for this request; later ones still run.
      }
    });
});
