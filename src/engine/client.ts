// SPDX-License-Identifier: AGPL-3.0-only
// Promise-based RPC from the UI thread to the engine worker.
import { fontsFor, imagesFor } from './objects';
import type { Request, Response } from './protocol';
import type { DocInfo, FormValue, OpenOutcome, PageObject, PageRuns, PageText, RenderedPage, RestoreResult, Rule } from './types';

export type WorkerLike = Pick<Worker, 'postMessage' | 'addEventListener' | 'terminate'>;

/** A failure reported by the engine, or the engine worker itself failing. */
export class EngineError extends Error {
  override name = 'EngineError';
  /** `'missing-image'` when a picture's bytes are nowhere to be found, so the save can't draw it. */
  code?: 'missing-image';

  constructor(message: string, code?: 'missing-image') {
    super(message);
    if (code) this.code = code;
  }
}

/** The error for an engine reply: a save that failed for want of a picture's bytes gets its code. */
function engineError(message: string): EngineError {
  return message.startsWith('missing-image:') ? new EngineError(message, 'missing-image') : new EngineError(message);
}

/** Fetches the encoded bytes of a stored picture by hash; null when they can't be found. */
export type ImageBytes = (hash: string) => Promise<Uint8Array | null>;

type Pending = { resolve: (value: unknown) => void; reject: (err: EngineError) => void };
/** A request without its id, which the client assigns. */
type WithoutId<R> = R extends unknown ? Omit<R, 'id'> : never;
type Call = WithoutId<Request>;

/** Fetches a font file. `url` is relative to the page (fontFileUrl). */
export type FontFetcher = (url: string) => Promise<Uint8Array>;

