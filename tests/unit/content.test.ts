// SPDX-License-Identifier: AGPL-3.0-only
import { Document, type PDFDocument } from 'mupdf';
import { describe, expect, it } from 'vitest';
import { contentNames, dropUnpaintedState, stripReplacementText } from '../../src/engine/content';

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const strip = (s: string): string | null => {
  const out = stripReplacementText(enc.encode(s));
  return out === null ? null : dec.decode(out);
};

describe('stripReplacementText', () => {
  it('empties a dictionary holding ActualText', () => {
    expect(strip('/Span <</ActualText (secret)>> BDC BT (x) Tj ET EMC')).toBe('/Span <<>> BDC BT (x) Tj ET EMC');
  });

  it('keeps the MCID', () => {
    expect(strip('/P <</MCID 3 /ActualText (s)>> BDC EMC')).toBe('/P <</MCID 3>> BDC EMC');
    expect(strip('/P <</ActualText (s) /MCID 7>> BDC EMC')).toBe('/P <</MCID 7>> BDC EMC');
  });

  it('cleans Alt and E the same way', () => {
    expect(strip('/Figure <</MCID 2 /Alt (a photo)>> BDC EMC')).toBe('/Figure <</MCID 2>> BDC EMC');
    expect(strip('/Span <</E (expansion)>> BDC EMC')).toBe('/Span <<>> BDC EMC');
  });

  it('leaves a dictionary without them alone', () => {
    expect(strip('/P <</MCID 1 /Lang (en)>> BDC EMC')).toBeNull();
    expect(strip('/OC /oc1 BDC EMC')).toBeNull();
  });

  it('counts only top-level keys', () => {
    expect(strip('/P <</MCID 1 /X <</ActualText (n)>> >> BDC EMC')).toBeNull();
    expect(strip('/P <</X [<</Alt (n)>>] >> BDC EMC')).toBeNull();
  });

  it('does not take a value for a key', () => {
    expect(strip('/P <</Lang /Alt /MCID 1>> BDC EMC')).toBeNull();
  });

  it('handles a hex string value and an escaped parenthesis', () => {
    expect(strip('/Span <</ActualText <FEFF0041>>> BDC EMC')).toBe('/Span <<>> BDC EMC');
    expect(strip('/Span <</ActualText (a\\) >> BDC)>> BDC BT (x) Tj ET EMC')).toBe('/Span <<>> BDC BT (x) Tj ET EMC');
    expect(strip('/Span <</ActualText (a (b) c) /MCID 4>> BDC EMC')).toBe('/Span <</MCID 4>> BDC EMC');
  });

  it('never rewrites a string, comment or inline image that looks like one', () => {
    expect(strip('BT ( /ActualText <</ActualText (c)>> BDC ) Tj ET')).toBeNull();
    expect(strip('% <</ActualText (c)>> BDC\nq Q')).toBeNull();
    expect(strip('BI /W 1 /H 1 /BPC 8 /CS /G ID <</ActualText (i)>> BDC EI x EI\nQ')).toBeNull();
    expect(strip('BI /W 1 ID \n<</ActualText (i)>> BDC\n EI q Q')).toBeNull();
  });

  it('cleans after inline image data', () => {
    expect(strip('BI /W 1 /H 1 ID \u0001 EI\n/Span <</ActualText (z)>> BDC EMC')).toBe('BI /W 1 /H 1 ID \u0001 EI\n/Span <<>> BDC EMC');
  });

  it('cleans DP with an inline dictionary', () => {
    expect(strip('/Span <</ActualText (d) /MCID 9>> DP')).toBe('/Span <</MCID 9>> DP');
  });

  it('ignores a dictionary that is not the operand of BDC or DP', () => {
    expect(strip('<</ActualText (x)>> gs')).toBeNull();
    expect(strip('/P <</ActualText (x)>> 5 BDC')).toBeNull();
  });

  it('copies every other byte', () => {
    const head = enc.encode('q\r\n(caf\xe9 \xff\x80) Tj\n/Span ');
    const tail = enc.encode(' BDC\n(\xc3\xa9) Tj EMC');
    const dict = enc.encode('<</ActualText (\xe9\xe9) /MCID 12>>');
    const input = new Uint8Array([...head, ...dict, ...tail]);
    const out = stripReplacementText(input)!;
    expect(out).not.toBeNull();
    const mid = enc.encode('<</MCID 12>>');
    expect(Array.from(out.subarray(0, head.length))).toEqual(Array.from(head));
    expect(Array.from(out.subarray(head.length, head.length + mid.length))).toEqual(Array.from(mid));
    expect(Array.from(out.subarray(head.length + mid.length))).toEqual(Array.from(tail));
  });

  it('cleans several dictionaries', () => {
    expect(strip('/A <</Alt (1)>> BDC EMC /B <</MCID 1>> BDC EMC /C <</E (3)>> BDC EMC')).toBe(
      '/A <<>> BDC EMC /B <</MCID 1>> BDC EMC /C <<>> BDC EMC',
    );
  });

  it('throws for content that ends inside a string, hex string, dictionary or array', () => {
    for (const bad of [
      '/Span <</ActualText (secret',
      '/Span <</ActualText (s)',
      '/Span <</ActualText (s)>> BDC (open',
      '/Span <</ActualText <FEFF',
      'BT <0041',
      'BT [(a) 5 (b)',
      '/Span <</X [1 2>> BDC',
    ]) {
      expect(() => strip(bad), bad).toThrow(/^unreadable-content/);
    }
  });

  it('returns null for empty content', () => {
    expect(strip('')).toBeNull();
  });

  it('keeps the MCID token as written and ignores a reference', () => {
    expect(strip('/P <</MCID 007 /Alt (x)>> BDC EMC')).toBe('/P <</MCID 007>> BDC EMC');
    expect(strip('/P <</MCID 5 0 R /Alt (x)>> BDC EMC')).toBe('/P <<>> BDC EMC');
    expect(strip('/P <</Alt (x) /MCID 5 0 R>> BDC EMC')).toBe('/P <<>> BDC EMC');
    expect(strip('/P <</MCID 5 /Alt 6 0 R>> BDC EMC')).toBe('/P <</MCID 5>> BDC EMC');
  });
});

