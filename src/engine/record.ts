// SPDX-License-Identifier: AGPL-3.0-only
// The hidden record of what Leaflet drew on a page: written on save, read and stripped on open.
// It lives in the page's /PieceInfo /Leaflet /Private, a stream of JSON. A page is restorable only
// while its record still describes it: the two streams Leaflet added are still the first and last
// of /Contents (checked by fingerprint) and the page's rotation and box are as they were.
import { ColorSpace, Image, Matrix, PDFDocument, Pixmap, Rect, type PDFObject, type PDFPage } from 'mupdf';
import { IMAGE_MAX_SIDE } from './geometry';
import { roundTo } from './numbers';
import { inflatedSize } from './inflate';
import { isRecord, parseObject } from './objects';
import { copyOf, direct } from './pdfobj';
import { sha256Hex } from './sha256';
import { TaggingError, untagPage } from './structure';
import type { PageObject, PageSize, RestorablePage, RestoredImage } from './types';

export const RECORD_VERSION = 1;
/** The longest record (decoded) that is read; a longer one is ignored. */
export const RECORD_MAX_BYTES = 1_000_000;
/** The longest decoded first /Contents stream (the `q`s) and last one (Leaflet's drawing) that are read; a longer one leaves the page as ordinary content. */
export const RECORD_HEAD_MAX = 1_000_000;
export const RECORD_TAIL_MAX = 64_000_000;

/**
 * What a page's record holds. `before` and `after` are the SHA-256 (lowercase hex) of the decoded
 * bytes of the first and last /Contents streams Leaflet added, `fonts` the names it added to the
 * page's /Font dictionary, `xobjects` the resource name (`LeafletImg<n>`, in /XObject) of each image
 * object's picture by object id, and `struct` whether it also added structure elements for the
 * objects. Records written before pictures existed have no `xobjects`: they read as none. `gstates` is
 * the names (`LeafletGS<n>`, in /ExtGState) of the Multiply blend state it added, none or one; records
 * written before text marks and highlighters have none: they read as none.
 */
export type PageRecord = {
  v: 1;
  objects: Omit<PageObject, 'page'>[];
  page: { rotate: 0 | 90 | 180 | 270; box: [number, number, number, number] };
  before: string;
  after: string;
  fonts: string[];
  xobjects: Record<string, string>;
  gstates: string[];
  struct: boolean;
};

/** The page's rotation from its transform: where user space x points once shown (y down). */
function rotationOf([a, b]: Matrix): PageSize['rotate'] {
  if (a > 0.5) return 0;
  if (b > 0.5) return 90;
  if (a < -0.5) return 180;
  return 270;
}

/** The page as shown: size in points after /Rotate, the rotation, and the shown box in user space. */
export function pageGeometry(page: PDFPage): PageSize {
  // Bounds already account for /Rotate.
  const bounds = page.getBounds();
  const [x0, y0, x1, y1] = bounds;
  // The transform maps user space to the page as shown; its inverse gives the shown box in user space.
  const ctm = page.getTransform();
  const [ux0, uy0, ux1, uy1] = Rect.transform(bounds, Matrix.invert(ctm));
  return {
    width: roundTo(x1 - x0, 2),
    height: roundTo(y1 - y0, 2),
    rotate: rotationOf(ctm),
    box: [roundTo(ux0, 2), roundTo(uy0, 2), roundTo(ux1, 2), roundTo(uy1, 2)],
  };
}

/** `D:YYYYMMDDHHmmSSZ`, the PDF date form, for now. */
function pdfDate(): string {
  return `D:${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}Z`;
}

/** The page's /PieceInfo as a dictionary of its own (so a dictionary shared with another page is never changed), without Leaflet's entry. */
function ownPieceInfo(doc: PDFDocument, page: PDFObject): PDFObject {
  return copyOf(doc, page.get('PieceInfo'), (k) => k !== 'Leaflet');
}

