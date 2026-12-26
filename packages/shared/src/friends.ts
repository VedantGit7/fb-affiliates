/**
 * Refer a friend (SPEC RAF-1 to RAF-3, BEY-15): traders invite friends and both can get something.
 * It stands apart from the partner programme: its own tables, rewards, fraud rules and reports.
 *
 * What is here is pure (no database, no Node APIs), so the engine, the widget and the admin screens
 * read the same rules:
 *   FriendSettings   how it works day to day (the code's pattern, approval, where the widget goes);
 *                    a change counts at once
 *   FriendRules      who may take part, what is given and when; a change counts from a date
 *   FriendFraud      the fraud rules with their points
 *   FriendLook       the widget's texts (per language), colours and parts
 *
 * Every value here is an example staff change on Admin → Refer a friend.
 */
import type { RuleParam } from './fraud';

// ─── Rewards and rules (count from a date) ───────────────────────────

export const REWARD_KINDS = ['DISCOUNT', 'CREDIT', 'CASH'] as const;
export type FriendRewardKind = (typeof REWARD_KINDS)[number];
export const REWARD_KIND_LABEL: Record<FriendRewardKind, string> = {
  DISCOUNT: 'Next-challenge discount',
  CREDIT: 'Challenge credit',
  CASH: 'Cash',
};

export type FriendRewardTerms =
  | { kind: 'DISCOUNT'; percent: number }
  | { kind: 'CREDIT' | 'CASH'; cents: number };

export interface FriendRewardRow {
  id: string;
  /** Empty: every product */
  productIds: string[];
  /** For the trader who invited */
  referrer: FriendRewardTerms | null;
  /** For the friend who bought */
  friend: FriendRewardTerms | null;
}

export interface CountryRule {
  mode: 'all' | 'only' | 'except';
  codes: string[];
}

export interface FriendRules {
  /** The first row that names the product counts; a row without products is for every product */
  rewards: FriendRewardRow[];
  /** What a friend gets off their first purchase by typing the trader's code; null = nothing */
  welcomePercent: number | null;
  /** Days between the purchase and the reward (the refund window) */
  waitDays: number;
  /** How many purchases of one friend are rewarded; 0 = every one */
  purchasesPerFriend: number;
  /** Paid resets count like purchases */
  resets: boolean;
  /** Sales below this do not count, in cents of the base currency after tax */
  minSaleCents: number;
  /** Friends a trader can be rewarded for; null = no limit */
  perMonth: number | null;
  total: number | null;
  /** The trader must have bought before they can invite */
  needsPurchase: boolean;
  /** Traders who came through a partner may invite friends */
  partnerTradersInvite: boolean;
  /** People with a partner account may invite friends as a trader too */
  partnersInvite: boolean;
  memberCountries: CountryRule;
  friendCountries: CountryRule;
  /** A friend who belongs to a partner still gives rewards (the partner is paid as well) */
  partnerTradersCount: boolean;
  /** A refund of part of the price takes the reward back, or only a full one does */
  partialRefund: 'TAKE_BACK' | 'KEEP';
  /** Days a reward code can be used; null = for good */
  codeDays: number | null;
}

/** An example to start from: 20% off the next challenge for the trader, 10% for the friend. */
export const EXAMPLE_RULES: FriendRules = {
  rewards: [
    {
      id: 'every',
      productIds: [],
      referrer: { kind: 'DISCOUNT', percent: 20 },
      friend: { kind: 'DISCOUNT', percent: 10 },
    },
  ],
  welcomePercent: null,
  waitDays: 14,
  purchasesPerFriend: 1,
  resets: false,
  minSaleCents: 0,
  perMonth: 10,
  total: null,
  needsPurchase: true,
  partnerTradersInvite: true,
  partnersInvite: false,
  memberCountries: { mode: 'all', codes: [] },
  friendCountries: { mode: 'all', codes: [] },
  partnerTradersCount: false,
  partialRefund: 'TAKE_BACK',
  codeDays: 90,
};

