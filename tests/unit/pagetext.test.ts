// SPDX-License-Identifier: AGPL-3.0-only
import { Font, PDFDocument } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { pageText } from '../../src/engine/pagetext';
import { PAGE_GLYPHS_MAX } from '../../src/engine/types';
import { docOf } from './helpers';

describe('pageText', () => {
  it('reads the three lines of markup.pdf page 1, with a quad per character', () => {
    const doc = docOf('markup.pdf');
    const text = pageText(doc, 0);
    doc.destroy();
    expect(text.lines).toHaveLength(3);
    expect(text.lines.map((l) => l.chars.join(''))).toEqual(['The quick brown fox jumps', 'over the lazy dog again', 'Third line of text here']);
    for (const line of text.lines) expect(line.quads).toHaveLength(line.chars.length * 8);
    // The first character starts at x 72 and its box spans the baseline (user y 720 is view y 842 - 720).
    const [ulx, uly, , , llx, lly] = text.lines[0].quads;
    expect(ulx).toBeCloseTo(72, 1);
    expect(llx).toBeCloseTo(72, 1);
    const baseline = 842 - 720;
    expect(uly).toBeLessThan(baseline);
    expect(lly).toBeGreaterThan(baseline);
  });

  it('gives no lines for a page with no text', () => {
    const doc = docOf('markup.pdf');
    const text = pageText(doc, 1);
    doc.destroy();
    expect(text).toEqual({ lines: [] });
  });

  it('gives quads in view space for a rotated page', () => {
    const doc = docOf('rotated.pdf');
    const page = doc.loadPage(0);
    const [x0, y0, x1, y1] = page.getBounds();
    page.destroy();
    const text = pageText(doc, 0);
    doc.destroy();
    expect(text.lines.length).toBeGreaterThan(0);
    // Rotated a quarter turn, the shown page is 842 wide and 595 tall.
    expect(y1 - y0).toBeCloseTo(595, 0);
    for (const line of text.lines) {
      for (let i = 0; i < line.quads.length; i += 2) {
        expect(line.quads[i]).toBeGreaterThanOrEqual(x0 - 1);
        expect(line.quads[i]).toBeLessThanOrEqual(x1 + 1);
        expect(line.quads[i + 1]).toBeGreaterThanOrEqual(y0 - 1);
        expect(line.quads[i + 1]).toBeLessThanOrEqual(y1 + 1);
      }
    }
  });

  it('keeps at most PAGE_GLYPHS_MAX characters of a page', () => {
    const doc = new PDFDocument();
    const font = new Font('Helvetica');
    const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
    font.destroy();
    // 210 lines of 1,000 characters at 1 pt each
    const row = 'a'.repeat(1000);
    const content = Array.from({ length: 210 }, (_, i) => `BT /F1 1 Tf 0 ${i * 2} Td (${row}) Tj ET`).join('\n');
    doc.insertPage(-1, doc.addPage([0, 0, 2000, 500], 0, resources, content));
    try {
      const total = pageText(doc, 0).lines.reduce((n, l) => n + l.chars.length, 0);
      expect(total).toBe(PAGE_GLYPHS_MAX);
    } finally {
      doc.destroy();
    }
  });
});
