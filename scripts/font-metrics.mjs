// SPDX-License-Identifier: AGPL-3.0-only
// Reads every font in public/fonts/<family>/<style>.ttf and writes src/text/metrics.json: for each
// font its units per em, vertical metrics, underline position and thickness and the advance width of every covered code point, so text
// can be laid out without a browser. Rerun with `node scripts/font-metrics.mjs` after changing fonts.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FONTS = fileURLToPath(new URL('../public/fonts/', import.meta.url));
const OUT = fileURLToPath(new URL('../src/text/metrics.json', import.meta.url));

/**
 * The code points Leaflet lays out: Latin, Latin Extended-A and B, combining diacritical marks,
 * Greek, Cyrillic, general punctuation, currency, numero and trade mark. Fonts may cover more; anything outside these ranges is
 * treated as missing in every font, so every family behaves the same for scripts Leaflet doesn't
 * support yet.
 */
export const RANGES = [
  [0x20, 0x7e],
  [0xa0, 0x24f],
  [0x300, 0x36f],
  [0x370, 0x3ff],
  [0x400, 0x4ff],
  [0x2000, 0x206f],
  [0x20a0, 0x20cf],
  [0x2116, 0x2116],
  [0x2122, 0x2122],
];

/** @param {number} cp */
const inRanges = (cp) => RANGES.some(([a, b]) => cp >= a && cp <= b);

/**
 * Parses the tables layout needs from a TrueType or OpenType font.
 * @param {Uint8Array} bytes
 */
export function readFont(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4);
  /** @type {Record<string, number>} */
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(...bytes.subarray(rec, rec + 4));
    tables[tag] = view.getUint32(rec + 8);
  }
  for (const tag of ['head', 'hhea', 'hmtx', 'cmap', 'OS/2', 'post']) {
    if (tables[tag] === undefined) throw new Error(`missing ${tag} table`);
  }

  const upm = view.getUint16(tables.head + 18);
  const hhea = tables.hhea;
  const ascender = view.getInt16(hhea + 4);
  const descender = view.getInt16(hhea + 6);
  const lineGap = view.getInt16(hhea + 8);
  const numberOfHMetrics = view.getUint16(hhea + 34);

  const os2 = tables['OS/2'];
  const fsSelection = view.getUint16(os2 + 62);
  const typoAscender = view.getInt16(os2 + 68);
  const typoDescender = view.getInt16(os2 + 70);
  const typoLineGap = view.getInt16(os2 + 72);
  const winAscent = view.getUint16(os2 + 74);
  const winDescent = view.getUint16(os2 + 76);

  // The underline: post's position is the centre of the stroke, above the baseline when positive.
  const underlinePosition = view.getInt16(tables.post + 8);
  const underlineThickness = view.getInt16(tables.post + 10);

  /** @param {number} glyph */
  const advance = (glyph) =>
    view.getUint16(tables.hmtx + 4 * Math.min(glyph, numberOfHMetrics - 1));

  /** @type {Map<number, number>} code point to glyph id */
  const cmap = readCmap(view, tables.cmap);
  return {
    upm,
    ascender,
    descender,
    lineGap,
    typoAscender,
    typoDescender,
    typoLineGap,
    winAscent,
    winDescent,
    useTypoMetrics: (fsSelection & 0x80) !== 0,
    underlinePosition,
    underlineThickness,
    cmap,
    advance,
  };
}

/**
 * The Unicode mapping: a format 12 subtable if there is one, else format 4.
 * @param {DataView} view @param {number} base @returns {Map<number, number>}
 */
function readCmap(view, base) {
  const count = view.getUint16(base + 2);
  /** @type {{ format: number, offset: number }[]} */
  const unicode = [];
  for (let i = 0; i < count; i++) {
    const platform = view.getUint16(base + 4 + i * 8);
    const encoding = view.getUint16(base + 6 + i * 8);
    const offset = base + view.getUint32(base + 8 + i * 8);
    if (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) {
      unicode.push({ format: view.getUint16(offset), offset });
    }
  }
  const map = new Map();
  const f12 = unicode.find((t) => t.format === 12);
  if (f12) {
    const groups = view.getUint32(f12.offset + 12);
    for (let g = 0; g < groups; g++) {
      const p = f12.offset + 16 + g * 12;
      const start = view.getUint32(p);
      const end = view.getUint32(p + 4);
      const glyph = view.getUint32(p + 8);
      for (let cp = start; cp <= end; cp++) map.set(cp, glyph + cp - start);
    }
    return map;
  }
  const f4 = unicode.find((t) => t.format === 4);
  if (!f4) throw new Error('no Unicode cmap subtable');
  const o = f4.offset;
  const segs = view.getUint16(o + 6) / 2;
  const ends = o + 14;
  const starts = ends + segs * 2 + 2;
  const deltas = starts + segs * 2;
  const rangeOffsets = deltas + segs * 2;
  for (let s = 0; s < segs; s++) {
    const end = view.getUint16(ends + s * 2);
    const start = view.getUint16(starts + s * 2);
    const delta = view.getInt16(deltas + s * 2);
    const ro = view.getUint16(rangeOffsets + s * 2);
    for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
      let glyph;
      if (ro === 0) glyph = (cp + delta) & 0xffff;
      else {
        const at = rangeOffsets + s * 2 + ro + (cp - start) * 2;
        glyph = view.getUint16(at);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) map.set(cp, glyph);
    }
  }
  return map;
}

/**
 * Metrics for one font file. `runs` lists covered code points as `[first, width, width, ...]`
 * for each run of consecutive code points; widths are in font units (divide by `upm` for ems).
 * `notdef` is the missing glyph's width.
 * @param {Uint8Array} bytes
 */
export function fontMetrics(bytes) {
  const f = readFont(bytes);
  /** @type {number[][]} */
  const runs = [];
  /** @type {number[] | null} */
  let run = null;
  let last = -2;
  const cps = [...f.cmap.keys()].filter(inRanges).sort((a, b) => a - b);
  for (const cp of cps) {
    if (!run || cp !== last + 1) {
      run = [cp];
      runs.push(run);
    }
    run.push(f.advance(/** @type {number} */ (f.cmap.get(cp))));
    last = cp;
  }
  return {
    upm: f.upm,
    ascender: f.ascender,
    descender: f.descender,
    lineGap: f.lineGap,
    typoAscender: f.typoAscender,
    typoDescender: f.typoDescender,
    winAscent: f.winAscent,
    winDescent: f.winDescent,
    useTypoMetrics: f.useTypoMetrics,
    underlinePosition: f.underlinePosition,
    underlineThickness: f.underlineThickness,
    notdef: f.advance(0),
    runs,
  };
}

function main() {
  /** @type {Record<string, ReturnType<typeof fontMetrics>>} */
  const out = {};
  for (const family of readdirSync(FONTS).sort()) {
    const dir = join(FONTS, family);
    if (family === 'LICENSES' || !statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.ttf')) continue;
      const key = `${family}-${file.slice(0, -4)}`;
      out[key] = fontMetrics(new Uint8Array(readFileSync(join(dir, file))));
    }
  }
  // One font per line keeps diffs readable when a single font changes.
  const lines = Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  writeFileSync(OUT, `{\n${lines.join(',\n')}\n}\n`);
  console.log(`Wrote ${OUT} (${lines.length} fonts).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
