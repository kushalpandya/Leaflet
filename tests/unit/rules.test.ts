// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { Font, PDFDocument } from 'mupdf';
import { merge, pageRules } from '../../src/engine/rules';
import { pageText } from '../../src/engine/pagetext';
import { docOf } from './helpers';

const A4: [number, number, number, number] = [0, 0, 595, 842];

function withContent(content: string): PDFDocument {
  const doc = new PDFDocument();
  const font = new Font('Helvetica');
  const resources = doc.addObject({ Font: { F1: doc.addSimpleFont(font) } });
  font.destroy();
  doc.insertPage(-1, doc.addPage(A4, 0, resources, content));
  return doc;
}

describe('pageRules', () => {
  it('finds the underscores, the drawn line and the thin rectangle of flat-form.pdf, and nothing else', () => {
    const doc = docOf('flat-form.pdf');
    const rules = pageRules(doc, 0);
    const text = pageText(doc, 0);
    doc.destroy();
    expect(rules).toHaveLength(3);
    const byBaseline = [...rules].sort((a, b) => a.baseline - b.baseline);

    // Underscores: baseline of the text (user y 700), spanning the underscores' quads.
    const [under, drawn, rect] = byBaseline;
    expect(under.baseline).toBeCloseTo(842 - 700, 0);
    expect(Math.abs(under.baseline - 142)).toBeLessThanOrEqual(0.5);
    const line = text.lines[0];
    const first = line.chars.indexOf('_');
    const last = line.chars.lastIndexOf('_');
    expect(under.x0).toBeCloseTo(line.quads[first * 8], 1);
    expect(under.x1).toBeCloseTo(line.quads[last * 8 + 2], 1);
    expect(under.x1 - under.x0).toBeGreaterThan(36);

    // Drawn line at user y 648, 0.75 wide: its top edge is 0.375 above, the baseline 2 pt above that.
    expect(drawn.baseline).toBeCloseTo(842 - 648 - 0.375 - 2, 2);
    expect(drawn.x0).toBeCloseTo(140, 2);
    expect(drawn.x1).toBeCloseTo(400, 2);

    // Rectangle 72 598 300 1: top edge at user y 599.
    expect(rect.baseline).toBeCloseTo(842 - 599 - 2, 2);
    expect(rect.x0).toBeCloseTo(72, 2);
    expect(rect.x1).toBeCloseTo(372, 2);
  });

  it('gives no rules for a page of plain text', () => {
    const doc = docOf('markup.pdf');
    const rules = pageRules(doc, 0);
    doc.destroy();
    // markup.pdf has a black square (not a rule) and no underscores.
    expect(rules).toEqual([]);
  });

  it('merges rules on one baseline whose spans overlap, and keeps separate spans apart', () => {
    const doc = withContent('0.5 w 100 500 m 200 500 l S 0.5 w 150 500.2 m 300 500.2 l S 0.5 w 350 500 m 450 500 l S');
    const rules = pageRules(doc, 0);
    doc.destroy();
    expect(rules).toHaveLength(2);
    const sorted = [...rules].sort((a, b) => a.x0 - b.x0);
    expect(sorted[0].x0).toBeCloseTo(100, 2);
    expect(sorted[0].x1).toBeCloseTo(300, 2);
    expect(sorted[1].x0).toBeCloseTo(350, 2);
  });

  it('merges 20,000 disjoint rules on one baseline in well under a second, and joins a chain of overlaps', () => {
    const rules = Array.from({ length: 20_000 }, (_, i) => ({ x0: i * 50, x1: i * 50 + 40, baseline: 100 + (i % 2) * 0.1 }));
    // Interleaved baselines a hair apart (one band) with spans that never touch: nothing joins.
    const start = performance.now();
    const merged = merge(rules);
    expect(performance.now() - start).toBeLessThan(500);
    expect(merged).toHaveLength(20_000);
    const chain = merge(Array.from({ length: 1000 }, (_, i) => ({ x0: i * 30, x1: i * 30 + 40, baseline: 10 })));
    expect(chain).toEqual([{ x0: 0, x1: 999 * 30 + 40, baseline: 10 }]);
  });

  it('reads a line drawn under a scaling transform with its scaled width', () => {
    // Width 1 scaled 4 times is 4 pt thick: no rule. Width 1 scaled 2 times is fine.
    const thick = withContent('q 4 0 0 4 0 0 cm 1 w 25 100 m 100 100 l S Q');
    expect(pageRules(thick, 0)).toEqual([]);
    thick.destroy();
    const thin = withContent('q 2 0 0 2 0 0 cm 1 w 50 100 m 100 100 l S Q');
    const rules = pageRules(thin, 0);
    thin.destroy();
    expect(rules).toHaveLength(1);
    expect(rules[0].x0).toBeCloseTo(100, 2);
    expect(rules[0].x1).toBeCloseTo(200, 2);
    expect(rules[0].baseline).toBeCloseTo(842 - 200 - 1 - 2, 2);
  });

  it('takes underscore runs of 3 or more only', () => {
    const doc = withContent('BT /F1 12 Tf 72 700 Td (a__b ___ c) Tj ET');
    const rules = pageRules(doc, 0);
    doc.destroy();
    expect(rules).toHaveLength(1);
  });

  it('keeps at most 2000 rules', () => {
    // Five columns that never overlap and baselines 0.6 pt apart, so nothing merges.
    const content = Array.from({ length: 3000 }, (_, i) => {
      const x = (i % 5) * 110 + 10;
      const y = 5 + Math.floor(i / 5) * 0.6;
      return `0.5 w ${x} ${y} m ${x + 100} ${y} l S`;
    }).join('\n');
    const doc = withContent(content);
    const rules = pageRules(doc, 0);
    doc.destroy();
    expect(rules).toHaveLength(2000);
  });

  it('works on a rotated page in view space', () => {
    // A level line becomes vertical in view space once the page is turned a quarter: no rule.
    const level = withContent('0.5 w 100 500 m 200 500 l S');
    level.findPage(0).put('Rotate', 90);
    expect(pageRules(level, 0)).toEqual([]);
    level.destroy();
    // A vertical line becomes level: a rule, with the view-space baseline (the page turned clockwise puts
    // user x on the view's y axis, so x 100 is view y 100).
    const upright = withContent('0.5 w 100 300 m 100 400 l S');
    upright.findPage(0).put('Rotate', 90);
    const rules = pageRules(upright, 0);
    upright.destroy();
    expect(rules).toHaveLength(1);
    expect(rules[0].baseline).toBeCloseTo(100 - 0.25 - 2, 2);
    expect(rules[0].x1 - rules[0].x0).toBeCloseTo(100, 2);
  });
});