/** Writes `record` as the page's /PieceInfo /Leaflet (keeping other applications' entries) and stamps /LastModified. */
export function writeRecord(doc: PDFDocument, page: PDFObject, record: PageRecord): void {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  // A record that would be ignored on reading isn't worth the bytes: the page simply stays drawn content.
  if (bytes.length > RECORD_MAX_BYTES) return;
  const date = doc.newString(pdfDate());
  const entry = doc.newDictionary();
  entry.put('LastModified', date);
  entry.put('Private', doc.addStream(bytes, {}));
  const info = ownPieceInfo(doc, page);
  info.put('Leaflet', entry);
  page.put('PieceInfo', info);
  page.put('LastModified', date);
}

/** The most raw (still filtered) bytes a stream may have for `max` decoded ones: room for stored deflate blocks. */
export const rawMax = (max: number): number => max + Math.ceil(max / 1000) + 1024;

/** True when the stream's only filter is one /FlateDecode with no parameters (MuPDF also reads /F and /DP in place of the full keys). */
function plainFlate(stream: PDFObject): boolean {
  if (!direct(stream.get('F')).isNull() || !direct(stream.get('DP')).isNull() || !direct(stream.get('DecodeParms')).isNull()) return false;
  const filters = filtersOf(stream);
  return filters !== null && filters.length === 1 && filters[0] === 'FlateDecode';
}

/**
 * The decoded bytes of a stream, or null when they are (or might be) longer than `max`. Nothing is
 * decoded before it is known to be small: the dictionary's /Length and the raw bytes are checked
 * against `rawMax(max)`, the filter must be absent or one plain /FlateDecode, and a Flate stream's
 * inflated size is counted (`inflatedSize`, which keeps no output) before MuPDF's own decode runs.
 * Any other filter is null: Leaflet, MuPDF and Chrome write Flate, so a stream another
 * application encoded differently is not read (a page stays ordinary content, a Type 3 font is not reused).
 */
