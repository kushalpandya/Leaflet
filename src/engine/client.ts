// SPDX-License-Identifier: AGPL-3.0-only
// Promise-based RPC from the UI thread to the engine worker.
import type { Request, Response } from './protocol';
import type { DocInfo, OpenOutcome, RenderedPage } from './types';

export type WorkerLike = Pick<Worker, 'postMessage' | 'addEventListener' | 'terminate'>;

/** A failure reported by the engine, or the engine worker itself failing. */
export class EngineError extends Error {
  override name = 'EngineError';
}

type Pending = { resolve: (value: unknown) => void; reject: (err: EngineError) => void };
/** A request without its id, which the client assigns. */
type WithoutId<R> = R extends unknown ? Omit<R, 'id'> : never;
type Call = WithoutId<Request>;

export class EngineClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private crashed: string | null = null;
  private crashListeners: ((message: string) => void)[] = [];

  constructor(private readonly worker: WorkerLike) {
    worker.addEventListener('message', (event: MessageEvent<Response>) => this.receive(event.data));
    worker.addEventListener('error', (event: ErrorEvent | Event) => {
      const detail = 'message' in event && event.message ? `: ${event.message}` : '';
      this.fail(`The PDF engine stopped working${detail}`);
    });
    worker.addEventListener('messageerror', () => this.fail('The PDF engine sent an unreadable reply'));
  }

  /** False once the worker has failed; every call then rejects, so callers should create a new client. */
  get alive(): boolean {
    return this.crashed === null;
  }

  /**
   * Calls `listener` once if the engine dies: the worker failed, or the engine couldn't load.
   * Called straight away if it already has. Ordinary request errors don't count.
   */
  onCrash(listener: (message: string) => void): void {
    if (this.crashed !== null) listener(this.crashed);
    else this.crashListeners.push(listener);
  }

  /** Opens a PDF. `bytes` is transferred to the worker and unusable afterwards. */
  open(bytes: Uint8Array): Promise<OpenOutcome> {
    return this.call<OpenOutcome>({ op: 'open', bytes }, [bytes.buffer as ArrayBuffer]);
  }

  /** Resolves null when the password is wrong. */
  unlock(password: string): Promise<DocInfo | null> {
    return this.call<DocInfo | null>({ op: 'unlock', password });
  }

  /** Renders a page. `maxPixels` lowers the engine's own pixel cap for this page. */
  render(index: number, scale: number, maxPixels?: number): Promise<RenderedPage> {
    const call: Call = maxPixels === undefined ? { op: 'render', index, scale } : { op: 'render', index, scale, maxPixels };
    return this.call<RenderedPage>(call);
  }

  save(): Promise<Uint8Array> {
    return this.call<Uint8Array>({ op: 'save' });
  }

  close(): Promise<void> {
    return this.call<void>({ op: 'close' });
  }

  private call<T>(call: Call, transfer: Transferable[] = []): Promise<T> {
    if (this.crashed !== null) return Promise.reject(new EngineError(this.crashed));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      try {
        this.worker.postMessage({ ...call, id } as Request, transfer);
      } catch (err) {
        this.pending.delete(id);
        reject(new EngineError(err instanceof Error ? err.message : String(err)));
      }
    });
  }

  private receive(response: Response): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    if (response.ok) pending.resolve(response.value);
    else pending.reject(new EngineError(response.error));
    if (!response.ok && response.fatal) this.fail(response.error);
  }

  /** The worker is gone: every waiting and future request fails instead of hanging. */
  private fail(message: string): void {
    if (this.crashed !== null) return;
    this.crashed = message;
    this.worker.terminate();
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(new EngineError(message));
    const listeners = this.crashListeners;
    this.crashListeners = [];
    for (const listener of listeners) listener(message);
  }
}

export function createEngine(): EngineClient {
  return new EngineClient(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
}
