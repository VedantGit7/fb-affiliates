/**
 * Country fields in API input: every route checks codes against the same ISO list the pickers
 * show (`@fb/shared/countries`), so "XX" is refused wherever it is sent. "UK" is read as GB.
 */
import { normaliseCountry, parseCountryList } from '@fb/shared/countries';
import { z } from 'zod';

const MESSAGE = 'Choose a country from the list';

/** One country, required */
export const countryCode = z.string().transform((v, ctx) => {
  const c = normaliseCountry(v);
  if (!c) {
    ctx.addIssue({ code: 'custom', message: MESSAGE });
    return z.NEVER;
  }
  return c;
});

/** One country, or none ("" and null clear it) */
export const optionalCountry = z
  .string()
  .nullable()
  .transform((v, ctx) => {
    if (v == null || !v.trim()) return null;
    const c = normaliseCountry(v);
    if (!c) {
      ctx.addIssue({ code: 'custom', message: MESSAGE });
      return z.NEVER;
    }
    return c;
  });

/** A list of countries, each once (an empty list is allowed) */
export const countryList = z.array(z.string()).transform((v, ctx) => {
  const { codes, bad } = parseCountryList(v);
  if (bad.length) {
    ctx.addIssue({ code: 'custom', message: `“${bad[0]}” is not a country code` });
    return z.NEVER;
  }
  return codes;
});