export function boundedDecode(stream: PDFObject, max: number): Uint8Array | null {
  const length = direct(stream.get('Length'));
  if (length.isNumber() && length.asNumber() > rawMax(max)) return null;
  const hasFilter = !direct(stream.get('Filter')).isNull() || !direct(stream.get('F')).isNull();
  if (hasFilter && !plainFlate(stream)) return null;
  const raw = stream.readRawStream();
  try {
    if (raw.getLength() > rawMax(max)) return null;
    if (!hasFilter) {
      if (raw.getLength() > max) return null;
    } else if (inflatedSize(raw.asUint8Array(), max) === null) {
      return null;
    }
  } finally {
    raw.destroy();
  }
  const buf = stream.readStream();
  try {
    return buf.getLength() > max ? null : buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

/** The record's fields once checked, or null when anything is missing or of the wrong kind. The objects are parsed (page 0). */
function checked(value: unknown): { record: PageRecord; objects: PageObject[] } | null {
  if (!isRecord(value) || value.v !== RECORD_VERSION) return null;
  const { objects, page, before, after, fonts, struct } = value;
  // Only names Leaflet gives its pictures are ever removed from a page, and every picture object needs one.
  const xobjects = value.xobjects ?? {};
  if (!isRecord(xobjects) || !Object.values(xobjects).every((n) => typeof n === 'string' && /^LeafletImg\d+$/.test(n))) return null;
  // Likewise only names Leaflet gives its graphics states; a record from before them has none.
  const gstates = value.gstates ?? [];
  if (!Array.isArray(gstates) || !gstates.every((n) => typeof n === 'string' && /^LeafletGS\d+$/.test(n))) return null;
  if (!Array.isArray(objects) || !isRecord(page)) return null;
  if (typeof before !== 'string' || typeof after !== 'string' || typeof struct !== 'boolean') return null;
  // Only names Leaflet gives its fonts are ever removed from a page.
  if (!Array.isArray(fonts) || !fonts.every((f) => typeof f === 'string' && /^Leaflet\d+$/.test(f))) return null;
  const parsed: PageObject[] = [];
  for (const o of objects) {
    const p = parseObject(o);
    // Boxes are never recorded: after a save they are permanent content, so a record naming one isn't Leaflet's.
    if (!p || p.type === 'redact') return null;
    if (p.type === 'image' && !Object.hasOwn(xobjects, p.id)) return null;
    parsed.push(p);
  }
  const { rotate, box } = page;
  if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) return null;
  if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const record: PageRecord = {
    v: 1,
    objects: parsed.map(({ page: _page, ...rest }) => rest),
    page: { rotate, box: box as PageRecord['page']['box'] },
    before,
    after,
    fonts: fonts as string[],
    xobjects: xobjects as Record<string, string>,
    gstates: gstates as string[],
    struct,
  };
  return { record, objects: parsed };
}

/** The most distinct pictures (XObjects) a document restores, and the most pixels (width times height) of them all. */
export const MAX_RESTORED_PICTURES = 64;
export const MAX_RESTORED_PIXELS = 64_000_000;

/** One picture a page's record names: its resource name, its XObject's object number, the hash the record claims for it, and its size in pixels. */
type Picture = { name: string; num: number; hash: string; pixels: number };

/** What a record read comes to: the record, its objects (`page` set) and the distinct pictures its image objects name. */
type Found = { record: PageRecord; objects: PageObject[]; pictures: Picture[] };

/**
 * The page's record and objects when the record is valid and still describes the page, else null.
 * Never throws. `usable` remembers, per XObject object number, how many pixels a picture is (null:
 * not one Leaflet would read back), so a picture many pages or objects share is looked at once.
 * With `checking` false (the document's picture budget is used up) a picture not already in `usable`
 * isn't looked at: the page isn't restorable, since it couldn't fit the budget anyway.
 */
function readRecord(doc: PDFDocument, index: number, usable = new Map<number, number | null>(), checking = true): Found | null {
  try {
    const page = doc.findPage(index);
    // A stream is only a stream through its reference, so these are not resolved.
    const stream = page.get('PieceInfo', 'Leaflet', 'Private');
    if (!stream.isStream()) return null;
    const json = boundedDecode(stream, RECORD_MAX_BYTES);
    if (!json) return null;
    const found = checked(JSON.parse(new TextDecoder().decode(json)));
    if (!found) return null;

    const contents = direct(page.get('Contents'));
    if (!contents.isArray() || contents.length < 2) return null;
    const first = contents.get(0);
    const last = contents.get(contents.length - 1);
    if (!first.isStream() || !last.isStream()) return null;
    const head = boundedDecode(first, RECORD_HEAD_MAX);
    const tail = boundedDecode(last, RECORD_TAIL_MAX);
    if (!head || !tail) return null;
    if (sha256Hex(head) !== found.record.before || sha256Hex(tail) !== found.record.after) return null;

    const loaded = doc.loadPage(index);
    try {
      const { rotate, box } = pageGeometry(loaded);
      const want = found.record.page;
      if (rotate !== want.rotate || box.some((n, i) => n !== want.box[i])) return null;
    } finally {
      loaded.destroy();
    }
    const pictures = picturesOf(page, found, usable, checking);
    if (!pictures) return null;
    return { record: found.record, objects: found.objects.map((o) => ({ ...o, page: index })), pictures };
  } catch {
    return null;
  }
}

/**
 * The distinct pictures of the page's image objects, or null when one can't be read back. Every
 * picture the record names must still be an image XObject of a size the editor could have stored,
 * and hashes and XObjects must pair one to one: two claimed hashes for one XObject, or one hash for
 * two XObjects, is never what Leaflet wrote. A page naming more than MAX_RESTORED_PICTURES is out.
 */
function picturesOf(page: PDFObject, found: { record: PageRecord; objects: PageObject[] }, usable: Map<number, number | null>, checking: boolean): Picture[] | null {
  const byName = new Map<string, Picture>();
  const byHash = new Map<string, number>();
  const byNum = new Map<number, Picture>();
  for (const o of found.objects) {
    if (o.type !== 'image') continue;
    const name = found.record.xobjects[o.id];
    let picture = byName.get(name);
    if (!picture) {
      if (byName.size >= MAX_RESTORED_PICTURES) return null;
      const x = xobjectOf(page, name);
      if (!x || !x.isIndirect()) return null;
      const num = x.asIndirect();
      if (!usable.has(num)) {
        if (!checking) return null;
        usable.set(num, pixelsOf(x));
      }
      const pixels = usable.get(num);
      if (pixels === null || pixels === undefined) return null;
      picture = { name, num, hash: o.image, pixels };
      byName.set(name, picture);
    }
    // One hash for one XObject, whatever names or objects it goes by.
    if (picture.hash !== o.image) return null;
    if ((byHash.get(o.image) ?? picture.num) !== picture.num) return null;
    if ((byNum.get(picture.num)?.hash ?? o.image) !== o.image) return null;
    byHash.set(o.image, picture.num);
    byNum.set(picture.num, picture);
  }
  return [...byNum.values()];
}

/** The page's /Resources /XObject entry `name` (a reference, so a stream stays one), or null. */
function xobjectOf(page: PDFObject, name: string): PDFObject | null {
  const resources = direct(page.getInheritable('Resources'));
  if (!resources.isDictionary()) return null;
  const xobjects = direct(resources.get('XObject'));
  if (!xobjects.isDictionary()) return null;
  const entry = xobjects.get(name);
  return entry.isStream() ? entry : null;
}

/** A whole number of pixels from 1 to `IMAGE_MAX_SIDE`, or null. */
function side(v: PDFObject): number | null {
  if (!v.isNumber()) return null;
  const n = v.asNumber();
  return Number.isInteger(n) && n >= 1 && n <= IMAGE_MAX_SIDE ? n : null;
}

/** An image dictionary's `/Width` and `/Height` when both are within the limit, else null. */
function sizeOf(x: PDFObject): { width: number; height: number } | null {
  const width = side(x.get('Width'));
  const height = side(x.get('Height'));
  return width === null || height === null ? null : { width, height };
}

/** Keys MuPDF reads in place of the full ones (the inline image abbreviations), which Leaflet never writes. */
const ABBREVIATED = ['F', 'DP', 'CS', 'W', 'H', 'BPC', 'D', 'IM', 'I'];

/** The longest ICC profile stream (as stored) that is looked at: MuPDF's own are about 2.3 KB. */
const PROFILE_MAX_BYTES = 8192;

let known: Map<number, string> | null = null;

/**
 * The ICC profiles MuPDF writes for its device spaces, by component count, as the SHA-256 of their
 * decoded bytes. MuPDF adds one to every image it embeds (an `/ICCBased` colour space), so these are
 * the only profiles of Leaflet's own pictures; they are got by embedding a pixel of each kind.
 */
function knownProfiles(): Map<number, string> {
  if (known) return known;
  const out = new Map<number, string>();
  const scratch = new PDFDocument();
  try {
    for (const [space, n] of [[ColorSpace.DeviceRGB, 3], [ColorSpace.DeviceGray, 1]] as const) {
      const pixmap = new Pixmap(space, [0, 0, 1, 1], false);
      try {
        const image = new Image(pixmap);
        try {
          const ref = scratch.addImage(image);
          try {
            const hash = profileHash(ref.get('ColorSpace'), n);
            if (hash) out.set(n, hash);
          } finally {
            ref.destroy();
          }
        } finally {
          image.destroy();
        }
      } finally {
        pixmap.destroy();
      }
    }
  } finally {
    scratch.destroy();
  }
  return (known = out);
}

/** The SHA-256 of an `[/ICCBased <stream>]` space's decoded profile (a short one, with `/N` as `n`), or null when it isn't one. */
function profileHash(space: PDFObject, n: number): string | null {
  const array = direct(space);
  if (!array.isArray() || array.length !== 2) return null;
  const kind = direct(array.get(0));
  const profile = array.get(1); // a stream only through its reference
  if (!kind.isName() || kind.asName() !== 'ICCBased' || !profile.isStream()) return null;
  const components = profile.get('N');
  if (!components.isNumber() || components.asNumber() !== n) return null;
  // MuPDF writes a profile plain or deflated, so nothing else is decoded here.
  const filters = filtersOf(profile);
  if (!filters || filters.length > 1 || (filters.length === 1 && filters[0] !== 'FlateDecode' && filters[0] !== 'Fl')) return null;
  const raw = profile.readRawStream();
  try {
    if (raw.getLength() > PROFILE_MAX_BYTES) return null;
  } finally {
    raw.destroy();
  }
  const bytes = profile.readStream();
  try {
    return sha256Hex(bytes.asUint8Array().slice());
  } finally {
    bytes.destroy();
  }
}

/** True when the colour space is a device space by name, or the ICC profile MuPDF itself writes for one. */
function plainSpace(space: PDFObject): boolean {
  const name = direct(space);
  if (name.isName()) return ['DeviceRGB', 'DeviceGray', 'DeviceCMYK'].includes(name.asName());
  for (const [n, hash] of knownProfiles()) if (profileHash(space, n) === hash) return true;
  return false;
}

/**
 * True when the image dictionary has only what Leaflet writes: no abbreviated keys, no `/Mask`
 * (MuPDF decodes a `/Mask` stream at its own size), and a device colour space, by name or as the
 * ICC profile MuPDF embeds with every image (any other profile or stream-based space is loaded with
 * no bound), which a soft mask may leave out.
 */
function plainImage(x: PDFObject, spaceRequired: boolean): boolean {
  if (ABBREVIATED.some((key) => !x.get(key).isNull()) || !x.get('Mask').isNull()) return false;
  const space = x.get('ColorSpace');
  return space.isNull() ? !spaceRequired : plainSpace(space);
}

/** True when the stream is an image XObject no larger than `IMAGE_MAX_SIDE` on a side, and so is its soft mask (the size MuPDF will decode them at), both plain (see `plainImage`). A soft mask has no soft mask of its own. */
function isImage(x: PDFObject): boolean {
  const subtype = x.get('Subtype');
  if (!subtype.isName() || subtype.asName() !== 'Image') return false;
  if (!sizeOf(x) || !plainImage(x, true)) return false;
  const mask = x.get('SMask');
  if (mask.isNull()) return true;
  return mask.isStream() && sizeOf(mask) !== null && plainImage(mask, false) && mask.get('SMask').isNull();
}

/** Filters that only compress samples: the image's size is the dictionary's, so the decode is bounded by it. */
const SAMPLE_FILTERS = new Set([
  'FlateDecode',
  'Fl',
  'LZWDecode',
  'LZW',
  'RunLengthDecode',
  'RL',
  'ASCIIHexDecode',
  'AHx',
  'ASCII85Decode',
  'A85',
  // MuPDF writes a soft mask with only fully opaque and fully transparent pixels as 1-bit fax data.
  'CCITTFaxDecode',
  'CCF',
]);

/** Decode parameters (predictor and fax row sizes) that make a filter allocate rows: each kept within what a picture of at most `IMAGE_MAX_SIDE` needs. */
const PARAM_LIMITS: Record<string, number> = { Columns: IMAGE_MAX_SIDE, Rows: IMAGE_MAX_SIDE, Colors: 4, BitsPerComponent: 16 };

/** True when the stream's /DecodeParms (a dictionary, or one per filter) set no row size, colour count or depth beyond the limits. */
function boundedParams(x: PDFObject): boolean {
  const parms = direct(x.get('DecodeParms'));
  if (parms.isNull()) return true;
  const entries = parms.isArray() ? Array.from({ length: parms.length }, (_, i) => direct(parms.get(i))) : [parms];
  return entries.every((e) => {
    if (e.isNull()) return true;
    if (!e.isDictionary()) return false;
    return Object.entries(PARAM_LIMITS).every(([key, max]) => {
      const v = direct(e.get(key));
      return v.isNull() || (v.isNumber() && Number.isInteger(v.asNumber()) && v.asNumber() >= 1 && v.asNumber() <= max);
    });
  });
}

/** The most filters a picture or soft mask may chain. */
const MAX_FILTERS = 2;

/** The names in a stream's /Filter (a name or an array of names); null when it has an entry that isn't a name. */
function filtersOf(x: PDFObject): string[] | null {
  const filter = direct(x.get('Filter'));
  if (filter.isNull()) return [];
  // Leaflet writes at most one; a chain of more is only ever there to make a decoder work harder.
  if (filter.isArray() && filter.length > MAX_FILTERS) return null;
  const entries = filter.isArray() ? Array.from({ length: filter.length }, (_, i) => direct(filter.get(i))) : [filter];
  return entries.every((e) => e.isName()) ? entries.map((e) => e.asName()) : null;
}

/** True when every filter of the stream only compresses samples, within bounded parameters (an image with none is raw samples). */
function boundedFilters(x: PDFObject): boolean {
  const filters = filtersOf(x);
  return filters !== null && filters.every((f) => SAMPLE_FILTERS.has(f)) && boundedParams(x);
}

/** True when the image's only filter is DCTDecode (its raw stream is then a JPEG file). */
function isJpeg(x: PDFObject): boolean {
  const filters = filtersOf(x);
  return filters !== null && filters.length === 1 && filters[0] === 'DCTDecode' && direct(x.get('SMask')).isNull();
}

/** The pixel size a JPEG file declares in its first start-of-frame marker, or null when there is none. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
    } else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2; // markers with no length
    } else {
      const length = (b[i + 2] << 8) | b[i + 3];
      const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (sof) {
        if (i + 8 >= b.length) return null;
        return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      if (marker === 0xd9 || marker === 0xda || length < 2) return null; // end of image, or the scan: no frame header came
      i += 2 + length;
    }
  }
  return null;
}

/**
 * The picture's size in pixels when it is one Leaflet reads back, else null: an image XObject
 * (see `isImage`) that is either a JPEG whose frame header says what the dictionary does, so the
 * size is the bounded one, or plain samples, whose decoded size is the dictionary's (a filter with
 * its own size, a JPEG that disagrees, parameters beyond the limits all fail). Reads no pixels.
 */
function pixelsOf(x: PDFObject): number | null {
  try {
    if (!isImage(x)) return null;
    const size = sizeOf(x);
    if (!size) return null;
    if (isJpeg(x)) {
      const raw = x.readRawStream();
      try {
        const frame = jpegSize(raw.asUint8Array());
        if (!frame || frame.width !== size.width || frame.height !== size.height) return null;
      } finally {
        raw.destroy();
      }
    } else {
      const mask = x.get('SMask'); // as stored: a stream is only a stream through its reference
      if (!boundedFilters(x) || (mask.isStream() && !boundedFilters(mask))) return null;
    }
    return size.width * size.height;
  } catch {
    return null;
  }
}

/**
 * The picture's bytes: the JPEG as embedded, or a sample image decoded (with its /SMask as alpha)
 * and encoded as PNG. Only for a picture `pixelsOf` accepted; throws when it can't be read.
 */
function readImage(doc: PDFDocument, x: PDFObject): Omit<RestoredImage, 'hash'> {
  if (isJpeg(x)) {
    const raw = x.readRawStream();
    try {
      return { type: 'image/jpeg', bytes: raw.asUint8Array().slice() };
    } finally {
      raw.destroy();
    }
  }
  const image = doc.loadImage(x);
  try {
    const colour = image.toPixmap();
    try {
      const maskImage = image.getMask();
      try {
        const maskPixels = maskImage ? maskImage.toPixmap() : null;
        try {
          return { type: 'image/png', bytes: pngOf(colour, maskPixels) };
        } finally {
          maskPixels?.destroy();
        }
      } finally {
        maskImage?.destroy();
      }
    } finally {
      colour.destroy();
    }
  } finally {
    image.destroy();
  }
}

/** `colour` (any colour space) with `mask` (grey, any size) as alpha, as PNG bytes. */
function pngOf(colour: Pixmap, mask: Pixmap | null): Uint8Array {
  const rgb = colour.convertToColorSpace(ColorSpace.DeviceRGB, false);
  try {
    const width = rgb.getWidth();
    const height = rgb.getHeight();
    const out = new Pixmap(ColorSpace.DeviceRGB, [0, 0, width, height], mask !== null);
    try {
      const src = rgb.getPixels();
      // Samples per pixel (colour and alpha) and bytes per row.
      const n = rgb.getNumberOfComponents();
      const stride = rgb.getStride();
      const dst = out.getPixels();
      const dn = out.getNumberOfComponents();
      const dstride = out.getStride();
      const m = mask?.getPixels();
      const mw = mask?.getWidth() ?? 0;
      const mh = mask?.getHeight() ?? 0;
      const mn = mask?.getNumberOfComponents() ?? 0;
      const mstride = mask?.getStride() ?? 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const s = y * stride + x * n;
          const d = y * dstride + x * dn;
          // MuPDF pixmaps hold colour premultiplied by alpha, while the PDF's colour and soft mask are
          // separate. Rounding up keeps the colour MuPDF unmultiplies when writing the PNG at the one
          // the PDF holds (rounding to nearest would lose a step to each of its truncations).
          const a = m ? m[Math.min(mh - 1, Math.floor((y * mh) / height)) * mstride + Math.min(mw - 1, Math.floor((x * mw) / width)) * mn] : 255;
          for (let c = 0; c < 3; c++) dst[d + c] = a === 255 ? src[s + c] : Math.ceil((src[s + c] * a) / 255);
          if (m) dst[d + 3] = a;
        }
      }
      return out.asPNG();
    } finally {
      out.destroy();
    }
  } finally {
    rgb.destroy();
  }
}

