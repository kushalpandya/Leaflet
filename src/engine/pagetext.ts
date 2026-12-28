// SPDX-License-Identifier: AGPL-3.0-only
// A page's characters and their quads, for marking text. Worker side: the structured text lives
// only for the call, and the UI thread selects from what this returns (see `selectQuads`).
import type { PDFDocument } from 'mupdf';
import { PAGE_GLYPHS_MAX, type PageText } from './types';

/**
 * The text of page `index` (0-based): every line's characters, with white space kept, and 8 numbers
 * per character in MuPDF's quad order. MuPDF's coordinates already are view space (y down, after /Rotate,
 * from the shown box's top-left). At most `PAGE_GLYPHS_MAX` characters are kept (later ones can't be marked).
 * The page and its structured text are destroyed before returning.
 */
export function pageText(doc: PDFDocument, index: number): PageText {
  const page = doc.loadPage(index);
  let stext: ReturnType<typeof page.toStructuredText> | null = null;
  try {
    stext = page.toStructuredText('preserve-whitespace');
    const lines: PageText['lines'] = [];
    let line: PageText['lines'][number] | null = null;
    let count = 0;
    stext.walk({
      beginLine() {
        line = { chars: [], quads: [] };
      },
      onChar(c, _origin, _font, _size, quad) {
        if (count++ >= PAGE_GLYPHS_MAX) return;
        line?.chars.push(c);
        line?.quads.push(...quad);
      },
      endLine() {
        if (line && line.chars.length > 0) lines.push(line);
        line = null;
      },
    });
    return { lines };
  } finally {
    stext?.destroy();
    page.destroy();
  }
}
