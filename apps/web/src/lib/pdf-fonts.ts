/**
 * The font of every PDF (invoices, reports, earnings by month): Inter (OFL, apps/web/assets/fonts),
 * so names in any Latin, Greek or Cyrillic script print.
 *
 * A PDF carries only the letters it uses. The library that cuts the font down writes the position
 * of each letter halved, so a letter after one of odd length was drawn from the wrong place, or
 * not at all, while the text in the file stayed right. `pdfFontkit` gives every letter an even
 * length, as font files have it.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fontkit from '@pdf-lib/fontkit';

let fonts: Promise<[Uint8Array, Uint8Array]> | null = null;

/**
 * Regular and semibold, read from apps/web/assets/fonts: the server's working folder is apps/web
 * in dev, tests and the standalone build (next.config's outputFileTracingIncludes copies the fonts
 * there).
 */
export function loadFonts() {
  if (!fonts) {
    const dir = path.join(/* turbopackIgnore: true */ process.cwd(), 'assets', 'fonts');
    fonts = Promise.all([
      readFile(path.join(dir, 'Inter_400Regular.ttf')),
      readFile(path.join(dir, 'Inter_600SemiBold.ttf')),
    ]);
    fonts.catch(() => {
      fonts = null;
    });
  }
  return fonts;
}

/** The parts of the library's subset that are patched; they are not in its types. */
interface GlyphSubset {
  glyf: Uint8Array[];
  offset: number;
  _addGlyph(gid: number): number;
}

export const pdfFontkit: typeof fontkit = {
  ...fontkit,
  create(data: Uint8Array, name?: string) {
    const font = fontkit.create(data, name);
    const createSubset = font.createSubset.bind(font);
    font.createSubset = () => {
      const subset = createSubset();
      const glyphs = subset as unknown as GlyphSubset;
      const add = glyphs._addGlyph.bind(subset);
      glyphs._addGlyph = (gid) => {
        const at = add(gid);
        const glyph = glyphs.glyf[at];
        if (glyph && glyph.length % 2) {
          // The library brings its own Buffer and takes no other
          const Own = glyph.constructor as typeof Buffer;
          glyphs.glyf[at] = Own.concat([glyph, Own.alloc(1)]);
          glyphs.offset += 1;
        }
        return at;
      };
      return subset;
    };
    return font;
  },
};
