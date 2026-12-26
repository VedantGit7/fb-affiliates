/**
 * The lists staff can edit (SET-7), stored on the brand (`brands.lists`): where partners' traffic
 * comes from (asked at sign-up), reasons offered when something is refused, and tags suggested for
 * partners. A list staff never saved has the built-in entries. Records keep the text they were
 * given, so removing an entry changes nothing already saved.
 */
import { TRAFFIC_SOURCES } from './signup-fields';

export const LIST_KEYS = ['trafficSources', 'rejectionReasons', 'partnerTags'] as const;
export type ListKey = (typeof LIST_KEYS)[number];
export type Lists = Record<ListKey, string[]>;

export interface ListInfo {
  key: ListKey;
  label: string;
  help: string;
  /** The sign-up form needs something to choose from */
  min: number;
  maxLength: number;
}

export const LIST_INFO: ListInfo[] = [
  {
    key: 'trafficSources',
    label: 'Traffic sources',
    help: 'What applicants can tick under “Where your traffic comes from”. Entries you add are shown to partners as you write them, in every language.',
    min: 1,
    maxLength: 80,
  },
  {
    key: 'rejectionReasons',
    label: 'Reasons for refusing',
    help: 'Offered when a partner, document, commission or payment is refused. Staff can still write their own.',
    min: 0,
    maxLength: 200,
  },
  {
    key: 'partnerTags',
    label: 'Partner tags',
    help: 'Suggested when a partner is tagged, beside the tags already in use.',
    min: 0,
    maxLength: 32,
  },
];
export const MAX_LIST_ENTRIES = 50;

export const DEFAULT_LISTS: Lists = {
  trafficSources: [...TRAFFIC_SOURCES],
  rejectionReasons: [
    'Incomplete or wrong details',
    'We could not check who you are',
    'Traffic source not allowed',
    'Website or channel does not fit our programme',
    'Duplicate account',
    'Self-referral',
    'Breaks the partner agreement',
  ],
  partnerTags: [],
};

/** Trims, drops blanks and repeats (whatever the capitals), keeps the order. */
export function cleanList(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  return entries
    .map((e) => e.trim().replace(/\s+/g, ' '))
    .filter((e) => {
      const k = e.toLowerCase();
      if (!e || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** The brand's lists; built-in entries where staff saved none. */
export function readLists(raw: unknown): Lists {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as Lists;
  for (const { key, min, maxLength } of LIST_INFO) {
    const v = o[key];
    const list = Array.isArray(v)
      ? cleanList(v.filter((x): x is string => typeof x === 'string' && x.length <= maxLength)).slice(
          0,
          MAX_LIST_ENTRIES,
        )
      : null;
    out[key] = list && list.length >= min ? list : [...DEFAULT_LISTS[key]];
  }
  return out;
}