describe('contentNames', () => {
  it('lists XObject names, decoded', () => {
    const n = contentNames(enc.encode('q /Im1 Do Q /Fm#20a Do'));
    expect([...n.xobjects].sort()).toEqual(['Fm a', 'Im1']);
    expect(n.properties.size).toBe(0);
  });

  it('lists property names of BDC and DP', () => {
    const n = contentNames(enc.encode('/OC /oc1 BDC EMC /Span /MC0 BDC EMC /Tag /P1 DP'));
    expect([...n.properties].sort()).toEqual(['MC0', 'P1', 'oc1']);
    expect(n.xobjects.size).toBe(0);
  });

  it('adds nothing for an inline dictionary', () => {
    const n = contentNames(enc.encode('/Span <</MCID 1>> BDC EMC'));
    expect(n.properties.size).toBe(0);
  });

  it('adds nothing from strings, comments or inline image data', () => {
    const n = contentNames(enc.encode('(/Im9 Do) Tj <2F496D39> Tj % /Im8 Do\nBI /W 1 ID /Im7 Do /A /B BDC EI /Im2 Do'));
    expect([...n.xobjects]).toEqual(['Im2']);
    expect(n.properties.size).toBe(0);
  });

  it('is complete unless the content is cut off', () => {
    expect(contentNames(enc.encode('/Im1 Do (a) Tj <00> Tj [(a)] TJ /P <</MCID 1>> BDC EMC')).complete).toBe(true);
    expect(contentNames(enc.encode('')).complete).toBe(true);
    for (const bad of ['/Im1 Do (open', '/Im1 Do <00', '/Im1 Do /P <</A', '/Im1 Do [(a)']) {
      const n = contentNames(enc.encode(bad));
      expect(n.complete, bad).toBe(false);
      expect([...n.xobjects], bad).toEqual(['Im1']);
    }
  });

  it('keeps what came before a cut', () => {
    const c = contentNames(enc.encode('/OC /p1 BDC <</A'));
    expect([...c.properties]).toEqual(['p1']);
  });

  it('decodes names as MuPDF does', () => {
    // MuPDF's asName(): #xx to its byte (not #00, not a # without two hex digits), then UTF-8 with U+FFFD.
    const names: number[][] = [
      ...['A#C3#A9', 'C#E9', 'D#41', 'E#zz', 'F#00', 'G#2', 'H#4', 'I#c3#a9#41'].map((n) => [...enc.encode(n)]),
      [...enc.encode('Raw'), 0xe9],
      [...enc.encode('Utf'), 0xc3, 0xa9],
    ];
    const head = enc.encode(
      '%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]',
    );
    const pdf: number[] = [...head];
    names.forEach((n, i) => pdf.push(...enc.encode(`/K${i}/`), ...n));
    pdf.push(...enc.encode('>>\nendobj\ntrailer\n<</Root 1 0 R/Size 4>>\n%%EOF'));
    const doc = Document.openDocument(new Uint8Array(pdf), 'application/pdf') as PDFDocument;
    try {
      const page = doc.loadPage(0).getObject();
      names.forEach((n, i) => {
        const content = new Uint8Array([0x2f, ...n, ...enc.encode(' Do')]);
        const mine = [...contentNames(content).xobjects];
        expect(mine, `name ${i}`).toEqual([page.get(`K${i}`).asName()]);
      });
    } finally {
      doc.destroy();
    }
  });
});