/** What `readPictures` remembers across calls for one document: the XObjects already handed over, and how many pixels they were. */
export type PictureLedger = { done: Set<number>; pixels: number };

export function newPictureLedger(): PictureLedger {
  return { done: new Set(), pixels: 0 };
}

/**
 * The pictures of `pages` (each must be restorable, else it is skipped), decoded once per XObject
 * object number for the document: one already in `ledger` is not returned again. Each is keyed by
 * the hash its record claims (which `findRestorable` made one to one with the XObject). Nothing is
 * changed in the document, and the ledger only when every picture was read: a failure throws and
 * leaves it as it was. Past MAX_RESTORED_PICTURES or MAX_RESTORED_PIXELS in all it throws too, which
 * only a caller asking for pages `findRestorable` didn't report can reach.
 */
export function readPictures(doc: PDFDocument, pages: number[], ledger: PictureLedger): RestoredImage[] {
  const out: RestoredImage[] = [];
  const fresh = new Map<number, number>();
  let pixels = ledger.pixels;
  for (const index of new Set(pages)) {
    const found = readRecord(doc, index);
    if (!found) continue;
    const page = doc.findPage(index);
    for (const picture of found.pictures) {
      if (ledger.done.has(picture.num) || fresh.has(picture.num)) continue;
      pixels += picture.pixels;
      if (ledger.done.size + fresh.size >= MAX_RESTORED_PICTURES || pixels > MAX_RESTORED_PIXELS) throw new Error('The document holds too many pictures to restore');
      const x = xobjectOf(page, picture.name);
      if (!x) throw new Error('The picture is missing');
      out.push({ hash: picture.hash, ...readImage(doc, x) });
      fresh.set(picture.num, picture.pixels);
    }
  }
  for (const num of fresh.keys()) ledger.done.add(num);
  ledger.pixels = pixels;
  return out;
}

