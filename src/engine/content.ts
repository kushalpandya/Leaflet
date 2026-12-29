// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A small content stream tokenizer, pure (no MuPDF, so Node and the browser both load it), for redaction's cleanup:
 * replacement text (/ActualText, /Alt, /E) and unused pattern or graphics-state settings that MuPDF's redaction
 * leaves behind, and the names of the resources content uses. Strings, hex strings, comments, nested dictionaries
 * and inline image data are skipped, never read as operators.
 */
import { REPLACEMENT_KEYS } from './pdfobj';

/** PDF white space and delimiters (the comment start `%` among them), shared by the engine's content readers. */
export const isSpace = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
export const isDelimiter = (c: number) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;
const isRegular = (c: number) => !isSpace(c) && !isDelimiter(c);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const INTEGER = /^[+-]?\d+$/;

/** What an operator has before it: a name, a dictionary with where it sits, or anything else. */
type Operand =
  | { kind: 'name'; value: string }
  | { kind: 'dict'; start: number; end: number; replaced: boolean; mcid: string | null }
  | { kind: 'other' };

/** A container being read (`<<` or `[`). A dictionary also follows its keys and values. */
interface Frame {
  kind: 'dict' | 'array';
  start: number;
  /** A dictionary's state: the next top-level name is the value of the key before it. */
  expectValue: boolean;
  key: string | null;
  replaced: boolean;
  mcid: string | null;
  /** After an integer MCID: 1 once it is read, 2 after one more integer (so an `R` would make it a reference). */
  mcidTail: number;
}

const HEX_PAIR = /^[0-9a-fA-F]{2}$/;
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * `/Name` from `at` (the slash), decoded as MuPDF's `asName()` gives it: `#xx` escapes become their
 * byte (`#00`, and a `#` without two hex digits, stay as written), and the bytes are read as UTF-8
 * (an invalid sequence becomes U+FFFD).
 */
function readName(b: Uint8Array, at: number): { value: string; end: number } {
  let i = at + 1;
  const bytes: number[] = [];
  while (i < b.length && isRegular(b[i])) {
    const hex = b[i] === 0x23 && i + 2 < b.length ? String.fromCharCode(b[i + 1], b[i + 2]) : '';
    if (HEX_PAIR.test(hex) && hex !== '00') {
      bytes.push(parseInt(hex, 16));
      i += 3;
    } else {
      bytes.push(b[i]);
      i++;
    }
  }
  return { value: UTF8.decode(new Uint8Array(bytes)), end: i };
}

/**
 * Walks the content, calling `onOperator` for each operator with the (at most two) operands just
 * before it, and `from`, `to`: the bytes from the end of the operator before (so all of its operands)
 * to the end of this one. Returns false when the input ends inside a string, hex string, dictionary or array.
 */
