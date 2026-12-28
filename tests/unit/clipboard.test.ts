// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  PASTE_STEP,
  PAYLOAD_MAX,
  canCopy,
  copyableObject,
  fromBase64,
  placeCopy,
  plainTextOf,
  payloadHtml,
  readPayload,
  toBase64,
  type Payload,
} from '../../src/edit/clipboard';
import { rotatedBounds } from '../../src/engine/geometry';
import type { CommentObject, ImageObject, InkObject, LineObject, MarkupObject, PageObject, PenObject, RedactObject, ShapeObject, TextObject } from '../../src/engine/types';
import type { TextStyle } from '../../src/text/layout';

const STYLE: TextStyle = { font: 'arimo', bold: false, italic: false, size: 14, align: 'left', underline: false };
const HASH = 'a'.repeat(64);
const PAGE = { width: 600, height: 800 };

const text: TextObject = { id: 't1', type: 'text', page: 2, x: 40, y: 50, width: null, text: 'Hello\nWörld \u2603', style: STYLE, color: '#2A1E17' };
const fixedText: TextObject = { ...text, id: 't2', width: 200 };
const comment: CommentObject = {
  id: 'c1', type: 'comment', page: 2, x: 100, y: 120, width: 160, text: 'Note', style: STYLE, color: '#2A1E17', fill: '#FFF4C2', tailX: 90, tailY: 160,
};
const image: ImageObject = { id: 'i1', type: 'image', page: 2, x: 30, y: 40, width: 120, height: 60, rotation: 0, image: HASH, signature: false };
const ink: InkObject = {
  id: 'k1', type: 'ink', page: 2, x: 30, y: 40, width: 100, height: 40, rotation: 15, color: '#2A1E17',
  strokes: [{ points: [[0.1, 0.2, 0.5], [0.5, 0.6, 0.7], [0.9, 0.3, 0.2]] }],
};
const shape: ShapeObject = { id: 's1', type: 'shape', page: 2, kind: 'ellipse', x: 30, y: 40, width: 80, height: 50, rotation: 0, stroke: '#B3261E', thickness: 2, fill: null };
const line: LineObject = { id: 'l1', type: 'line', page: 2, arrow: true, x1: 100, y1: 100, x2: 200, y2: 150, stroke: '#B3261E', thickness: 2 };
const pen: PenObject = {
  id: 'p1', type: 'pen', page: 2, x: 30, y: 40, width: 100, height: 40, rotation: 0, highlighter: true, color: '#FFE45C', thickness: 12,
  strokes: [{ points: [[0, 0.5, 0.5], [1, 0.5, 0.5]] }],
};
const redact: RedactObject = { id: 'r1', type: 'redact', page: 2, kind: 'redact', x: 50, y: 60, width: 100, height: 20, fill: '#000000' };
const whiteout: RedactObject = { id: 'w1', type: 'redact', page: 2, kind: 'whiteout', x: 50, y: 60, width: 100, height: 20, fill: '#FFFFFF' };
const markup: MarkupObject = { id: 'm1', type: 'markup', page: 2, kind: 'highlight', color: '#FFE45C', quads: [[0, 0, 10, 0, 0, 10, 10, 10]] };

const unpaged = (o: PageObject) => {
  const { page: _page, ...rest } = o;
  return rest;
};
const payload = (object: PageObject, extra: Partial<Payload> = {}): Payload => ({ copyId: 'copy-1', object: unpaged(object), fromPage: 2, ...extra });

/** The data-payload attribute's JSON, edited, and the HTML put back together. */
function withJson(html: string, edit: (json: Record<string, any>) => void): string {
  return html.replace(/data-payload="([^"]*)"/, (_m, b64: string) => {
    const json = JSON.parse(new TextDecoder().decode(fromBase64(b64)!));
    edit(json);
    return `data-payload="${toBase64(new TextEncoder().encode(JSON.stringify(json)))}"`;
  });
}

/** Same, but from a raw JSON string (for values JSON.stringify can't write, such as 1e999). */
function withRawJson(html: string, raw: (json: string) => string): string {
  return html.replace(/data-payload="([^"]*)"/, (_m, b64: string) => {
    const json = new TextDecoder().decode(fromBase64(b64)!);
    return `data-payload="${toBase64(new TextEncoder().encode(raw(json)))}"`;
  });
}

