// SPDX-License-Identifier: AGPL-3.0-only
// Promise-based RPC from the UI thread to the engine worker.
import { fontsFor, imagesFor } from './objects';
import type { Request, Response, SaveResult } from './protocol';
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

/** How long nothing may come back, with a request waiting, before the engine counts as stalled (see `EngineClient.stalled`). */
const STALL_BASE_MS = 20_000;
/** Added to it per megabyte of the open document: a big file's legitimate work takes longer, most of all on a phone. */
const STALL_PER_MB_MS = 4_000;

/** The default stall threshold for a document of `bytes`: 20 seconds plus 4 per megabyte. */
function defaultStallMs(bytes: number): number {
  return STALL_BASE_MS + (bytes / (1024 * 1024)) * STALL_PER_MB_MS;
}

export type EngineClientOptions = {
  /** The stall threshold in milliseconds for a document of this many bytes (0 before any open). For tests. */
  stallMs?: (documentBytes: number) => number;
};

export class EngineClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private crashed: string | null = null;
  private crashListeners: ((message: string) => void)[] = [];
  /** Font loads by key: settled once the worker has the font, or being fetched and sent. */
  private fontLoads = new Map<string, Promise<void>>();
  /** Image loads by hash: settled once the worker has the picture, or being read and sent. */
  private imageLoads = new Map<string, Promise<void>>();
  private readonly stallMs: (documentBytes: number) => number;
  /** The byte length of the last document sent with `open` (the stall threshold scales with it). */
  private documentBytes = 0;
  /** When the last response came back, or when the oldest waiting request was posted if that is later. */
  private lastActivity = 0;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private isStalled = false;
  /** A response to a request with an id below this doesn't clear a stall (see `simulateStall`). */
  private stallFloor = 0;
  private stallListeners: ((stalled: boolean) => void)[] = [];

  constructor(
    private readonly worker: WorkerLike,
    private readonly fetchFont: FontFetcher = fetchFontFile,
    options: EngineClientOptions = {},
  ) {
    this.stallMs = options.stallMs ?? defaultStallMs;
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

  /**
   * True while the engine has a request waiting and nothing has come back for the stall threshold
   * (`stallMs`: 20 seconds plus 4 per megabyte of the open document): a MuPDF call that never returns, or
   * just a very slow one. Never acted on here: the next response clears it, and a restart is the user's choice.
   */
  get stalled(): boolean {
    return this.isStalled;
  }

  /** Calls `listener` whenever the engine becomes stalled or recovers (a response arrived, or it was stopped). */
  onStall(listener: (stalled: boolean) => void): void {
    this.stallListeners.push(listener);
  }

  /** Terminates the worker and rejects every waiting and future request with `message`. */
  stop(message: string): void {
    this.fail(message);
  }

  /** Marks the engine stalled until a request sent from now on is answered. For tests, which can't hang a real worker. */
  simulateStall(): void {
    if (this.crashed !== null) return;
    this.stallFloor = this.nextId;
    this.setStalled(true);
  }

  /** Opens a PDF. `bytes` is transferred to the worker and unusable afterwards. */
  open(bytes: Uint8Array): Promise<OpenOutcome> {
    this.documentBytes = bytes.byteLength;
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
  async save(
    objects: PageObject[] = [],
    imageBytes: ImageBytes = async () => null,
    options: { fields?: FormValue[]; flatten?: boolean } = {},
  ): Promise<Uint8Array> {
    return (await this.saveWithPreview(objects, imageBytes, options)).bytes;
  }

  /**
   * `save`, and with `options.preview` (a longer side in pixels) also page 1 of the saved document rendered
   * by the engine (fields as written, nothing hidden): `preview` is null when not asked for or when it
   * couldn't be rendered.
   */
  saveWithPreview(
    objects: PageObject[] = [],
    imageBytes: ImageBytes = async () => null,
    options: { fields?: FormValue[]; flatten?: boolean; preview?: number } = {},
  ): Promise<SaveResult> {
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
    if (options.preview) call.preview = options.preview;
    const save = () => this.call<SaveResult>(call);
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
   * SVG path data (em units, y up) for glyph ids of an embedded font program, or for character codes of a Type 3 part (`font`
   * is then the part's id; an even-odd glyph's data starts with `!`), by glyph id; rejects for a font id the document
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
        return;
      }
      // A request that joins others already waiting doesn't restart the clock.
      if (this.pending.size === 1) this.lastActivity = Date.now();
      this.watchForStall();
    });
  }

  /** Makes sure a check is scheduled while a request waits. The check measures from `lastActivity` when it runs. */
  private watchForStall(): void {
    if (this.stallTimer !== null || this.crashed !== null || this.pending.size === 0 || this.isStalled) return;
    const wait = this.stallMs(this.documentBytes) - (Date.now() - this.lastActivity);
    this.stallTimer = setTimeout(() => {
      this.stallTimer = null;
      if (this.crashed !== null || this.pending.size === 0) return;
      const idle = Date.now() - this.lastActivity;
      if (idle >= this.stallMs(this.documentBytes)) {
        this.stallFloor = 0;
        this.setStalled(true);
      } else {
        this.watchForStall();
      }
    }, Math.max(0, wait));
  }

  private setStalled(stalled: boolean): void {
    if (this.isStalled === stalled) return;
    this.isStalled = stalled;
    for (const listener of this.stallListeners) listener(stalled);
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== null) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  private receive(response: Response): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    this.lastActivity = Date.now();
    if (response.id >= this.stallFloor) this.setStalled(false);
    if (this.pending.size === 0) this.clearStallTimer();
    else this.watchForStall();
    if (response.ok) pending.resolve(response.value);
    else pending.reject(engineError(response.error));
    if (!response.ok && response.fatal) this.fail(response.error);
  }

  /** The worker is gone: every waiting and future request fails instead of hanging. */
  private fail(message: string): void {
    if (this.crashed !== null) return;
    this.crashed = message;
    this.clearStallTimer();
    this.worker.terminate();
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(new EngineError(message));
    this.setStalled(false);
    const listeners = this.crashListeners;
    this.crashListeners = [];
    for (const listener of listeners) listener(message);
  }
}

export function createEngine(): EngineClient {
  return new EngineClient(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
}