/** Resolves against the page, not the worker script, and fetches same-origin. */
async function fetchFontFile(url: string): Promise<Uint8Array> {
  const response = await fetch(new URL(url, document.baseURI));
  if (!response.ok) throw new EngineError(`Couldn't load the font ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

export class EngineClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private crashed: string | null = null;
  private crashListeners: ((message: string) => void)[] = [];
  /** Font loads by key: settled once the worker has the font, or being fetched and sent. */
  private fontLoads = new Map<string, Promise<void>>();
  /** Image loads by hash: settled once the worker has the picture, or being read and sent. */
  private imageLoads = new Map<string, Promise<void>>();

  constructor(
    private readonly worker: WorkerLike,
    private readonly fetchFont: FontFetcher = fetchFontFile,
  ) {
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
    // The worker drops the last document's pictures when another opens.
    this.imageLoads.clear();
    return this.call<OpenOutcome>({ op: 'open', bytes }, [bytes.buffer as ArrayBuffer]);
  }

  /** Resolves null when the password is wrong. */
  unlock(password: string): Promise<DocInfo | null> {
    return this.call<DocInfo | null>({ op: 'unlock', password });
  }

  /**
   * Renders a page. `maxPixels` lowers the engine's own pixel cap for this page. Fillable form
   * fields are left out of the picture (controls replace them) unless `showFields`.
   */
  render(index: number, scale: number, maxPixels?: number, showFields?: boolean): Promise<RenderedPage> {
    const call: Call = { op: 'render', index, scale };
    if (maxPixels !== undefined) call.maxPixels = maxPixels;
    if (showFields) call.showFields = true;
    return this.call<RenderedPage>(call);
  }

  /**
   * Saves the document with `objects` drawn in, always starting from the original document. Font
   * files and pictures the objects need are fetched and handed to the worker first, once each per
   * worker (`imageBytes` reads a picture by hash). A picture `imageBytes` can't find fails the save
   * with an `EngineError` coded `'missing-image'`, without saving. `options.fields` are form values to
   * write into the saved file's fields, `options.flatten` bakes the form into the pages (see `saveWithObjects`).
   */
  save(
    objects: PageObject[] = [],
    imageBytes: ImageBytes = async () => null,
    options: { fields?: FormValue[]; flatten?: boolean } = {},
  ): Promise<Uint8Array> {
    const needed = fontsFor(objects);
    const missing = needed.filter((f) => !this.fontLoads.has(f.key));
    if (missing.length > 0) {
      const load = Promise.all(missing.map(async (f) => [f.key, await this.fetchFont(f.url)] as const)).then((files) =>
        this.loadFonts(Object.fromEntries(files)),
      );
      for (const f of missing) this.fontLoads.set(f.key, load);
      // A failed load is tried again by the next save that needs it.
      load.catch(() => {
        for (const f of missing) if (this.fontLoads.get(f.key) === load) this.fontLoads.delete(f.key);
      });
    }
    const hashes = imagesFor(objects);
    const unsent = hashes.filter((h) => !this.imageLoads.has(h));
    for (const hash of unsent) {
      // (`Promise.resolve().then` so an implementation that throws rejects, and the copy keeps the caller's cache from being detached by the transfer.)
      const load = Promise.resolve()
        .then(() => imageBytes(hash))
        .then((bytes) => {
          if (!bytes) throw new EngineError(`missing-image:${hash}`, 'missing-image');
          return this.loadImages({ [hash]: bytes.slice() });
        });
      this.imageLoads.set(hash, load);
      load.catch(() => {
        if (this.imageLoads.get(hash) === load) this.imageLoads.delete(hash);
      });
    }
    const call: Call = { op: 'save', objects };
    if (options.fields) call.fields = options.fields;
    if (options.flatten) call.flatten = true;
    const save = () => this.call<Uint8Array>(call);
    const waits = [...needed.map((f) => this.fontLoads.get(f.key)!), ...hashes.map((h) => this.imageLoads.get(h)!)];
    if (waits.length === 0) return save();
    // Every save waits for each font and picture it needs, including loads another save started.
    return Promise.all(waits).then(save, (err: unknown) => {
      throw err instanceof EngineError ? err : new EngineError(err instanceof Error ? err.message : String(err));
    });
  }

  /**
   * Takes Leaflet's earlier drawing out of these pages of the open document (those reported
   * restorable), in memory only; later saves strip the same pages from their copy. Resolves with
   * the pages actually restored (one whose picture can't be read stays as it was, ordinary content)
   * and their pictures, each XObject once per document (one an earlier call returned isn't returned
   * again).
   */
  restore(pages: number[]): Promise<RestoreResult> {
    return this.call<RestoreResult>({ op: 'restore', pages });
  }

  /**
   * The document as it was opened, without any objects: for a document that needed a password, the
   * decrypted copy made when it was unlocked.
   */
  original(): Promise<Uint8Array> {
    return this.call<Uint8Array>({ op: 'original' });
  }

  /** The characters of page `index` (0-based) and their quads, for marking text. */
  async pageText(index: number): Promise<PageText> {
    return (await this.call<{ text: PageText }>({ op: 'text', index })).text;
  }

  /** The lines on page `index` (0-based) that text can sit on (see `pageRules`), for snapping added text. */
  async pageRules(index: number): Promise<Rule[]> {
    return (await this.call<{ rules: Rule[] }>({ op: 'rules', index })).rules;
  }

  /**
   * The runs of page `index` (0-based) that Edit text can pick, and the embedded fonts they can be redrawn in (see
   * `pageRuns`). The first read of a document also reads the fonts of its first 300 pages, so it takes longer.
   */
  async pageRuns(index: number): Promise<PageRuns> {
    return (await this.call<{ runs: PageRuns }>({ op: 'runs', index })).runs;
  }

  /**
   * SVG path data (em units, y up) for glyph ids of an embedded font program, by glyph id; rejects for a font id the document
   * doesn't have. `page` (0-based, the edited line's page) lets a font used only past page 300 be found in a fresh session.
   */
  async glyphOutlines(font: string, gids: number[], page?: number): Promise<Record<number, string>> {
    return (await this.call<{ outlines: Record<number, string> }>({ op: 'glyphs', font, gids, ...(page === undefined ? {} : { page }) })).outlines;
  }

  /** Hands the worker font files by fontKey. The bytes are transferred. Keys it already has are ignored. */
  loadFonts(files: Record<string, Uint8Array>): Promise<void> {
    const transfer = Object.values(files).map((b) => b.buffer as ArrayBuffer);
    return this.call<void>({ op: 'fonts', files }, transfer);
  }

  /** Hands the worker picture bytes by hash. The bytes are transferred. Hashes it already has are ignored. */
  loadImages(files: Record<string, Uint8Array>): Promise<void> {
    const transfer = Object.values(files).map((b) => b.buffer as ArrayBuffer);
    return this.call<void>({ op: 'images', files }, transfer);
  }

  close(): Promise<void> {
    this.imageLoads.clear();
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
    else pending.reject(engineError(response.error));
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
