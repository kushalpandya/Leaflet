// SPDX-License-Identifier: AGPL-3.0-only
// The worker's request queue. Pure (no worker globals), so Node tests drive it with a fake engine.
//
// Contract: requests run one at a time in the order received, so the UI can rely on the ordering
// (`open` before `render`, `save` after `restore`, and so on). One exception: a request that has a
// preparation (the first `runs` of a document scans fonts, which can take a second) runs it in steps,
// giving the event loop a turn between steps, and after each step every `render` request waiting
// directly behind it (renders only, and only those with no other request in front of them) is answered
// at once. Nothing but renders ever overtakes, so every other request keeps strict order, and a render
// that has some other request in front of it waits for it. A reply that can't be sent fails only its
// own request.
import type { Handled } from './dispatch';
import { errorMessage, type Request, type Response } from './protocol';

/** The engine the queue drives (the dispatcher). */
export type Engine = {
  (request: Request): Handled;
  /** The sliced part of a request, or null; each call of the step returns true once it is done. */
  prepare(request: Request): (() => boolean) | null;
};

export type QueueOptions = {
  /** The engine, when it has loaded; rejects if it never will (every request is then answered `fatal`). */
  load: Promise<Engine>;
  /** Sends a response to the client. May throw (a value that can't be cloned). */
  post: (response: Response, transfer: Transferable[]) => void;
  /** Gives the event loop a turn (a `MessageChannel` round trip in the worker). */
  tick: () => Promise<void>;
};

/** Returns the function that takes each request as it arrives. */
export function createQueue({ load, post, tick }: QueueOptions): (request: Request) => void {
  const waiting: Request[] = [];
  let running = false;

  /** Answers one request, which is taken off the list by the caller. Never throws. */
  function answer(engine: Engine, request: Request): void {
    try {
      const { response, transfer } = engine(request);
      post(response, transfer);
    } catch (err) {
      // `post` can throw. Fail this request only: a rejected queue would skip every later request and leave the app loading for ever.
      try {
        post({ id: request.id, ok: false, error: errorMessage(err) }, []);
      } catch {
        // Nothing more can be said for this request; later ones still run.
      }
    }
  }

  /** Answers every render directly behind the request being worked on (index 0). */
  function overtake(engine: Engine): void {
    while (waiting.length > 1 && waiting[1].op === 'render') {
      const [render] = waiting.splice(1, 1);
      answer(engine, render);
    }
  }

  async function runFront(): Promise<void> {
    const request = waiting[0];
    let engine: Engine;
    try {
      engine = await load;
    } catch (err) {
      // The engine failed to load, so it never will: tell the client to give up on this worker.
      try {
        post({ id: request.id, ok: false, error: errorMessage(err), fatal: true }, []);
      } catch {
        // Later requests get their own answer.
      }
      return;
    }
    let step: (() => boolean) | null = null;
    try {
      step = engine.prepare(request);
    } catch {
      // No preparation: the request does the work itself.
    }
    while (step) {
      let done: boolean;
      try {
        done = step();
      } catch {
        done = true;
      }
      overtake(engine);
      if (done) break;
      await tick();
      overtake(engine);
    }
    answer(engine, request);
  }

  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (waiting.length > 0) {
        try {
          await runFront();
        } catch {
          // Never stop the queue.
        }
        waiting.shift();
      }
    } finally {
      running = false;
    }
  }

  return (request) => {
    waiting.push(request);
    void pump();
  };
}