export const MAX_REWARD_ROWS = 50;

export const countryAllowed = (rule: CountryRule, country: string | null | undefined): boolean =>
  rule.mode === 'all'
    ? true
    : rule.mode === 'only'
      ? !!country && rule.codes.includes(country)
      : !country || !rule.codes.includes(country);

/** The reward row for a product: one that names it first, else the first for every product. */
export function rewardRowFor(rules: FriendRules, productId: string | null): FriendRewardRow | null {
  return (
    (productId && rules.rewards.find((r) => r.productIds.includes(productId))) ||
    rules.rewards.find((r) => r.productIds.length === 0) ||
    null
  );
}

/** Whether a set of rules gives cash anywhere (off until the lawyer has answered, OPEN-ITEMS 2.8). */
export const givesCash = (rules: FriendRules): boolean =>
  rules.rewards.some((r) => r.referrer?.kind === 'CASH' || r.friend?.kind === 'CASH');

/** What a reward costs on a sale of `saleCents`, as if the next purchase were the same product. */
export const rewardCostCents = (r: FriendRewardTerms | null, saleCents: number): number =>
  !r ? 0 : r.kind === 'DISCOUNT' ? Math.round((saleCents * r.percent) / 100) : r.cents;

// ─── Settings (count at once) ────────────────────────────────────────

export interface FriendSettings {
  /** {n} becomes n random letters and digits, e.g. "FRIEND-{6}" */
  codePattern: string;
  rewardCodePattern: string;
  /** Days between opening the link and signing up */
  linkDays: number;
  /** Where a friend's link leads; null = the website the partner links use */
  landingUrl: string | null;
  /** A friend may also type the trader's code at checkout */
  typedCodes: boolean;
  approval: 'STAFF' | 'AUTO';
  /** How challenge credit is given: a code worth the amount, or a webhook to the website */
  creditBy: 'CODE' | 'WEBSITE';
  /** Whose trader IDs the website signs (a platform key) */
  traderPlatform: string;
  /** Websites that may show the widget, e.g. "https://app.example.com" */
  sites: string[];
}

export const DEFAULT_FRIEND_SETTINGS: FriendSettings = {
  codePattern: 'FRIEND-{6}',
  rewardCodePattern: 'THANKS-{8}',
  linkDays: 30,
  landingUrl: null,
  typedCodes: true,
  approval: 'STAFF',
  creditBy: 'CODE',
  traderPlatform: 'match_trader',
  sites: [],
};

export const MAX_SITES = 20;

const PLACE = /\{(\d{1,2})\}/g;
/** What is wrong with a code pattern, or null. */
export function codePatternError(pattern: string): string | null {
  const places = [...pattern.matchAll(PLACE)];
  const rest = pattern.replace(PLACE, '');
  const n = Number(places[0]?.[1] ?? 0);
  if (places.length !== 1) return 'Put {6} once where the random letters and digits go, e.g. FRIEND-{6}';
  if (n < 5 || n > 12) return 'Between {5} and {12} random letters and digits';
  if (!/^[A-Z0-9_-]*$/.test(rest)) return 'Use capital letters, digits, - and _ around {6}';
  if (rest.length + n > 24) return 'A code can have at most 24 characters';
  return null;
}

/** Without 0, O, 1, I and L, which people mix up when they type a code */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A code from a pattern. `random(n)` gives a whole number from 0 to n − 1. */
export const codeFrom = (pattern: string, random: (n: number) => number): string =>
  pattern.replace(PLACE, (_, n: string) =>
    Array.from({ length: Number(n) }, () => CODE_ALPHABET[random(CODE_ALPHABET.length)]).join(''),
  );