/**
 * The pages whose record is valid and whose drawing is intact, with their objects (`page` set).
 * Reads only, and never decodes a picture (see `readPictures`): it checks, from the dictionaries,
 * that each is one Leaflet could have written. A page whose pictures would take the document past
 * MAX_RESTORED_PICTURES distinct pictures or MAX_RESTORED_PIXELS pixels, or whose hashes and
 * XObjects don't pair one to one with an earlier page's, stays ordinary content. An id already
 * used by an earlier page (a page another app duplicated shares its streams and record) becomes
 * `<id>-p<page>` (page 1-based), then `-2`, `-3` while still taken. `usable` is the picture checks
 * made so far, by object number (a test passes its own to see which pictures were looked at).
 */
export function findRestorable(doc: PDFDocument, usable = new Map<number, number | null>()): RestorablePage[] {
  const out: RestorablePage[] = [];
  const used = new Set<string>();
  const byHash = new Map<string, number>();
  const byNum = new Map<number, Picture>();
  let pixels = 0;
  const count = doc.countPages();
  for (let i = 0; i < count; i++) {
    // Once the budget is used up no picture is looked at any more: a later page with one isn't restorable.
    const found = readRecord(doc, i, usable, byNum.size < MAX_RESTORED_PICTURES && pixels < MAX_RESTORED_PIXELS);
    if (!found) continue;
    // Hashes and XObjects pair one to one across the document, and the pictures fit the budget.
    const fresh = found.pictures.filter((p) => !byNum.has(p.num));
    const paired = found.pictures.every((p) => (byHash.get(p.hash) ?? p.num) === p.num && (byNum.get(p.num)?.hash ?? p.hash) === p.hash);
    const freshPixels = fresh.reduce((sum, p) => sum + p.pixels, 0);
    if (!paired || byNum.size + fresh.length > MAX_RESTORED_PICTURES || pixels + freshPixels > MAX_RESTORED_PIXELS) continue;
    for (const p of found.pictures) {
      byHash.set(p.hash, p.num);
      byNum.set(p.num, p);
    }
    pixels += freshPixels;
    const objects = found.objects.map((o) => {
      let id = o.id;
      if (used.has(id)) {
        const base = `${o.id}-p${i + 1}`;
        id = base;
        for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      }
      used.add(id);
      return id === o.id ? o : { ...o, id };
    });
    out.push({ page: i, objects });
  }
  return out;
}

