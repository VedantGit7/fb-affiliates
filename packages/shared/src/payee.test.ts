import { describe, expect, it } from 'vitest';
import { nameWords, payeeCheck, payeeMatches } from './payee';

describe('payeeMatches', () => {
  it('ignores case, accents, punctuation and order', () => {
    expect(nameWords("  José  O'Brien-Núñez ")).toEqual(['jose', 'obrien', 'nunez']);
    expect(payeeMatches('José Núñez', 'JOSE NUNEZ')).toBe(true);
    expect(payeeMatches('Anna Schmidt', 'Schmidt, Anna')).toBe(true);
    expect(payeeMatches('Jürgen Groß', 'Jurgen Gross')).toBe(true);
  });

  it('allows a middle name to be left out on either side, not the first or last name', () => {
    expect(payeeMatches('Mary Ann Smith', 'Mary Smith')).toBe(true);
    expect(payeeMatches('Mary Ann Smith', 'Mary Ann Smith')).toBe(true);
    expect(payeeMatches('Mary Smith', 'Mary Jane Smith')).toBe(true);
    expect(payeeMatches('Mary Ann Smith', 'Ann Smith')).toBe(false);
    expect(payeeMatches('Mary Ann Smith', 'Mary Ann')).toBe(false);
    expect(payeeMatches('Mary Ann Smith', 'Mary Jane Smith')).toBe(false);
  });

  it('refuses another person', () => {
    expect(payeeMatches('Anna Schmidt', 'Peter Schmidt')).toBe(false);
    expect(payeeMatches('Anna Schmidt', '')).toBe(false);
    expect(payeeMatches('', 'Anna Schmidt')).toBe(false);
  });

  it('reads company forms either way', () => {
    expect(payeeMatches('Acme Trading Limited', 'ACME TRADING LTD.')).toBe(true);
    expect(payeeMatches('Acme Trading Ltd', 'Acme Trading')).toBe(false);
    expect(payeeMatches('Prime Corporation', 'Prime Corp')).toBe(true);
  });

  it('one-word names must be that word', () => {
    expect(payeeMatches('Madonna', 'madonna')).toBe(true);
    expect(payeeMatches('Madonna', 'Madonna Ciccone')).toBe(false);
  });
});

describe('payeeCheck', () => {
  it('compares only with a verified name and a holder name', () => {
    expect(payeeCheck('Anna Schmidt', { accountHolder: 'Anna Schmidt', iban: 'x' })).toBe(true);
    expect(payeeCheck('Anna Schmidt', { accountHolder: 'Ben Ode' })).toBe(false);
    expect(payeeCheck('Anna Schmidt', { email: 'a@b.c' })).toBeNull();
    expect(payeeCheck(null, { accountHolder: 'Anna Schmidt' })).toBeNull();
    expect(payeeCheck('  ', { accountHolder: 'Anna Schmidt' })).toBeNull();
  });
});