function scan(b: Uint8Array, onOperator: (op: string, operands: Operand[], from: number, to: number) => void): boolean {
  const n = b.length;
  const stack: Frame[] = [];
  let operands: Operand[] = [];
  let i = 0;
  let from = 0;

  /** A finished value: an operand at the top level, else a dictionary's value (or an array's item). */
  const value = (v: Operand, token: string | null) => {
    const top = stack[stack.length - 1];
    if (!top) {
      operands.push(v);
      if (operands.length > 2) operands.shift();
      return;
    }
    if (top.kind !== 'dict') return;
    if (top.expectValue) {
      top.mcidTail = 0;
      if (top.key === 'MCID' && token !== null && INTEGER.test(token)) {
        top.mcid = token;
        top.mcidTail = 1;
      }
      top.expectValue = false;
      top.key = null;
    } else if (top.mcidTail === 1 && token !== null && NUMBER.test(token)) {
      top.mcidTail = 2;
    } else if (top.mcidTail === 2 && token === 'R') {
      // `/MCID 5 0 R` is a reference, not a number a viewer could read here
      top.mcid = null;
      top.mcidTail = 0;
    } else {
      top.mcidTail = 0;
    }
  };

  while (i < n) {
    const c = b[i];
    if (isSpace(c)) {
      i++;
    } else if (c === 0x25) {
      // % comment, to the end of the line
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
    } else if (c === 0x28) {
      // (literal string), with nesting and backslash escapes
      let nest = 0;
      let closed = false;
      for (; i < n; i++) {
        if (b[i] === 0x5c) i++;
        else if (b[i] === 0x28) nest++;
        else if (b[i] === 0x29 && --nest === 0) {
          closed = true;
          break;
        }
      }
      if (!closed) return false;
      i++;
      value({ kind: 'other' }, null);
    } else if (c === 0x3c && b[i + 1] === 0x3c) {
      stack.push({ kind: 'dict', start: i, expectValue: false, key: null, replaced: false, mcid: null, mcidTail: 0 });
      i += 2;
    } else if (c === 0x3e && b[i + 1] === 0x3e) {
      const top = stack[stack.length - 1];
      i += 2;
      if (top && top.kind === 'dict') {
        stack.pop();
        value({ kind: 'dict', start: top.start, end: i, replaced: top.replaced, mcid: top.mcid }, null);
      }
    } else if (c === 0x3c) {
      // <hex string>
      while (i < n && b[i] !== 0x3e) i++;
      if (i >= n) return false;
      i++;
      value({ kind: 'other' }, null);
    } else if (c === 0x5b) {
      stack.push({ kind: 'array', start: i, expectValue: false, key: null, replaced: false, mcid: null, mcidTail: 0 });
      i++;
    } else if (c === 0x5d) {
      i++;
      if (stack.length > 0 && stack[stack.length - 1].kind === 'array') {
        stack.pop();
        value({ kind: 'other' }, null);
      }
    } else if (c === 0x2f) {
      const name = readName(b, i);
      i = name.end;
      const top = stack[stack.length - 1];
      if (top && top.kind === 'dict' && !top.expectValue) {
        top.key = name.value;
        top.expectValue = true;
        top.mcidTail = 0;
        if (REPLACEMENT_KEYS.includes(name.value)) top.replaced = true;
      } else {
        value({ kind: 'name', value: name.value }, null);
      }
    } else if (isDelimiter(c)) {
      // ) { } on their own
      i++;
    } else {
      const start = i;
      while (i < n && isRegular(b[i])) i++;
      // No operator or sensible number is this long; reading it as one would only risk the stack.
      const token = i - start > 64 ? '\0' : String.fromCharCode(...b.subarray(start, i));
      if (stack.length > 0) {
        // inside a dictionary or array: a value (a number, true, false, null, or an R after a reference)
        value({ kind: 'other' }, token);
      } else if (NUMBER.test(token)) {
        value({ kind: 'other' }, token);
      } else {
        onOperator(token, operands, from, i);
        operands = [];
        if (token === 'ID') {
          // inline image data runs to an EI between white space (or the end)
          i++;
          while (i < n && !(isSpace(b[i - 1]) && b[i] === 0x45 && b[i + 1] === 0x49 && (i + 2 >= n || isSpace(b[i + 2])))) i++;
          i += 2;
        }
        from = Math.min(i, n);
      }
    }
  }
  return stack.length === 0;
}

/**
 * The content with every inline property dictionary of a `BDC` or `DP` that holds a top-level
 * `/ActualText`, `/Alt` or `/E` replaced by `<</MCID n>>` (its own integer MCID) or `<<>>`. Every
 * other byte is copied. Null when nothing changes. Throws an `unreadable-content` Error when the
 * content ends inside a string, hex string, dictionary or array: what is left can't be told from
 * replacement text, so the caller must fail rather than treat it as clean.
 */
export function stripReplacementText(content: Uint8Array): Uint8Array | null {
  const edits: { start: number; end: number; text: Uint8Array }[] = [];
  const ok = scan(content, (op, operands) => {
    if (op !== 'BDC' && op !== 'DP') return;
    const last = operands[operands.length - 1];
    if (!last || last.kind !== 'dict' || !last.replaced) return;
    const text = last.mcid === null ? '<<>>' : `<</MCID ${last.mcid}>>`;
    edits.push({ start: last.start, end: last.end, text: new TextEncoder().encode(text) });
  });
  if (!ok) throw new Error('unreadable-content: the content ends inside a string, dictionary or array');
  return applyEdits(content, edits);
}

/** `content` with each edit's bytes replaced by its text (edits in order, not overlapping); null when there are none. */
function applyEdits(content: Uint8Array, edits: { start: number; end: number; text: Uint8Array }[]): Uint8Array | null {
  if (edits.length === 0) return null;
  const size = edits.reduce((s, e) => s + e.text.length - (e.end - e.start), content.length);
  const out = new Uint8Array(size);
  let from = 0;
  let at = 0;
  for (const e of edits) {
    out.set(content.subarray(from, e.start), at);
    at += e.start - from;
    out.set(e.text, at);
    at += e.text.length;
    from = e.end;
  }
  out.set(content.subarray(from), at);
  return out;
}

