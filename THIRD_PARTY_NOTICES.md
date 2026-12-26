# Third-party notices

## Refferq

Parts of this software are based on **Refferq** (https://github.com/Refferq/Refferq, commit `25df659`), used under the MIT License.
The full copyright notice and license text are in [`licenses/Refferq-MIT.txt`](licenses/Refferq-MIT.txt), and must be kept with any copy or substantial portion of that code.

## Dependencies

npm dependencies keep their own licenses (in `node_modules/*/LICENSE`).
Only permissive licenses are allowed: MIT, Apache-2.0, BSD or ISC (see `spec/STACK.md`).
To list them, run `pnpm licenses list`.

## Fonts

- **Inter** (via `@fontsource-variable/inter`, 5.3.0), © The Inter Project Authors, under the SIL Open Font License 1.1. The license text ships with the package (`node_modules/@fontsource-variable/inter/LICENSE`). Fonts under OFL-1.1 are an allowed exception to the list above.
- **Inter** static TTF files (Regular 400, SemiBold 600, version 4.001) in `apps/web/assets/fonts/`, embedded in the self-billing invoice PDFs; © The Inter Project Authors, under the SIL Open Font License 1.1. The license text is kept beside them in `apps/web/assets/fonts/OFL.txt`. Taken from `@expo-google-fonts/inter` 0.4.3.

## Map data

- The country outlines in `apps/web/src/components/world-map.json` are made from **Natural Earth** (public domain) through `world-atlas` 2.0.2, © Michael Bostock, under the ISC license, with `apps/web/scripts/world-map.mjs`.

## Brand assets

- The Funded Beyond logos in `apps/web/public/brand/` and `apps/web/src/app/icon.svg` / `apple-icon.png` are registered trademarks of Funded Beyond, copied unchanged from `Registered Logos FundedBeyond/`. They are not covered by any open-source license.