/**
 * Takes Leaflet's drawing back out of each restorable page of `pages` (others are skipped): the first and last
 * /Contents streams, the record's fonts, pictures and graphics states, and the record itself; its structure elements
 * too when the record says it tagged them (best effort). Dictionaries and arrays are replaced with copies, since an
 * app that duplicated the page shares them with its twin.
 */
export function stripPages(doc: PDFDocument, pages: number[]): void {
  for (const index of new Set(pages)) {
    const found = readRecord(doc, index);
    if (!found) continue;
    const page = doc.findPage(index);
    if (found.record.struct) {
      try {
        untagPage(doc, page);
      } catch (e) {
        // Elements that can't be taken out stay, pointing at marked content that is gone: harmless, and no reason to fail.
        if (!(e instanceof TaggingError)) throw e;
      }
    }

    const old = direct(page.get('Contents'));
    const contents = doc.newArray();
    for (let i = 1; i < old.length - 1; i++) contents.push(old.get(i));
    page.put('Contents', contents);

    const inherited = direct(page.getInheritable('Resources'));
    if (inherited.isDictionary()) {
      const resources = copyOf(doc, inherited);
      resources.put('Font', copyOf(doc, inherited.get('Font'), (k) => !found.record.fonts.includes(k)));
      const names = Object.values(found.record.xobjects);
      const drawn = direct(inherited.get('XObject'));
      if (names.length > 0 && drawn.isDictionary()) {
        const xobjects = doc.newDictionary();
        let left = 0;
        drawn.forEach((v, k) => {
          if (names.includes(String(k))) return;
          xobjects.put(k, v);
          left++;
        });
        if (left > 0) resources.put('XObject', xobjects);
        else resources.delete('XObject');
      }
      const stateNames = found.record.gstates;
      const states = direct(inherited.get('ExtGState'));
      if (stateNames.length > 0 && states.isDictionary()) {
        const kept = doc.newDictionary();
        let left = 0;
        states.forEach((v, k) => {
          if (stateNames.includes(String(k))) return;
          kept.put(k, v);
          left++;
        });
        if (left > 0) resources.put('ExtGState', kept);
        else resources.delete('ExtGState');
      }
      page.put('Resources', resources);
    }

    dropRecord(doc, page);
  }
}

/** Removes the page's /PieceInfo /Leaflet, and /PieceInfo itself when nothing else is left in it. */
function dropRecord(doc: PDFDocument, page: PDFObject): void {
  if (page.get('PieceInfo', 'Leaflet').isNull()) return;
  const info = ownPieceInfo(doc, page);
  let empty = true;
  info.forEach(() => {
    empty = false;
  });
  if (empty) page.delete('PieceInfo');
  else page.put('PieceInfo', info);
}

/** Removes every page's Leaflet record, valid or not: a save writes fresh ones for the pages it draws. */
export function removeRecords(doc: PDFDocument): void {
  const count = doc.countPages();
  for (let i = 0; i < count; i++) dropRecord(doc, doc.findPage(i));
}