/** A trader's or reward's code as people may type it. */
export const isFriendCode = (v: string) => /^[A-Z0-9][A-Z0-9_-]{3,23}$/.test(v);
export const cleanFriendCode = (v: string) => v.trim().toUpperCase();

/** An address a widget may be shown on: https, or http on this computer for tests. */
export function siteOrigin(value: string): string | null {
  try {
    const u = new URL(value.trim());
    const local = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/.test(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Stored settings over the defaults; unknown keys are dropped. */
export function friendSettings(stored: unknown): FriendSettings {
  const s = object(stored);
  const out = { ...DEFAULT_FRIEND_SETTINGS } as Record<string, unknown>;
  for (const [k, d] of Object.entries(DEFAULT_FRIEND_SETTINGS)) {
    const v = s[k];
    if (v === undefined) continue;
    if (k === 'landingUrl' ? v === null || typeof v === 'string' : typeof v === typeof d) out[k] = v;
  }
  return out as unknown as FriendSettings;
}

// ─── States ──────────────────────────────────────────────────────────

export const REWARD_STATES = [
  'WAITING',
  'REVIEW',
  'TO_APPROVE',
  'APPROVED',
  'GIVEN',
  'REJECTED',
  'TAKEN_BACK',
] as const;
export type FriendRewardState = (typeof REWARD_STATES)[number];
export const REWARD_STATE_LABEL: Record<FriendRewardState, string> = {
  WAITING: 'Waiting time running',
  REVIEW: 'Held for review',
  TO_APPROVE: 'To approve',
  APPROVED: 'Approved, to be given',
  GIVEN: 'Given',
  REJECTED: 'Not given',
  TAKEN_BACK: 'Taken back',
};
/** A refund can still take these back */
export const OPEN_REWARD_STATES: FriendRewardState[] = [
  'WAITING',
  'REVIEW',
  'TO_APPROVE',
  'APPROVED',
  'GIVEN',
];

/** Why a friend does not count */
export const REFUSALS = {
  FORGED: 'The link was changed or not made by us',
  EXPIRED: 'Signed up too long after opening the link',
  OWN: 'The trader’s own link or code',
  NOT_NEW: 'Had bought before',
  LOOP: 'The trader was invited by this friend, directly or through others',
  BLOCKED: 'The trader who invited is blocked',
  COUNTRY: 'Friends from this country do not take part',
  TYPED_OFF: 'Codes typed at checkout do not count',
} as const;
export type Refusal = keyof typeof REFUSALS;

/** Why a purchase of a friend gave no reward, or less */
export const SKIP_REASONS = {
  LIMIT_MONTH: 'The trader reached the limit for the month',
  LIMIT_TOTAL: 'The trader reached their limit',
  FRAUD: 'Rejected in review',
  STAFF: 'Not approved',
  BLOCKED: 'The trader is blocked',
} as const;
export type SkipReason = keyof typeof SKIP_REASONS;

// ─── Fraud rules (count at once, for purchases from then on) ─────────

export interface FriendFraudRuleDefinition {
  key: string;
  label: string;
  help: string;
  weight: number;
  params: Record<string, number>;
  paramSpecs: RuleParam[];
}

const p = (key: string, label: string, min: number, max: number): RuleParam => ({ key, label, min, max });

export const FRIEND_FRAUD_RULES = [
  {
    key: 'same_payment',
    label: 'Same payment details as the trader',
    help: 'The friend paid with the card, wallet or account the trader uses: they invited themselves.',
    weight: 100,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'same_email',
    label: 'Same email as the trader',
    help: 'The friend’s email is the trader’s with dots or a +tag.',
    weight: 100,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'same_device',
    label: 'Same device as the trader',
    help: 'The friend signed up or bought on a device the trader uses.',
    weight: 60,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'same_name',
    label: 'Same name as the trader',
    help: 'The friend bought under the trader’s name.',
    weight: 40,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'same_ip',
    label: 'Same internet address as the trader',
    help: 'Both were seen on one internet address. It can also be one household, so it weighs less.',
    weight: 35,
    params: { days: 30 },
    paramSpecs: [p('days', 'Within (days)', 1, 365)],
  },
  {
    key: 'shared_between_friends',
    label: 'Friends who share a device, payment or address',
    help: 'Other friends of the same trader have this friend’s device, payment details or internet address.',
    weight: 50,
    params: { friends: 1 },
    paramSpecs: [p('friends', 'Other friends at least', 1, 100)],
  },
  {
    key: 'ring',
    label: 'Ring',
    help: 'Somebody further up or down the chain of invitations has this friend’s device or payment details.',
    weight: 60,
    params: { levels: 5 },
    paramSpecs: [p('levels', 'Steps of the chain to look at', 2, 20)],
  },
  {
    key: 'burst',
    label: 'Many friends at once',
    help: 'The trader’s friends joined in a short while.',
    weight: 25,
    params: { friends: 5, hours: 24 },
    paramSpecs: [p('friends', 'Friends at least', 2, 1000), p('hours', 'Within (hours)', 1, 720)],
  },
  {
    key: 'refunds',
    label: 'Many refunds among the friends',
    help: 'A large part of what the trader’s earlier friends bought was refunded or charged back.',
    weight: 40,
    params: { percent: 40, purchases: 3 },
    paramSpecs: [
      p('percent', 'Refunded at least (%)', 1, 100),
      p('purchases', 'Only with at least (purchases)', 1, 1000),
    ],
  },
] as const satisfies readonly FriendFraudRuleDefinition[];
export type FriendFraudKey = (typeof FRIEND_FRAUD_RULES)[number]['key'];

export interface FriendFraudRule {
  key: FriendFraudKey;
  enabled: boolean;
  weight: number;
  params: Record<string, number>;
}
export interface FriendFraud {
  /** Points from which a purchase is held for review (1–100) */
  threshold: number;
  rules: FriendFraudRule[];
}

const inside = (v: unknown, min: number, max: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;

/** The stored fraud rules over the catalogue; what is missing has the example values. */
export function friendFraud(stored: unknown): FriendFraud {
  const s = object(stored);
  const rows = Array.isArray(s.rules) ? s.rules.map(object) : [];
  return {
    threshold: inside(s.threshold, 1, 100, 50),
    rules: FRIEND_FRAUD_RULES.map((d) => {
      const r = rows.find((x) => x.key === d.key) ?? {};
      const params = object(r.params);
      return {
        key: d.key,
        enabled: r.enabled !== false,
        weight: inside(r.weight, 0, 100, d.weight),
        params: Object.fromEntries(
          (d.paramSpecs as readonly RuleParam[]).map((x) => [
            x.key,
            inside(params[x.key], x.min, x.max, (d.params as Record<string, number>)[x.key] ?? x.min),
          ]),
        ),
      };
    }),
  };
}

// ─── The widget: texts, colours, parts ───────────────────────────────

/**
 * Every text of the widget with its example in English and Spanish. {…} is filled in:
 *   {my_reward} {friend_reward}   what both get, from the rules that count now
 *   {days}                        the waiting time        {n}  a number     {date}  a day
 *   {reward} {percent} {amount} {code} {link}
 */
export const FRIEND_TEXTS = {
  title: { group: 'Top', en: 'Invite a friend', es: 'Invita a un amigo' },
  intro: {
    group: 'Top',
    en: 'Your friend buys their first challenge with your link. You get {my_reward}, your friend gets {friend_reward}.',
    es: 'Tu amigo compra su primer challenge con tu enlace. Tú recibes {my_reward} y tu amigo recibe {friend_reward}.',
  },
  link_label: { group: 'Link and code', en: 'Your link', es: 'Tu enlace' },
  code_label: { group: 'Link and code', en: 'Your code', es: 'Tu código' },
  code_help: {
    group: 'Link and code',
    en: 'Your friend can also type this code at checkout.',
    es: 'Tu amigo también puede escribir este código al pagar.',
  },
  code_welcome: {
    group: 'Link and code',
    en: 'With it your friend gets {percent}% off right away.',
    es: 'Con él, tu amigo recibe un {percent}\u00a0% de descuento al momento.',
  },
  copy: { group: 'Link and code', en: 'Copy', es: 'Copiar' },
  copied: { group: 'Link and code', en: 'Copied', es: 'Copiado' },
  share_label: { group: 'Sharing', en: 'Share', es: 'Compartir' },
  share_message: {
    group: 'Sharing',
    en: 'I trade with Funded Beyond. Get {friend_reward} when you buy your first challenge with my link: {link}',
    es: 'Opero con Funded Beyond. Recibe {friend_reward} al comprar tu primer challenge con mi enlace: {link}',
  },
  share_email: { group: 'Sharing', en: 'Email', es: 'Correo' },
  steps_title: { group: 'How it works', en: 'How it works', es: 'Cómo funciona' },
  step_1: {
    group: 'How it works',
    en: 'Send your link to a friend who has no account yet.',
    es: 'Envía tu enlace a un amigo que aún no tenga cuenta.',
  },
  step_2: {
    group: 'How it works',
    en: 'Your friend signs up and buys a challenge.',
    es: 'Tu amigo se registra y compra un challenge.',
  },
  step_3: {
    group: 'How it works',
    en: 'After {days} days without a refund, you both get your reward.',
    es: 'Tras {days} días sin reembolso, los dos recibís vuestra recompensa.',
  },
  offer_title: { group: 'Rewards per product', en: 'What you both get', es: 'Lo que recibís los dos' },
  offer_product: { group: 'Rewards per product', en: 'Your friend buys', es: 'Tu amigo compra' },
  offer_mine: { group: 'Rewards per product', en: 'You get', es: 'Tú recibes' },
  offer_friend: { group: 'Rewards per product', en: 'Your friend gets', es: 'Tu amigo recibe' },
  offer_every: { group: 'Rewards per product', en: 'Any challenge', es: 'Cualquier challenge' },
  offer_others: { group: 'Rewards per product', en: 'Any other challenge', es: 'Cualquier otro challenge' },
  offer_none: { group: 'Rewards per product', en: 'nothing', es: 'nada' },
  reward_discount: {
    group: 'Names of the rewards',
    en: '{percent}% off the next challenge',
    es: 'un {percent}\u00a0% de descuento en el próximo challenge',
  },
  reward_credit: {
    group: 'Names of the rewards',
    en: '{amount} challenge credit',
    es: '{amount} de crédito para challenges',
  },
  reward_cash: { group: 'Names of the rewards', en: '{amount} in cash', es: '{amount} en efectivo' },
  reward_up_to: { group: 'Names of the rewards', en: 'up to {reward}', es: 'hasta {reward}' },
  totals_friends: { group: 'Numbers', en: 'Friends joined', es: 'Amigos registrados' },
  totals_bought: { group: 'Numbers', en: 'Friends who bought', es: 'Amigos que compraron' },
  totals_waiting: { group: 'Numbers', en: 'Rewards on the way', es: 'Recompensas en camino' },
  totals_given: { group: 'Numbers', en: 'Rewards received', es: 'Recompensas recibidas' },
  friends_title: { group: 'Friends', en: 'Your friends', es: 'Tus amigos' },
  friends_empty: {
    group: 'Friends',
    en: 'Nobody has joined with your link yet.',
    es: 'Nadie se ha registrado todavía con tu enlace.',
  },
  friend_name: { group: 'Friends', en: 'Friend {n}', es: 'Amigo {n}' },
  friend_joined: { group: 'Friends', en: 'Joined {date}', es: 'Se registró el {date}' },
  friend_state_joined: { group: 'Friends', en: 'No purchase yet', es: 'Sin compra todavía' },
  friend_state_bought: { group: 'Friends', en: 'Bought a challenge', es: 'Compró un challenge' },
  friend_state_refunded: { group: 'Friends', en: 'Purchase refunded', es: 'Compra reembolsada' },
  rewards_title: { group: 'Rewards', en: 'Your rewards', es: 'Tus recompensas' },
  rewards_empty: {
    group: 'Rewards',
    en: 'Your rewards show here once a friend buys.',
    es: 'Tus recompensas aparecerán aquí cuando un amigo compre.',
  },
  reward_for_friend: { group: 'Rewards', en: 'For Friend {n}', es: 'Por el amigo {n}' },
  reward_as_friend: { group: 'Rewards', en: 'For joining as a friend', es: 'Por unirte como amigo' },
  reward_waiting: { group: 'Rewards', en: 'Ready on {date}', es: 'Disponible el {date}' },
  reward_checking: { group: 'Rewards', en: 'Being checked', es: 'En revisión' },
  reward_given: { group: 'Rewards', en: 'Received', es: 'Recibida' },
  reward_taken_back: {
    group: 'Rewards',
    en: 'Taken back: the purchase was refunded',
    es: 'Retirada: la compra se reembolsó',
  },
  reward_rejected: { group: 'Rewards', en: 'Not given', es: 'No concedida' },
  reward_code: { group: 'Rewards', en: 'Your code: {code}', es: 'Tu código: {code}' },
  reward_code_until: { group: 'Rewards', en: 'Use it until {date}', es: 'Úsalo hasta el {date}' },
  reward_code_used: { group: 'Rewards', en: 'Used', es: 'Usado' },
  terms: {
    group: 'Small print',
    en: 'A friend counts once, on their first purchase, when they had no account before. Inviting yourself does not count. A refund takes the reward back.',
    es: 'Un amigo cuenta una vez, en su primera compra, si no tenía cuenta antes. Invitarte a ti mismo no cuenta. Un reembolso retira la recompensa.',
  },
  not_yet: {
    group: 'Messages',
    en: 'You can invite friends after your first challenge.',
    es: 'Podrás invitar a amigos después de tu primer challenge.',
  },
  not_available: {
    group: 'Messages',
    en: 'Inviting friends is not available for your account.',
    es: 'Invitar a amigos no está disponible para tu cuenta.',
  },
  off: {
    group: 'Messages',
    en: 'Inviting friends is closed at the moment.',
    es: 'Invitar a amigos está cerrado en este momento.',
  },
  expired: {
    group: 'Messages',
    en: 'This page was open for a while. Reload it to go on.',
    es: 'Esta página llevaba abierta un rato. Recárgala para continuar.',
  },
} as const satisfies Record<string, { group: string; en: string; es: string }>;
export type FriendTextKey = keyof typeof FRIEND_TEXTS;
export const FRIEND_TEXT_KEYS = Object.keys(FRIEND_TEXTS) as FriendTextKey[];
export const MAX_FRIEND_TEXT = 500;
/** A language without its own example shows the English one. */
const EXAMPLE_LANGUAGES = ['en', 'es'] as const;
/** A language tag Intl understands, e.g. "es" */
export const isFriendLanguage = (v: string) => /^[a-z]{2}$/.test(v);

export const exampleText = (key: FriendTextKey, language: string): string =>
  (EXAMPLE_LANGUAGES as readonly string[]).includes(language)
    ? FRIEND_TEXTS[key][language as (typeof EXAMPLE_LANGUAGES)[number]]
    : FRIEND_TEXTS[key].en;

export const FRIEND_PARTS = {
  intro: 'Title and introduction',
  link: 'The trader’s link',
  code: 'The trader’s code',
  share: 'Buttons to share',
  steps: 'How it works',
  offer: 'What each product gives',
  totals: 'Numbers',
  friends: 'List of friends',
  rewards: 'List of rewards',
  terms: 'Small print',
} as const;
export type FriendPart = keyof typeof FRIEND_PARTS;
export const FRIEND_PART_KEYS = Object.keys(FRIEND_PARTS) as FriendPart[];

export const SHARE_BUTTONS = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  x: 'X',
  facebook: 'Facebook',
  email: 'Email',
} as const;
export type ShareButton = keyof typeof SHARE_BUTTONS;
export const SHARE_BUTTON_KEYS = Object.keys(SHARE_BUTTONS) as ShareButton[];

export interface FriendLook {
  accent: string;
  background: string;
  card: string;
  text: string;
  /** Pixels */
  corners: number;
  /** A CSS font list */
  font: string;
  /** In the order they are shown */
  parts: { key: FriendPart; on: boolean }[];
  share: ShareButton[];
  /** Language → key → text; what is missing shows the example, or the English text */
  texts: Record<string, Partial<Record<FriendTextKey, string>>>;
}

export const DEFAULT_FRIEND_LOOK: FriendLook = {
  accent: '#1B5CD6',
  background: '#FFFFFF',
  card: '#F5F7FA',
  text: '#16202E',
  corners: 10,
  font: 'Inter, system-ui, sans-serif',
  parts: FRIEND_PART_KEYS.map((key) => ({ key, on: true })),
  share: ['whatsapp', 'telegram', 'x', 'email'],
  texts: {},
};

export const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v);
export const isFontList = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9 ,'"-]{1,120}$/.test(v);

/** The stored look over the defaults. A part added later is shown after the others. */
export function friendLook(stored: unknown): FriendLook {
  const s = object(stored);
  const d = DEFAULT_FRIEND_LOOK;
  const colour = (k: 'accent' | 'background' | 'card' | 'text') => (isColour(s[k]) ? (s[k] as string) : d[k]);
  const rows = Array.isArray(s.parts) ? s.parts.map(object) : null;
  const known = (rows ?? []).filter((x) => (FRIEND_PART_KEYS as unknown[]).includes(x.key));
  const parts = [...new Map(known.map((x) => [x.key as FriendPart, x.on !== false]))].map(([key, on]) => ({
    key,
    on,
  }));
  const texts: FriendLook['texts'] = {};
  for (const [lang, row] of Object.entries(object(s.texts))) {
    const own = Object.entries(object(row)).filter(
      ([k, v]) => Object.hasOwn(FRIEND_TEXTS, k) && typeof v === 'string' && v.trim(),
    );
    if (own.length) texts[lang] = Object.fromEntries(own);
  }
  return {
    accent: colour('accent'),
    background: colour('background'),
    card: colour('card'),
    text: colour('text'),
    corners: inside(s.corners, 0, 40, d.corners),
    font: isFontList(s.font) ? s.font : d.font,
    parts: rows
      ? [
          ...parts,
          ...FRIEND_PART_KEYS.filter((k) => !parts.some((x) => x.key === k)).map((key) => ({
            key,
            on: false,
          })),
        ]
      : d.parts,
    share: Array.isArray(s.share)
      ? SHARE_BUTTON_KEYS.filter((k) => (s.share as unknown[]).includes(k))
      : d.share,
    texts,
  };
}

/**
 * A text in a language: staff's own words in it, else the example in that language, unless staff
 * wrote their own English text: then that one, so a translation never says something older.
 */
export function friendText(look: FriendLook, key: FriendTextKey, language: string): string {
  const own = look.texts[language]?.[key];
  if (own) return own;
  const english = look.texts.en?.[key];
  return language !== 'en' && english ? english : exampleText(key, language);
}

/** Fills {name}; a name without a value stays as it is, so a typing mistake shows. */
export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{([a-z_]+)\}/g, (all, k: string) => (Object.hasOwn(values, k) ? String(values[k]) : all));