/** Operators that paint with the fill colour, the stroke colour, both (text, forms, images: taken as both), or neither but the graphics state (a shading). */
const PAINT_FILL = new Set(['f', 'F', 'f*']);
const PAINT_STROKE = new Set(['S', 's']);
const PAINT_BOTH = new Set(['B', 'B*', 'b', 'b*', 'Tj', 'TJ', "'", '"', 'Do', 'ID']);
const PAINT_STATE = new Set(['sh']);
/** Operators that set the fill or the stroke colour (a pattern set before stops applying). */
const SET_FILL = new Set(['sc', 'scn', 'rg', 'g', 'k', 'cs']);
const SET_STROKE = new Set(['SC', 'SCN', 'RG', 'G', 'K', 'CS']);

/**
 * The content with every pattern colour (`/P scn`, `/P SCN`) and every named graphics state (`/GS gs`) that
 * nothing paints with removed, with its operands: one set while no painting operator runs before it stops
 * applying (a `Q` restoring past it, another colour of the same kind, or the content's end). What a box removed
 * leaves these behind (MuPDF drops the painted path, not the state it was painted with), and dropping them
 * lets the pattern or soft mask fall out of the resources. Painting is judged broadly (text, `Do` and inline
 * images count as both fill and stroke; any painting keeps every graphics state set), so a set op is only dropped
 * when it can't change a single pixel. Null when nothing changes. Throws `unreadable-content` when the content
 * can't be tokenized to the end.
 */
export function dropUnpaintedState(content: Uint8Array): Uint8Array | null {
  type Rec = { start: number; end: number; used: boolean };
  // Graphics states set so far as an immutable list, so `q` is O(1) and marking stops at the first one already
  // used (a used node's older nodes were marked by the same walk).
  type GsNode = { rec: Rec; next: GsNode | null };
  type State = { fill: Rec | null; stroke: Rec | null; gs: GsNode | null };
  const recs: Rec[] = [];
  let state: State = { fill: null, stroke: null, gs: null };
  const saved: State[] = [];
  const ok = scan(content, (op, operands, from, to) => {
    const last = operands[operands.length - 1];
    const named = last !== undefined && last.kind === 'name';
    if (op === 'q') saved.push({ ...state });
    else if (op === 'Q') state = saved.pop() ?? { fill: null, stroke: null, gs: null };
    else if (op === 'gs' && named) {
      const rec = { start: from, end: to, used: false };
      recs.push(rec);
      state.gs = { rec, next: state.gs };
    } else if ((op === 'scn' || op === 'SCN') && named) {
      const rec = { start: from, end: to, used: false };
      recs.push(rec);
      if (op === 'scn') state.fill = rec;
      else state.stroke = rec;
    } else if (SET_FILL.has(op)) state.fill = null;
    else if (SET_STROKE.has(op)) state.stroke = null;
    else {
      const fill = PAINT_FILL.has(op) || PAINT_BOTH.has(op);
      const stroke = PAINT_STROKE.has(op) || PAINT_BOTH.has(op);
      if (!fill && !stroke && !PAINT_STATE.has(op)) return;
      if (fill && state.fill) state.fill.used = true;
      if (stroke && state.stroke) state.stroke.used = true;
      for (let g = state.gs; g && !g.rec.used; g = g.next) g.rec.used = true;
    }
  });
  if (!ok) throw new Error('unreadable-content: the content ends inside a string, dictionary or array');
  const space = new Uint8Array([32]);
  return applyEdits(content, recs.filter((r) => !r.used).map((r) => ({ start: r.start, end: r.end, text: space })));
}

export type ContentNames = { xobjects: Set<string>; properties: Set<string>; patterns: Set<string>; states: Set<string>; complete: boolean };

/**
 * The resource names content uses: `xobjects` the operand of `Do`, `properties` the name that is
 * the second operand of `BDC` or `DP` (an inline dictionary names nothing), `patterns` the name
 * operand of `scn` or `SCN`, `states` the operand of `gs`. Names are decoded.
 * `complete` is false when the content ends inside a string, hex string, dictionary or array: the
 * sets then hold only what came before the cut, and must not be used to drop resources.
 */
export function contentNames(content: Uint8Array): ContentNames {
  const xobjects = new Set<string>();
  const properties = new Set<string>();
  const patterns = new Set<string>();
  const states = new Set<string>();
  const complete = scan(content, (op, operands) => {
    const last = operands[operands.length - 1];
    if (!last || last.kind !== 'name') return;
    if (op === 'Do') xobjects.add(last.value);
    else if (op === 'BDC' || op === 'DP') properties.add(last.value);
    else if (op === 'scn' || op === 'SCN') patterns.add(last.value);
    else if (op === 'gs') states.add(last.value);
  });
  return { xobjects, properties, patterns, states, complete };
}
