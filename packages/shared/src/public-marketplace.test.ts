import { describe, expect, it } from 'vitest';
import {
  categoriesProblem,
  DIRECTORY_TEXTS,
  filterCards,
  hiddenBecause,
  LISTING_TEXTS,
  type PublicCard,
  pick,
  slugFrom,
  slugProblem,
  textsProblem,
} from './public-marketplace';

const card = (over: Partial<PublicCard>): PublicCard => ({
  kind: 'offer',
  slug: 'x',
  title: 'Funded challenge',
  summary: 'Up to 30% per challenge',
  categories: [],
  countries: [],
  ...over,
});

describe('the public marketplace (MKP-1)', () => {
  it('addresses: made from titles, checked, some kept for the directory', () => {
    expect(slugFrom('Funded Challenge 50K — Pro!')).toBe('funded-challenge-50k-pro');
    expect(slugFrom('Desafío Financiado')).toBe('desafio-financiado');
    expect(slugProblem('funded-50k')).toBeNull();
    for (const bad of ['', 'Funded', 'a--b', '-a', 'a-', 'a b', 'x'.repeat(81), 'picture', 7])
      expect(slugProblem(bad), String(bad)).not.toBeNull();
  });

  it('texts: per language, within their lengths, only known ones', () => {
    expect(textsProblem({ title: { en: 'Hi', es: 'Hola' } }, LISTING_TEXTS)).toBeNull();
    expect(textsProblem({ seoTitle: { en: 'x'.repeat(71) } }, LISTING_TEXTS)).toMatch(/at most 70/);
    expect(textsProblem({ nope: { en: 'x' } }, LISTING_TEXTS)).toMatch(/no text nope/);
    expect(textsProblem({ title: { eng: 'x' } }, DIRECTORY_TEXTS)).toMatch(/not a language/);
    expect(textsProblem({ intro: 'x' }, DIRECTORY_TEXTS)).toMatch(/per language/);
    expect(pick({ title: { en: 'Hi', es: '' } }, 'title', 'es')).toBe('Hi');
    expect(pick({ title: { en: 'Hi', es: 'Hola' } }, 'title', 'es')).toBe('Hola');
  });

  it('categories: keys once, an English name', () => {
    expect(categoriesProblem([{ key: 'prop-firms', label: { en: 'Prop firms', es: 'Firmas' } }])).toBeNull();
    expect(categoriesProblem([{ key: 'Prop', label: { en: 'x' } }])).toMatch(/Category 1/);
    expect(
      categoriesProblem([
        { key: 'a', label: { en: 'A' } },
        { key: 'a', label: { en: 'B' } },
      ]),
    ).toMatch(/twice/);
    expect(categoriesProblem([{ key: 'a', label: { es: 'A' } }])).toMatch(/English/);
  });

  it('filters: only those shown apply; staff order is kept', () => {
    const cards = [
      card({ slug: 'a', categories: ['prop'], countries: ['ES'] }),
      card({ slug: 'b', kind: 'brand', title: 'Second brand', countries: null }),
      card({ slug: 'c', countries: [], summary: 'Crypto offer' }),
    ];
    const all = ['search', 'kind', 'category', 'country'];
    const slugs = (q: object, shown = all) => filterCards(cards, q, shown).map((c) => c.slug);
    expect(slugs({})).toEqual(['a', 'b', 'c']);
    expect(slugs({ kind: 'brand' })).toEqual(['b']);
    expect(slugs({ category: 'prop' })).toEqual(['a']);
    // A country keeps offers that take it (or every country), not brands
    expect(slugs({ country: 'es' })).toEqual(['a', 'c']);
    expect(slugs({ country: 'FR' })).toEqual(['c']);
    expect(slugs({ q: 'CRYPTO' })).toEqual(['c']);
    // A filter staff hide does nothing, even when asked for in the address
    expect(slugs({ kind: 'brand', q: 'crypto' }, ['category'])).toEqual(['a', 'b', 'c']);
  });

  it('only what staff published, and still live, is shown', () => {
    const offer = { status: 'ACTIVE', visibility: 'PUBLIC' };
    const base = { published: true, directoryPublished: true, kind: 'offer', offer };
    expect(hiddenBecause(base)).toBeNull();
    expect(hiddenBecause({ ...base, directoryPublished: false })).toMatch(/marketplace/);
    expect(hiddenBecause({ ...base, published: false })).toMatch(/Not published/);
    expect(hiddenBecause({ ...base, offer: { ...offer, status: 'PAUSED' } })).toMatch(/not active/);
    expect(hiddenBecause({ ...base, offer: { ...offer, visibility: 'PRIVATE' } })).toMatch(/private/);
    expect(hiddenBecause({ ...base, offer: null })).toMatch(/gone/);
    expect(hiddenBecause({ ...base, offer: { ...offer, advertiserActive: false } })).toMatch(/advertiser/);
    const brand = { isActive: true, joinFromOtherBrands: 'apply' };
    const b = { published: true, directoryPublished: true, kind: 'brand', targetBrand: brand };
    expect(hiddenBecause(b)).toBeNull();
    expect(hiddenBecause({ ...b, targetBrand: { ...brand, isActive: false } })).toMatch(/closed/);
    expect(hiddenBecause({ ...b, targetBrand: { ...brand, joinFromOtherBrands: 'off' } })).toMatch(
      /may not join/,
    );
  });
});
