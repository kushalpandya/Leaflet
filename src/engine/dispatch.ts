// SPDX-License-Identifier: AGPL-3.0-only
// Turns protocol requests into calls on document.ts and render.ts. Runs inside the worker, tested in Node.
import type { PDFDocument } from 'mupdf';
import { openPdf, savePdf, unlock } from './document';
import { renderPage } from './render';
import { errorMessage, type Request, type Response } from './protocol';

export type Handled = { response: Response; transfer: Transferable[] };
export type Dispatcher = (request: Request) => Handled;

/** A handler holding the one open document. It never throws: failures become `{ ok: false }` responses. */
export function createDispatcher(): Dispatcher {
  let doc: PDFDocument | null = null;

  function current(): PDFDocument {
    if (!doc) throw new Error('No document is open');
    return doc;
  }

  function closeDoc(): void {
    const old = doc;
    doc = null;
    old?.destroy();
  }

  function run(request: Request): { value: unknown; transfer: Transferable[] } {
    switch (request.op) {
      case 'open': {
        closeDoc();
        const result = openPdf(request.bytes);
        doc = result.doc;
        return { value: result.outcome, transfer: [] };
      }
      case 'unlock':
        return { value: unlock(current(), request.password), transfer: [] };
      case 'render': {
        const page = renderPage(current(), request.index, request.scale, request.maxPixels);
        return { value: page, transfer: [page.data.buffer] };
      }
      case 'save': {
        const bytes = savePdf(current());
        return { value: bytes, transfer: [bytes.buffer] };
      }
      case 'close':
        closeDoc();
        return { value: undefined, transfer: [] };
    }
  }

  return (request) => {
    try {
      const { value, transfer } = run(request);
      return { response: { id: request.id, ok: true, value }, transfer };
    } catch (err) {
      return { response: { id: request.id, ok: false, error: errorMessage(err) }, transfer: [] };
    }
  };
}
