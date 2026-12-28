// SPDX-License-Identifier: AGPL-3.0-only
// Message shapes between the UI thread and the engine worker.
import type { FormValue, PageObject, RenderedPage } from './types';

export type Request =
  | { id: number; op: 'open'; bytes: Uint8Array }
  | { id: number; op: 'unlock'; password: string }
  | { id: number; op: 'render'; index: number; scale: number; maxPixels?: number; showFields?: boolean }
  | { id: number; op: 'save'; objects: PageObject[]; fields?: FormValue[]; flatten?: boolean; preview?: number }
  | { id: number; op: 'fonts'; files: Record<string, Uint8Array> }
  | { id: number; op: 'images'; files: Record<string, Uint8Array> }
  | { id: number; op: 'restore'; pages: number[] }
  | { id: number; op: 'original' }
  | { id: number; op: 'text'; index: number }
  | { id: number; op: 'rules'; index: number }
  | { id: number; op: 'runs'; index: number }
  | { id: number; op: 'glyphs'; font: string; gids: number[]; page?: number }
  | { id: number; op: 'close' };
/** What a `save` answers: the file, and page 1 of it rendered when `preview` was asked for (null when it couldn't be). */
export type SaveResult = { bytes: Uint8Array; preview: RenderedPage | null };
/** `fatal` means the engine itself failed (it couldn't load), so every later request would fail too. */
export type Response =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string; fatal?: boolean };

/** Readable text for anything thrown, including MuPDF's errors. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err) || 'Unknown engine error';
}
