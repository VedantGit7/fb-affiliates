import { describe, expect, it } from 'vitest';
import { loadFonts, pdfFontkit } from './pdf-fonts';

type Stream = { on(e: 'data', f: (b: Uint8Array) => void): Stream; on(e: 'end', f: () => void): Stream };

/** Each letter's outline, from the cut-down font a PDF would carry. */
async function outlines(bytes: Uint8Array, text: string) {
  const font = pdfFontkit.create(bytes);
  const subset = font.createSubset();
  const run = font.layout(text).glyphs;
  const at = run.map((g) => subset.includeGlyph(g as never) as unknown as number);
  const parts: Uint8Array[] = [];
  await new Promise<void>((done) => {
    (subset.encodeStream() as unknown as Stream).on('data', (b) => parts.push(b)).on('end', done);
  });
  const small = pdfFontkit.create(Buffer.concat(parts));
  const draw = (f: typeof font, gid: number) =>
    (f.getGlyph(gid) as unknown as { path: { toSVG(): string } }).path.toSVG();
  return run.map((g, i) => ({
    letter: String.fromCodePoint(...(g.codePoints ?? [])),
    whole: draw(font, g.id as unknown as number),
    cut: draw(small, at[i] as number),
  }));
}

describe('the font in PDFs', () => {
  it('draws every letter as the whole font does', async () => {
    const text = 'Earnings by month: $1,234.56 – Über Łódź Ελλάδα Привет (refunds) 0123456789';
    for (const bytes of await loadFonts()) {
      const letters = await outlines(bytes, text);
      expect(letters.length).toBeGreaterThan(60);
      for (const l of letters) expect(l.cut, `the letter “${l.letter}”`).toBe(l.whole);
    }
  });
});
