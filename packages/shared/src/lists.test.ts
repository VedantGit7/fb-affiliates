import { describe, expect, it } from 'vitest';
import { cleanList, DEFAULT_LISTS, LIST_INFO, LIST_KEYS, readLists } from './lists';

describe('lists staff can edit (SET-7)', () => {
  it('has the built-in entries until staff save a list', () => {
    expect(readLists({})).toEqual(DEFAULT_LISTS);
    expect(readLists(null)).toEqual(DEFAULT_LISTS);
    expect(LIST_INFO.map((l) => l.key)).toEqual([...LIST_KEYS]);
  });
  it('keeps what staff saved, in their order', () => {
    const l = readLists({ trafficSources: ['Podcast', 'YouTube'], rejectionReasons: [], partnerTags: 'x' });
    expect(l.trafficSources).toEqual(['Podcast', 'YouTube']);
    // An empty list is a choice, but the sign-up form needs at least one source
    expect(l.rejectionReasons).toEqual([]);
    expect(l.partnerTags).toEqual([]);
    expect(readLists({ trafficSources: [] }).trafficSources).toEqual(DEFAULT_LISTS.trafficSources);
  });
  it('drops blanks and repeats', () =>
    expect(cleanList([' YouTube ', '', 'youtube', 'Paid  ads'])).toEqual(['YouTube', 'Paid ads']));
});