describe('base64', () => {
  it('round trips bytes, including a few megabytes', () => {
    const bytes = new Uint8Array(3 * 1024 * 1024 + 1);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
    const text = toBase64(bytes);
    expect(fromBase64(text)).toEqual(bytes);
    expect(toBase64(new Uint8Array([104, 105]))).toBe('aGk=');
    expect(fromBase64('')).toEqual(new Uint8Array(0));
  });

  it('refuses characters outside the alphabet and a bad length', () => {
    expect(fromBase64('aGk')).toBeNull();
    expect(fromBase64('aG k=')).toBeNull();
    expect(fromBase64('aGk=!')).toBeNull();
    expect(fromBase64('a-k=')).toBeNull();
    expect(fromBase64('=GkA')).toBeNull();
  });
});

describe('copy helpers', () => {
  it('copies every type except a mark', () => {
    for (const o of [text, comment, image, ink, shape, line, pen, redact, whiteout]) expect(canCopy(o)).toBe(true);
    expect(canCopy(markup)).toBe(false);
    expect(canCopy(undefined)).toBe(false);
  });

  it('turns an edited line into a plain text box and leaves other objects as they are', () => {
    const edited: TextObject = {
      ...text,
      color: '#112233',
      source: {
        key: 'k', text: 'old', box: [0, 0, 10, 10], mask: '#FFFFFF', targets: [[1, 1]], ascent: 0.8, descent: 0.2, anchor: 'left', point: null,
        fonts: [], space: 250, tracking: 0, standIn: true,
      },
    };
    const copy = copyableObject(edited) as TextObject;
    expect('source' in copy).toBe(false);
    expect(copy).toEqual({ ...text, color: '#112233' });
    expect(copyableObject(shape)).toBe(shape);
  });

  it('gives other apps the text of a text box or comment, and nothing for the rest', () => {
    expect(plainTextOf(text)).toBe('Hello\nWörld \u2603');
    expect(plainTextOf(comment)).toBe('Note');
    expect(plainTextOf(shape)).toBe('');
    expect(plainTextOf(image)).toBe('');
  });
});