describe('contentNames: patterns and graphics states', () => {
  it('lists the pattern names of scn and SCN and the names of gs', () => {
    const n = contentNames(enc.encode('/Pattern cs /P1 scn 0.5 /P2 SCN 1 0 0 scn /GS1 gs'));
    expect([...n.patterns].sort()).toEqual(['P1', 'P2']);
    expect([...n.states]).toEqual(['GS1']);
  });
});

describe('dropUnpaintedState', () => {
  const drop = (s: string): string | null => {
    const out = dropUnpaintedState(enc.encode(s));
    return out === null ? null : dec.decode(out).replace(/\s+/g, ' ').trim();
  };

  it('drops a pattern colour nothing paints with, as MuPDF leaves it after removing the path', () => {
    expect(drop('q /Pattern cs /P1 scn Q')).toBe('q /Pattern cs Q');
    expect(drop('q /Pattern cs 0.5 0.2 /P1 scn Q 0 0 1 rg 0 0 5 5 re f')).toBe('q /Pattern cs Q 0 0 1 rg 0 0 5 5 re f');
  });

  it('keeps a pattern something paints with, also through a form, text or an inline image', () => {
    for (const s of ['/Pattern cs /P1 scn 0 0 5 5 re f', '/Pattern cs /P1 scn /Fm1 Do', '/Pattern cs /P1 scn BT (a) Tj ET', '/Pattern cs /P1 scn BI /W 1 ID x EI', '/Pattern CS /P1 SCN 0 0 5 5 re S'])
      expect(drop(s), s).toBeNull();
  });

  it('drops a pattern replaced by another colour before any painting, or painting of the other kind', () => {
    expect(drop('/Pattern cs /P1 scn 1 0 0 rg 0 0 5 5 re f')).toBe('/Pattern cs 1 0 0 rg 0 0 5 5 re f');
    expect(drop('/Pattern cs /P1 scn 0 0 5 5 re S')).toBe('/Pattern cs 0 0 5 5 re S');
    expect(drop('/Pattern CS /P1 SCN 0 0 5 5 re f')).toBe('/Pattern CS 0 0 5 5 re f');
  });

  it('drops a graphics state nothing paints under, and keeps one anything paints under', () => {
    expect(drop('q /GS1 gs 0 0 1 rg Q 0 0 5 5 re f')).toBe('q 0 0 1 rg Q 0 0 5 5 re f');
    expect(drop('/GS1 gs')).toBe('');
    expect(drop('q /GS1 gs q Q /Sh1 sh Q')).toBeNull();
    expect(drop('/GS1 gs /GS2 gs 0 0 5 5 re S')).toBeNull();
  });

  it('restores what q saved, and a Q with nothing saved resets', () => {
    expect(drop('/Pattern cs /P1 scn q 1 0 0 rg Q 0 0 5 5 re f')).toBeNull();
    expect(drop('/Pattern cs /P1 scn Q 0 0 5 5 re f')).toBe('/Pattern cs Q 0 0 5 5 re f');
  });

  it('ignores names in strings and inline image data, and throws on content cut off', () => {
    expect(drop('(/P1 scn) Tj BI /W 1 ID /P1 scn EI')).toBeNull();
    expect(() => dropUnpaintedState(enc.encode('/GS1 gs (open'))).toThrow(/unreadable-content/);
  });

  it('handles a hostile run of graphics states and q without quadratic work', () => {
    const n = 50_000;
    const started = Date.now();
    const out = dropUnpaintedState(enc.encode('/G gs q '.repeat(n)));
    expect(out).not.toBeNull();
    expect(dec.decode(out!)).not.toContain('gs');
    expect(Date.now() - started).toBeLessThan(5000);
    // painting under all of them keeps every one
    expect(dropUnpaintedState(enc.encode(`${'/G gs q '.repeat(n)}0 0 5 5 re f`))).toBeNull();
  });
});
