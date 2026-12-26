/**
 * Payee lock (SPEC FIN-8): once a partner's name is verified (their ID, or a company's
 * registration), the holder of a payout account must be that name. Names are compared loosely,
 * as people write them: case, accents, punctuation and word order do not matter, a middle name
 * may be left out on either side, and a company's legal form may be written out or shortened
 * ("Ltd" or "Limited"). The words of one name must all be in the other, and both must start and
 * end with the same words (in any order: "Schmidt, Anna" is "Anna Schmidt").
 */

/** The payout methods' field with the account holder's name */
export const HOLDER_FIELD = 'accountHolder';

/** Company forms written either way */
const FORMS: Record<string, string> = {
  limited: 'ltd',
  incorporated: 'inc',
  corporation: 'corp',
  company: 'co',
  gesellschaft: 'gmbh',
  llc: 'llc',
  plc: 'plc',
};

/** The words of a name, lower case, without accents or punctuation. */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) => FORMS[w] ?? w);
}

/** Whether a payout account's holder name is the verified name. */
export function payeeMatches(verifiedName: string, holderName: string): boolean {
  const verified = nameWords(verifiedName);
  const holder = nameWords(holderName);
  if (!verified.length || !holder.length) return false;
  const v = new Set(verified);
  const h = new Set(holder);
  const within = (a: string[], b: Set<string>) => a.every((w) => b.has(w));
  if (!within(holder, v) && !within(verified, h)) return false;
  const ends = (a: string[]) => [a[0] as string, a[a.length - 1] as string];
  return within(ends(verified), h) && within(ends(holder), v);
}

/**
 * The payee check for one account: true or false when there is a verified name and the method has
 * a holder name, otherwise null (nothing to compare).
 */
export function payeeCheck(
  verifiedName: string | null | undefined,
  details: Record<string, string>,
): boolean | null {
  const holder = details[HOLDER_FIELD];
  if (!verifiedName?.trim() || !holder?.trim()) return null;
  return payeeMatches(verifiedName, holder);
}
