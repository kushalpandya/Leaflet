// SPDX-License-Identifier: AGPL-3.0-only
// Turns protocol requests into calls on the engine modules. Runs inside the worker, tested in Node.
import { Font, type PDFDocument } from 'mupdf';
import { openPdf, savePdf, saveWithPreview, unlockForm } from './document';
import { postScriptName, type OwnFont } from './draw';
import { pageText } from './pagetext';
import { pageRules } from './rules';
import { TextFonts, fontFor, glyphOutlines, pageRuns, prepareRuns, type3PartFor } from './runs';
import { layoutOf } from './objects';
import { newPictureLedger, readPictures, stripPages } from './record';
import type { PageObject, RestoreResult } from './types';
import { renderPage } from './render';
import { errorMessage, type Request, type Response, type SaveResult } from './protocol';

export type Handled = { response: Response; transfer: Transferable[] };
/**
 * Answers one request. `prepare(request)` is the part of a request that can be done in slices: for a `runs`
 * request while the font scan isn't finished, a step function (each call does a little work and returns true
 * once done); otherwise null. Calling it first leaves the answer unchanged, it only moves the scan's time out
 * of `handle` so the worker can answer renders between steps. It never throws: a failure ends the preparation
 * and `handle` then does the work itself, failing as it always did.
 */
export type Dispatcher = ((request: Request) => Handled) & { prepare(request: Request): (() => boolean) | null };

/**
 * A handler holding the one open document. It never throws: failures become `{ ok: false }` responses.
 * It also keeps the document's original bytes (decrypted once it is unlocked, in memory only), which
 * every save starts from, and the fonts (by `fontKey`) and image bytes (by hash) the client has sent,
 * for as long as it lives. Only bytes are kept, never MuPDF images: each save makes its own.
 */
