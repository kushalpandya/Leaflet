// SPDX-License-Identifier: AGPL-3.0-only
// Type 3 glyph procedures read as outlines (pure). Chrome's "Save as PDF" writes fonts it may not embed (Apple's system
// font) as Type 3 fonts whose glyphs are plain filled paths. Edit text can redraw a line in such a face only when every
// glyph is exactly that, so this reads a char proc into SVG path data and refuses anything that paints another way
// (strokes, colours, images, text, graphics state, shading), which could not be shown or saved the same.

import { fixed } from './numbers';

/** Most bytes one char proc decodes to. */
export const CHARPROC_MAX = 65_536;
/** Most bytes all the char procs of one Type 3 dictionary decode to. */
export const TYPE3_MAX = 4 * 1024 * 1024;

/** `path` is SVG path data in em units, y up (`''` for a glyph that draws nothing); `evenOdd` when any `f*` filled. */
export type CharProc = { path: string; evenOdd: boolean };

/** Operators a char proc may hold and how many operands each takes. */
const OPERANDS: Record<string, number> = {
  d1: 6,
  m: 2,
  l: 2,
  c: 6,
  v: 4,
  y: 4,
  re: 4,
  h: 0,
  f: 0,
  F: 0,
  'f*': 0,
  n: 0,
  q: 0,
  Q: 0,
};

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** True for six finite numbers with a nonzero `a` and `d` and no skew (`b` and `c` zero). */
export function fontMatrixOk(m: unknown[]): m is number[] {
  if (m.length !== 6) return false;
  if (!m.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  const [a, b, c, d] = m as number[];
  return a !== 0 && d !== 0 && b === 0 && c === 0;
}

const isSpace = (b: number): boolean => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
// ( ) < > [ ] { } / and the comment start, which is handled apart.
const isDelimiter = (b: number): boolean =>
  b === 40 || b === 41 || b === 60 || b === 62 || b === 91 || b === 93 || b === 123 || b === 125 || b === 47;

/** The tokens of `content` (numbers and bare words), null when it holds a string, name, array or dictionary. */
function tokenize(content: Uint8Array): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < content.length) {
    const b = content[i];
    if (isSpace(b)) {
      i++;
    } else if (b === 37) {
      while (i < content.length && content[i] !== 10 && content[i] !== 13) i++;
    } else if (isDelimiter(b)) {
      return null;
    } else {
      let end = i;
      while (end < content.length && !isSpace(content[end]) && !isDelimiter(content[end]) && content[end] !== 37) end++;
      // No allowed token is long; refusing here also keeps the spread below small.
      if (end - i > 64) return null;
      tokens.push(String.fromCharCode(...content.subarray(i, end)));
      i = end;
    }
  }
  return tokens;
}

/**
 * A char proc as outline data under `matrix` (the font matrix: `x' = a * x + e`, `y' = d * y + f`, so a flipped matrix
 * such as Chrome's turns glyph space with y down into y up). Null when the glyph is not eligible: it must start with
 * `d1` (once) and then only build paths (`m l c v y re h`), fill them (`f F f*`), drop them (`n`) or nest (`q Q`).
 */
export function readCharProc(content: Uint8Array, matrix: readonly number[]): CharProc | null {
  if (content.length > CHARPROC_MAX) return null;
  if (matrix.length !== 6) return null;
  const tokens = tokenize(content);
  if (!tokens) return null;
  const [a, , , d, e, f] = matrix;
  const px = (x: number): string => fixed(a * x + e, 4);
  const py = (y: number): string => fixed(d * y + f, 4);
  const pt = (x: number, y: number): string => `${px(x)} ${py(y)}`;

  let kept = '';
  let pending = '';
  let evenOdd = false;
  let seenD1 = false;
  let operands: number[] = [];
  let start: [number, number] | null = null;
  let current: [number, number] | null = null;

  for (const token of tokens) {
    if (NUMBER.test(token)) {
      const n = Number(token);
      if (!Number.isFinite(n)) return null;
      operands.push(n);
      continue;
    }
    const count = OPERANDS[token];
    if (count === undefined || !Object.hasOwn(OPERANDS, token)) return null;
    if (operands.length !== count) return null;
    if (token === 'd1') {
      if (seenD1) return null;
      seenD1 = true;
      operands = [];
      continue;
    }
    if (!seenD1) return null;
    const o = operands;
    operands = [];
    switch (token) {
      case 'm':
        pending += `M${pt(o[0], o[1])}`;
        start = current = [o[0], o[1]];
        break;
      case 'l':
        if (!current) return null;
        pending += `L${pt(o[0], o[1])}`;
        current = [o[0], o[1]];
        break;
      case 'c':
        if (!current) return null;
        pending += `C${pt(o[0], o[1])} ${pt(o[2], o[3])} ${pt(o[4], o[5])}`;
        current = [o[4], o[5]];
        break;
      case 'v':
        if (!current) return null;
        pending += `C${pt(current[0], current[1])} ${pt(o[0], o[1])} ${pt(o[2], o[3])}`;
        current = [o[2], o[3]];
        break;
      case 'y':
        if (!current) return null;
        pending += `C${pt(o[0], o[1])} ${pt(o[2], o[3])} ${pt(o[2], o[3])}`;
        current = [o[2], o[3]];
        break;
      case 're': {
        const [x, y, w, h] = o;
        pending += `M${pt(x, y)}L${pt(x + w, y)}L${pt(x + w, y + h)}L${pt(x, y + h)}Z`;
        start = current = [x, y];
        break;
      }
      case 'h':
        if (!current || !start) return null;
        pending += 'Z';
        current = start;
        break;
      case 'f':
      case 'F':
      case 'f*':
        kept += pending;
        if (token === 'f*') evenOdd = true;
        pending = '';
        start = current = null;
        break;
      case 'n':
        pending = '';
        start = current = null;
        break;
      default:
        // q and Q change nothing that matters here.
        break;
    }
  }
  if (!seenD1 || operands.length > 0) return null;
  return { path: kept, evenOdd };
}