describe('payloadHtml and readPayload', () => {
  it('writes the documented markup with the text escaped', () => {
    const html = payloadHtml(payload(text), 'a & b <c> "d"');
    expect(html.startsWith('<meta charset="utf-8"><div data-leaflet-clipboard="1" data-payload="')).toBe(true);
    expect(html.endsWith('>a &amp; b &lt;c&gt; &quot;d&quot;</div>')).toBe(true);
    expect(html).not.toContain('data-picture');
  });

  it.each([
    ['text', text],
    ['fixed width text', fixedText],
    ['comment', comment],
    ['ink', ink],
    ['shape', shape],
    ['line', line],
    ['pen', pen],
    ['redact', redact],
    ['whiteout', whiteout],
  ])('round trips a %s', (_name, object) => {
    const read = readPayload(payloadHtml(payload(object), plainTextOf(object)));
    expect(read).toEqual({ copyId: 'copy-1', object: unpaged(object), fromPage: 2 });
  });

  it('round trips a picture with its bytes', () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 0, 255, 1, 2, 3]);
    const p = payload(image, { picture: { hash: HASH, type: 'image/png', data: bytes } });
    const html = payloadHtml(p, '');
    expect(html).toContain('data-picture="');
    expect(readPayload(html)).toEqual({ copyId: 'copy-1', object: unpaged(image), fromPage: 2, picture: { hash: HASH, type: 'image/png', data: bytes } });
  });

  it('reads a picture without bytes (over the cap elsewhere)', () => {
    const p = payload(image, { picture: { hash: HASH, type: 'image/jpeg' } });
    expect(readPayload(payloadHtml(p, ''))).toEqual({ copyId: 'copy-1', object: unpaged(image), fromPage: 2, picture: { hash: HASH, type: 'image/jpeg' } });
  });

  it('reads HTML a browser wrapped, and single-quoted attributes in any order', () => {
    const html = payloadHtml(payload(shape), '');
    expect(readPayload('<html><head></head><body>' + html + '</body></html>')?.object).toEqual(unpaged(shape));
    const m = /data-payload="([^"]*)"/.exec(html)!;
    expect(readPayload(`<div data-payload='${m[1]}' class="x" data-leaflet-clipboard='1'>t</div>`)?.object).toEqual(unpaged(shape));
    expect(readPayload(`<DIV data-payload=${m[1]} data-leaflet-clipboard=1>t</DIV>`)?.object).toEqual(unpaged(shape));
  });

  it('never carries a source or a page', () => {
    const edited = { ...text, source: { key: 'k' } } as unknown as PageObject;
    const html = payloadHtml(payload(edited), 'x');
    const json = JSON.parse(new TextDecoder().decode(fromBase64(/data-payload="([^"]*)"/.exec(html)![1])!));
    expect('source' in json.object).toBe(false);
    expect('page' in json.object).toBe(false);
    const hostile = withJson(html, (j) => {
      j.object.source = { key: 'k', junk: true };
      j.object.page = 9;
    });
    const read = readPayload(hostile)!;
    expect(read).not.toBeNull();
    expect('source' in read.object).toBe(false);
    expect('page' in read.object).toBe(false);
  });

  it('drops the picture bytes, not the object, when the HTML would pass the cap', () => {
    const big = new Uint8Array(6 * 1024 * 1024);
    for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
    const html = payloadHtml(payload(image, { picture: { hash: HASH, type: 'image/png', data: big } }), '');
    expect(html.length).toBeLessThanOrEqual(PAYLOAD_MAX);
    expect(html).not.toContain('data-picture');
    expect(readPayload(html)).toEqual({ copyId: 'copy-1', object: unpaged(image), fromPage: 2, picture: { hash: HASH, type: 'image/png' } });
  });

  describe('rejects, without throwing', () => {
    const good = payloadHtml(payload(shape), '');

    it('HTML that is not Leaflet\'s', () => {
      expect(readPayload('')).toBeNull();
      expect(readPayload('<p>hello</p>')).toBeNull();
      expect(readPayload('<div data-payload="e30=">x</div>')).toBeNull();
      expect(readPayload(good.replace('data-leaflet-clipboard="1"', 'data-leaflet-clipboard="2"'))).toBeNull();
      expect(readPayload('<span data-leaflet-clipboard="1"></span>')).toBeNull();
    });

    it('bad base64', () => {
      expect(readPayload(good.replace(/data-payload="[^"]*"/, 'data-payload="!!!!"'))).toBeNull();
      expect(readPayload(good.replace(/data-payload="[^"]*"/, 'data-payload="abc"'))).toBeNull();
    });

    it('text that is not JSON, or not UTF-8', () => {
      expect(readPayload(withRawJson(good, () => 'not json'))).toBeNull();
      expect(readPayload(withRawJson(good, () => '[1,2]'))).toBeNull();
      expect(readPayload(good.replace(/data-payload="[^"]*"/, `data-payload="${toBase64(new Uint8Array([0xff, 0xfe, 0x7b]))}"`))).toBeNull();
    });

    it('a wrong version, kind or page', () => {
      expect(readPayload(withJson(good, (j) => { j.v = 2; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { delete j.v; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.kind = 'other'; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.copyId = 5; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.from = { page: -1 }; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.object = null; }))).toBeNull();
    });

    it('a mark', () => {
      expect(readPayload(payloadHtml(payload(markup), ''))).toBeNull();
    });

    it('an object that fails parseObject', () => {
      expect(readPayload(withRawJson(good, (j) => j.replace(/"x":\d+/, '"x":1e999')))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.object.width = 'wide'; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.object.type = 'nope'; }))).toBeNull();
      expect(readPayload(withJson(good, (j) => { j.object.stroke = 'red'; }))).toBeNull();
    });

    it('ink with 20,001 points', () => {
      const points = Array.from({ length: 20_001 }, () => [0.5, 0.5, 0.5]);
      const many = { ...ink, strokes: [{ points }] } as InkObject;
      expect(readPayload(payloadHtml(payload(many), ''))).toBeNull();
      const few = { ...ink, strokes: [{ points: points.slice(0, 20_000) }] } as InkObject;
      expect(readPayload(payloadHtml(payload(few), ''))).not.toBeNull();
    });

    it('a picture that does not match', () => {
      const p = payload(image, { picture: { hash: HASH, type: 'image/png' } });
      const html = payloadHtml(p, '');
      expect(readPayload(html)).not.toBeNull();
      expect(readPayload(withJson(html, (j) => { j.picture.hash = 'b'.repeat(64); }))).toBeNull();
      expect(readPayload(withJson(html, (j) => { j.picture.type = 'image/gif'; }))).toBeNull();
      expect(readPayload(withJson(html, (j) => { delete j.picture; }))).toBeNull();
      expect(readPayload(html.replace('data-payload=', 'data-picture="!!" data-payload='))).toBeNull();
    });

    it('HTML longer than the cap', () => {
      expect(readPayload(good + ' '.repeat(PAYLOAD_MAX))).toBeNull();
    });

    it('a very long attribute name after the payload, quickly', () => {
      for (const junk of ['a'.repeat(200_000), 'a='.repeat(100_000), ' a'.repeat(100_000), 'a="'.repeat(60_000)]) {
        const t = performance.now();
        const read = readPayload(good.replace('data-payload=', `${junk} data-payload=`).replace('">', `" ${junk}>`));
        expect(performance.now() - t).toBeLessThan(200);
        // Junk around the attributes does not hide the payload (unless it swallows it in an open quote).
        if (!junk.startsWith('a="')) expect(read?.object).toEqual(unpaged(shape));
      }
      const t = performance.now();
      expect(readPayload(good.replace('>', ` ${'a'.repeat(200_000)}>`))?.object).toEqual(unpaged(shape));
      expect(performance.now() - t).toBeLessThan(200);
    });

    it('many unterminated tags, quickly', () => {
      const t = Date.now();
      expect(readPayload('<div '.repeat(1_000_000))).toBeNull();
      expect(Date.now() - t).toBeLessThan(2000);
    });
  });
});

describe('placeCopy', () => {
  it('offsets by the step, right and down', () => {
    expect(PASTE_STEP).toBe(12);
    const one = placeCopy(shape, 3, PAGE, { step: 1 }) as ShapeObject;
    expect(one).toMatchObject({ page: 3, x: 42, y: 52, width: 80, height: 50, id: 's1' });
    const three = placeCopy(shape, 0, PAGE, { step: 3 }) as ShapeObject;
    expect(three).toMatchObject({ page: 0, x: 66, y: 76 });
    const l = placeCopy(line, 1, PAGE, { step: 3 }) as LineObject;
    expect(l).toMatchObject({ x1: 136, y1: 136, x2: 236, y2: 186 });
    const r = placeCopy(redact, 1, PAGE, { step: 1 }) as RedactObject;
    expect(r).toMatchObject({ x: 62, y: 72 });
  });

  it('clamps at the page\'s bottom right', () => {
    const near = { ...shape, x: 515, y: 745 };
    const placed = placeCopy(near, 0, PAGE, { step: 2 }) as ShapeObject;
    expect(placed.x).toBe(520);
    expect(placed.y).toBe(750);
    const nearLine = { ...line, x1: 500, y1: 700, x2: 595, y2: 795 };
    const l = placeCopy(nearLine, 0, PAGE, { step: 1 }) as LineObject;
    expect(Math.max(l.x1, l.x2)).toBe(600);
    expect(Math.max(l.y1, l.y2)).toBe(800);
    expect(l.x2 - l.x1).toBe(95);
    const box = placeCopy({ ...redact, x: 495, y: 775 }, 0, PAGE, { step: 1 }) as RedactObject;
    expect(box).toMatchObject({ x: 500, y: 780 });
  });

  it('clamps a text box and a comment with the outer size they are given', () => {
    const outer = { width: 100, height: 40 };
    const t = placeCopy({ ...text, x: 495, y: 755 }, 0, PAGE, { step: 1 }, outer) as TextObject;
    expect(t).toMatchObject({ x: 500, y: 760 });
    const free = placeCopy(text, 0, PAGE, { step: 1 }, outer) as TextObject;
    expect(free).toMatchObject({ x: 52, y: 62 });
  });

  it('works out the outer size of a text box itself when none is given', () => {
    const placed = placeCopy({ ...text, x: 590, y: 790 }, 0, PAGE, { step: 1 }) as TextObject;
    expect(placed.x).toBeLessThan(590);
    expect(placed.y).toBeLessThan(790);
    expect(placed.x).toBeGreaterThan(400);
    const c = placeCopy({ ...comment, x: 590, y: 790, tailX: 590, tailY: 790 }, 0, PAGE, { step: 1 }) as CommentObject;
    expect(c.x + c.width).toBe(600);
    expect(c.y).toBeLessThan(790);
  });

  it('centres the bounds on a point', () => {
    const s = placeCopy(shape, 1, PAGE, { x: 300, y: 400 }) as ShapeObject;
    expect(s).toMatchObject({ x: 260, y: 375 });
    const turned = placeCopy({ ...ink, rotation: 90 }, 1, PAGE, { x: 300, y: 400 }) as InkObject;
    const b = rotatedBounds(turned);
    expect((b.x0 + b.x1) / 2).toBeCloseTo(300);
    expect((b.y0 + b.y1) / 2).toBeCloseTo(400);
    const l = placeCopy(line, 1, PAGE, { x: 300, y: 400 }) as LineObject;
    expect(l).toMatchObject({ x1: 250, y1: 375, x2: 350, y2: 425 });
    const r = placeCopy(redact, 1, PAGE, { x: 300, y: 400 }) as RedactObject;
    expect(r).toMatchObject({ x: 250, y: 390 });
    const t = placeCopy(text, 1, PAGE, { x: 300, y: 400 }, { width: 100, height: 40 }) as TextObject;
    expect(t).toMatchObject({ x: 250, y: 380 });
    const c = placeCopy(comment, 1, PAGE, { x: 300, y: 400 }, { width: 160, height: 40 }) as CommentObject;
    expect(c).toMatchObject({ x: 220, y: 380 });
  });

  it('clamps a point near the edge onto the page', () => {
    const s = placeCopy(shape, 1, PAGE, { x: 5, y: 5 }) as ShapeObject;
    expect(s).toMatchObject({ x: 0, y: 0 });
    const l = placeCopy(line, 1, PAGE, { x: 599, y: 799 }) as LineObject;
    expect(Math.max(l.x1, l.x2)).toBe(600);
    expect(Math.max(l.y1, l.y2)).toBe(800);
  });

  it('scales a picture larger than the page to fit, keeping its aspect', () => {
    const big = { ...image, width: 2000, height: 1000 };
    const placed = placeCopy(big, 0, PAGE, { x: 300, y: 400 }) as ImageObject;
    expect(placed.width).toBeCloseTo(600);
    expect(placed.height).toBeCloseTo(300);
    expect(placed.x).toBeCloseTo(0);
    expect(placed.y).toBeCloseTo(250);
    const stepped = placeCopy(big, 0, PAGE, { step: 1 }) as ImageObject;
    expect(stepped.width).toBeCloseTo(600);
    expect(stepped.x).toBeCloseTo(0);
    const turned = placeCopy({ ...big, rotation: 90 }, 0, PAGE, { x: 300, y: 400 }) as ImageObject;
    const b = rotatedBounds(turned);
    expect(b.x1 - b.x0).toBeLessThanOrEqual(600.0001);
    expect(b.y1 - b.y0).toBeLessThanOrEqual(800.0001);
    expect(turned.width / turned.height).toBeCloseTo(2);
  });

  it('scales a shape, ink and a drawing too, never the thickness', () => {
    const big = { ...shape, width: 1200, height: 100, thickness: 5 };
    const s = placeCopy(big, 0, PAGE, { step: 1 }) as ShapeObject;
    expect(s.width).toBeCloseTo(600);
    expect(s.height).toBeCloseTo(50);
    expect(s.thickness).toBe(5);
    const p = placeCopy({ ...pen, width: 1500, height: 400 }, 0, PAGE, { step: 1 }) as PenObject;
    expect(p.width).toBeCloseTo(600);
    expect(p.strokes).toEqual(pen.strokes);
  });

  it('limits a redaction box to the page, each side on its own', () => {
    const wide = { ...redact, width: 900, height: 20 };
    const r = placeCopy(wide, 0, PAGE, { x: 300, y: 400 }) as RedactObject;
    expect(r).toMatchObject({ x: 0, y: 390, width: 600, height: 20 });
    const tall = placeCopy({ ...redact, width: 50, height: 1500 }, 0, PAGE, { step: 1 }) as RedactObject;
    expect(tall).toMatchObject({ width: 50, height: 800, y: 0 });
  });

  it('shortens a line longer than the page about its centre, on the page', () => {
    const long = { ...line, x1: -100, y1: 400, x2: 900, y2: 400 };
    const l = placeCopy(long, 0, PAGE, { x: 300, y: 400 }) as LineObject;
    expect(Math.hypot(l.x2 - l.x1, l.y2 - l.y1)).toBeCloseTo(600);
    expect(l.y1).toBe(400);
    expect(Math.min(l.x1, l.x2)).toBeCloseTo(0);
    expect(Math.max(l.x1, l.x2)).toBeCloseTo(600);
    const diag = placeCopy({ ...line, x1: 0, y1: 0, x2: 1200, y2: 400 }, 0, PAGE, { x: 300, y: 400 }) as LineObject;
    expect(Math.abs(diag.x2 - diag.x1)).toBeCloseTo(600);
    expect(Math.abs(diag.y2 - diag.y1)).toBeCloseTo(200);
    expect(diag.arrow).toBe(true);
    // A line that fits keeps its length.
    const kept = placeCopy(line, 0, PAGE, { x: 300, y: 400 }) as LineObject;
    expect(Math.hypot(kept.x2 - kept.x1, kept.y2 - kept.y1)).toBeCloseTo(Math.hypot(100, 50));
  });

  it('moves a comment\'s tail with its bubble, then clamps the tip', () => {
    const outer = { width: 160, height: 40 };
    const c = placeCopy(comment, 1, PAGE, { step: 2 }, outer) as CommentObject;
    expect(c).toMatchObject({ x: 124, y: 144, tailX: 114, tailY: 184 });
    // Tail pointing off the page edge is pulled back onto it.
    const far = { ...comment, x: 10, y: 10, tailX: 595, tailY: 5 };
    const f = placeCopy(far, 1, PAGE, { step: 1 }, outer) as CommentObject;
    expect(f).toMatchObject({ x: 22, y: 22 });
    expect(f.tailX).toBe(600);
    expect(f.tailY).toBe(17);
    // A bubble pushed back by the page's edge takes its tail with it.
    const edge = { ...comment, x: 430, y: 100, tailX: 420, tailY: 140 };
    const e = placeCopy(edge, 1, PAGE, { step: 1 }, outer) as CommentObject;
    expect(e.x).toBe(440);
    expect(e.tailX).toBe(430);
    const corner = { ...comment, x: 440, y: 100, tailX: 430, tailY: 140 };
    const k = placeCopy(corner, 1, PAGE, { step: 3 }, outer) as CommentObject;
    expect(k.x).toBe(440);
    expect(k.tailX).toBe(430);
    expect(k.y).toBe(136);
    expect(k.tailY).toBe(176);
  });

  it('limits a fixed width to the page', () => {
    const wide = placeCopy({ ...text, width: 900 }, 0, PAGE, { x: 300, y: 400 }, { width: 900, height: 40 }) as TextObject;
    expect(wide.width).toBe(600);
    expect(wide.x).toBe(0);
    const kept = placeCopy(fixedText, 0, PAGE, { step: 1 }, { width: 200, height: 40 }) as TextObject;
    expect(kept.width).toBe(200);
    const growing = placeCopy(text, 0, PAGE, { step: 1 }, { width: 100, height: 40 }) as TextObject;
    expect(growing.width).toBeNull();
    const c = placeCopy({ ...comment, width: 900 }, 0, PAGE, { x: 300, y: 400 }, { width: 900, height: 40 }) as CommentObject;
    expect(c.width).toBe(600);
    expect(c.x).toBe(0);
  });

  it('keeps the id and does not change the original', () => {
    const before = JSON.stringify(shape);
    const placed = placeCopy(shape, 5, PAGE, { step: 1 });
    expect(placed.id).toBe('s1');
    expect(placed.page).toBe(5);
    expect(JSON.stringify(shape)).toBe(before);
  });
});