export function createDispatcher({ decrypt = savePdf }: { decrypt?: (doc: PDFDocument) => Uint8Array } = {}): Dispatcher {
  let doc: PDFDocument | null = null;
  let original: Uint8Array | null = null;
  /** Why there are no original bytes to save from, when unlocking couldn't write them. */
  let notSavable: string | null = null;
  /** Pages stripped of Leaflet's earlier drawing in the open document; every save strips them from its copy. */
  let restored: number[] = [];
  /** Object numbers of the form widgets that have a control on screen: renders hide them (`showFields` doesn't). */
  let hidden = new Set<number>();
  /** The pictures already handed to the client by `restore` (each XObject is decoded once per document). */
  let delivered = newPictureLedger();
  /** The open document's font index, glyph maps and `Font`s made from its programs (built when a run or glyph is first asked for). */
  let textFonts: TextFonts | null = null;
  const fonts = new Map<string, Font>();
  const images = new Map<string, Uint8Array>();

  function current(): PDFDocument {
    if (!doc) throw new Error('No document is open');
    return doc;
  }

  /** The original bytes every save starts from; throws when there is no document or unlocking couldn't write them. */
  function savableOriginal(): Uint8Array {
    current();
    if (notSavable !== null) throw new Error(`This document can't be saved: ${notSavable}`);
    if (!original) throw new Error('No document is open');
    return original;
  }

  function textFontsOf(): TextFonts {
    return (textFonts ??= new TextFonts(current()));
  }

  /**
   * The document's own fonts every edited line in glyphs mode is drawn in, by id: a `Font` made from each program, and for
   * each Type 3 part the object number it has in the open document. `missing-font:<id>` when the document doesn't have one.
   */
  function embeddedFor(objects: PageObject[]): Map<string, OwnFont> {
    const out = new Map<string, OwnFont>();
    for (const obj of objects) {
      if (obj.type !== 'text' || !obj.source) continue;
      for (const { id, kind } of layoutOf(obj)?.embedded?.fonts ?? []) {
        if (out.has(id)) continue;
        if (kind === 'type3') {
          const part = type3PartFor(textFontsOf(), id, obj.page);
          if (!part) throw new Error(`missing-font:${id}`);
          out.set(id, { type3: part.number });
          continue;
        }
        const font = fontFor(textFontsOf(), id, obj.page);
        if (!font) throw new Error(`missing-font:${id}`);
        out.set(id, font);
      }
    }
    return out;
  }

  function closeDoc(): void {
    const old = doc;
    // Its `Font`s go before the document does.
    const loaded = textFonts;
    textFonts = null;
    doc = null;
    original = null;
    notSavable = null;
    restored = [];
    hidden = new Set();
    delivered = newPictureLedger();
    // A picture's bytes belong to the document that needed them: the next one asks for its own.
    images.clear();
    try {
      loaded?.destroy();
    } finally {
      old?.destroy();
    }
  }

  function run(request: Request): { value: unknown; transfer: Transferable[] } {
    switch (request.op) {
      case 'open': {
        closeDoc();
        const result = openPdf(request.bytes);
        doc = result.doc;
        hidden = result.hidden;
        if (doc) original = request.bytes;
        return { value: result.outcome, transfer: [] };
      }
      case 'unlock': {
        const unlocked = unlockForm(current(), request.password);
        const info = unlocked?.info ?? null;
        if (unlocked) hidden = unlocked.hidden;
        // Saves can't ask for the password again, so they start from a decrypted copy, held in memory.
        // If that copy can't be written the document still opens; only saving fails.
        if (info) {
          try {
            original = decrypt(current());
          } catch (err) {
            original = null;
            notSavable = errorMessage(err);
          }
        }
        return { value: info, transfer: [] };
      }
      case 'render': {
        const page = renderPage(current(), request.index, request.scale, request.maxPixels, request.showFields ? undefined : hidden);
        return { value: page, transfer: [page.data.buffer] };
      }
      case 'save': {
        const result: SaveResult = saveWithPreview(
          savableOriginal(),
          request.objects,
          fonts,
          restored,
          images,
          { fields: request.fields, flatten: request.flatten },
          embeddedFor(request.objects),
          request.preview,
        );
        return { value: result, transfer: result.preview ? [result.bytes.buffer, result.preview.data.buffer] : [result.bytes.buffer] };
      }
      case 'restore': {
        const open = current();
        const result: RestoreResult = { pages: [], pictures: [] };
        // One page at a time, remembering each as soon as it is stripped: if a later page fails, the
        // earlier ones are already gone from the open document and every save must strip them too.
        for (const page of new Set(request.pages)) {
          if (restored.includes(page)) {
            result.pages.push(page);
            continue;
          }
          // The page's pictures first. One that passed the checks at open but can't be read leaves the
          // page as it is, ordinary content (not stripped, not remembered): the answer says so.
          let pictures;
          try {
            pictures = readPictures(open, [page], delivered);
          } catch {
            continue;
          }
          stripPages(open, [page]);
          restored.push(page);
          result.pages.push(page);
          result.pictures.push(...pictures);
        }
        return { value: result, transfer: [] };
      }
      case 'original': {
        // A copy: saves keep starting from the dispatcher's own.
        const bytes = savableOriginal().slice();
        return { value: bytes, transfer: [bytes.buffer] };
      }
      case 'text':
        return { value: { text: pageText(current(), request.index) }, transfer: [] };
      case 'rules':
        return { value: { rules: pageRules(current(), request.index) }, transfer: [] };
      case 'runs':
        return { value: { runs: pageRuns(current(), request.index, textFontsOf()) }, transfer: [] };
      case 'glyphs':
        return { value: { outlines: glyphOutlines(textFontsOf(), request.font, request.gids, request.page) }, transfer: [] };
      case 'fonts':
        for (const [key, bytes] of Object.entries(request.files)) {
          // Named by its PostScript name, which becomes its BaseFont in saved PDFs.
          if (!fonts.has(key)) fonts.set(key, new Font(postScriptName(bytes) ?? key, bytes));
        }
        return { value: undefined, transfer: [] };
      case 'images':
        for (const [hash, bytes] of Object.entries(request.files)) if (!images.has(hash)) images.set(hash, bytes);
        return { value: undefined, transfer: [] };
      case 'close':
        closeDoc();
        return { value: undefined, transfer: [] };
    }
  }

  const handle = (request: Request): Handled => {
    try {
      const { value, transfer } = run(request);
      return { response: { id: request.id, ok: true, value }, transfer };
    } catch (err) {
      return { response: { id: request.id, ok: false, error: errorMessage(err) }, transfer: [] };
    }
  };

  const prepare = (request: Request): (() => boolean) | null => {
    if (request.op !== 'runs') return null;
    try {
      const step = prepareRuns(textFontsOf(), current(), request.index);
      if (!step) return null;
      return () => {
        try {
          return step();
        } catch {
          return true;
        }
      };
    } catch {
      return null;
    }
  };

  return Object.assign(handle, { prepare });
}
