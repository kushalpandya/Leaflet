// SPDX-License-Identifier: AGPL-3.0-only
// Message shapes between the UI thread and the engine worker.

export type Request =
  | { id: number; op: 'open'; bytes: Uint8Array }
  | { id: number; op: 'unlock'; password: string }
  | { id: number; op: 'render'; index: number; scale: number }
  | { id: number; op: 'save' }
  | { id: number; op: 'close' };
export type Response =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string };

/** Readable text for anything thrown, including MuPDF's errors. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err) || 'Unknown engine error';
}
