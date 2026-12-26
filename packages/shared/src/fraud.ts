/**
 * The fraud rule pack (SPEC FRD-2, FRD-3, FRD-4, BEY-10): the rules, their default weights and
 * settings, the review thresholds and hold days, and the small helpers the rules share. Pure
 * (no database, no Node APIs), so the admin screens can show the same catalogue. The checks
 * themselves run in @fb/engine (fraud.ts).
 *
 * Every rule can be switched off and given a weight (0–100 points). An event's risk score is the
 * sum of the points of the rules that fire on it, at most 100. A partner's score adds the
 * partner-level rules, half their events' average score and their rejected sales.
 */

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
export type TrustLevel = 'NEW' | 'STANDARD' | 'TRUSTED';
export const RISK_LEVELS: readonly RiskLevel[] = ['LOW', 'MEDIUM', 'HIGH'];
export const TRUST_LEVELS: readonly TrustLevel[] = ['NEW', 'STANDARD', 'TRUSTED'];

export interface RuleParam {
  key: string;
  label: string;
  min: number;
  max: number;
}

export interface FraudRuleDefinition {
  key: string;
  label: string;
  /** What fires it, in a sentence */
  help: string;
  /** "event": checked on each sale; "partner": about the partner's traffic as a whole */
  scope: 'event' | 'partner';
  weight: number;
  params: Record<string, number>;
  paramSpecs: RuleParam[];
  /** Staff can add their own email domains (the disposable-email rule) */
  domains?: true;
}

const p = (key: string, label: string, min: number, max: number): RuleParam => ({ key, label, min, max });

export const FRAUD_RULES = [
  {
    key: 'same_ip_as_partner',
    label: 'Same IP as the partner',
    help: 'The buyer’s click or purchase came from an IP the partner signed in from.',
    scope: 'event',
    weight: 40,
    params: { days: 90 },
    paramSpecs: [p('days', 'Partner sign-ins from the last (days)', 1, 365)],
  },
  {
    key: 'self_referral',
    label: 'Self-referral',
    help: 'The buyer’s email (ignoring dots and +tags), name or payment details match the partner’s.',
    scope: 'event',
    weight: 60,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'datacentre_ip',
    label: 'VPN, proxy or data-centre IP',
    help: 'The buyer used a VPN, proxy or data-centre IP, or much of the partner’s traffic comes from data centres.',
    scope: 'event',
    weight: 25,
    params: { percent: 30, minClicks: 50, days: 7 },
    paramSpecs: [
      p('percent', 'Partner’s data-centre clicks at least (%)', 1, 100),
      p('minClicks', 'Only with at least (clicks)', 1, 100_000),
      p('days', 'Over the last (days)', 1, 90),
    ],
  },
  {
    key: 'bot_traffic',
    label: 'Bots and known bad user agents',
    help: 'The buyer’s browser is a bot or script, or much of the partner’s traffic is bots.',
    scope: 'event',
    weight: 30,
    params: { percent: 30, minClicks: 50, days: 7 },
    paramSpecs: [
      p('percent', 'Partner’s bot clicks at least (%)', 1, 100),
      p('minClicks', 'Only with at least (clicks)', 1, 100_000),
      p('days', 'Over the last (days)', 1, 90),
    ],
  },
  {
    key: 'click_flooding',
    label: 'Click flooding',
    help: 'One IP clicked the partner’s links many times in a short while.',
    scope: 'event',
    weight: 20,
    params: { clicks: 20, hours: 24 },
    paramSpecs: [
      p('clicks', 'Clicks from one IP at least', 2, 100_000),
      p('hours', 'Within (hours)', 1, 720),
    ],
  },
  {
    key: 'fast_conversion',
    label: 'Click to sign-up or purchase too fast',
    help: 'The trader signed up or bought within seconds of the click (cookie stuffing).',
    scope: 'event',
    weight: 25,
    params: { seconds: 30 },
    paramSpecs: [p('seconds', 'Faster than (seconds)', 1, 3600)],
  },
  {
    key: 'many_signups_one_device',
    label: 'Many sign-ups from one IP or device',
    help: 'Several traders signed up or bought from the same IP or device.',
    scope: 'event',
    weight: 25,
    params: { traders: 3, days: 30 },
    paramSpecs: [
      p('traders', 'Traders on one IP or device at least', 2, 1000),
      p('days', 'Within (days)', 1, 365),
    ],
  },
  {
    key: 'country_mismatch',
    label: 'Country mismatch',
    help: 'The click, the sign-up and the payment came from different countries.',
    scope: 'event',
    weight: 15,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'disposable_email',
    label: 'Disposable email',
    help: 'The trader signed up with a throwaway email address.',
    scope: 'event',
    weight: 20,
    params: {},
    paramSpecs: [],
    domains: true,
  },
  {
    key: 'promo_code_leak',
    label: 'Promo code leak',
    help: 'The partner’s promo code was used from a country their links get no clicks from.',
    scope: 'event',
    weight: 15,
    params: { minClicks: 20, days: 90 },
    paramSpecs: [
      p('minClicks', 'Only with at least (clicks)', 1, 100_000),
      p('days', 'Clicks over the last (days)', 1, 365),
    ],
  },
  {
    key: 'refund_rate',
    label: 'High refund rate',
    help: 'Many of the partner’s sales were refunded.',
    scope: 'partner',
    weight: 20,
    params: { percent: 25, minSales: 10, days: 90 },
    paramSpecs: [
      p('percent', 'Refunds at least (% of sales)', 1, 100),
      p('minSales', 'Only with at least (sales)', 1, 100_000),
      p('days', 'Over the last (days)', 1, 365),
    ],
  },
  {
    key: 'chargeback_rate',
    label: 'High chargeback rate',
    help: 'Many of the partner’s sales ended in a chargeback.',
    scope: 'partner',
    weight: 30,
    params: { percent: 3, minSales: 10, days: 90 },
    paramSpecs: [
      p('percent', 'Chargebacks at least (% of sales)', 1, 100),
      p('minSales', 'Only with at least (sales)', 1, 100_000),
      p('days', 'Over the last (days)', 1, 365),
    ],
  },
  {
    key: 'shared_payout_details',
    label: 'Payout details shared between partners',
    help: 'Another partner has the same wallet, IBAN, account number or payout email.',
    scope: 'partner',
    weight: 35,
    params: {},
    paramSpecs: [],
  },
  {
    key: 'sales_spike',
    label: 'Sudden spike in sales',
    help: 'The partner made many more sales in a day than they usually do.',
    scope: 'partner',
    weight: 15,
    params: { multiple: 5, minSales: 5 },
    paramSpecs: [
      p('multiple', 'Times their daily average (last 30 days)', 2, 100),
      p('minSales', 'And at least (sales in 24 hours)', 1, 100_000),
    ],
  },
] as const satisfies readonly FraudRuleDefinition[];

export type FraudRuleKey = (typeof FRAUD_RULES)[number]['key'];
export const FRAUD_RULE_KEYS = FRAUD_RULES.map((r) => r.key) as FraudRuleKey[];

export function fraudRuleDefinition(key: string): FraudRuleDefinition | undefined {
  return (FRAUD_RULES as readonly FraudRuleDefinition[]).find((r) => r.key === key);
}

/** A rule as it runs: the defaults with the brand's changes on top. */
export interface FraudRuleConfig {
  key: FraudRuleKey;
  enabled: boolean;
  weight: number;
  params: Record<string, number>;
  domains: string[];
}

/** Merges stored changes (fraud_rules rows) over the defaults; bad values fall back. */
export function fraudRuleConfigs(
  rows: readonly { key: string; enabled: boolean; weight: number; params: unknown }[],
): FraudRuleConfig[] {
  return (FRAUD_RULES as readonly FraudRuleDefinition[]).map((def) => {
    const row = rows.find((r) => r.key === def.key);
    const stored = (row?.params && typeof row.params === 'object' ? row.params : {}) as Record<
      string,
      unknown
    >;
    const params: Record<string, number> = {};
    for (const spec of def.paramSpecs) {
      const v = stored[spec.key];
      params[spec.key] =
        typeof v === 'number' && Number.isFinite(v) && v >= spec.min && v <= spec.max
          ? v
          : def.params[spec.key];
    }
    const domains = Array.isArray(stored.domains)
      ? stored.domains
          .filter((d): d is string => typeof d === 'string')
          .map(normalizeDomain)
          .filter(Boolean)
      : [];
    return {
      key: def.key as FraudRuleKey,
      enabled: row ? row.enabled : true,
      weight: row ? clampInt(row.weight, 0, 100) : def.weight,
      params,
      domains,
    };
  });
}

// ─── Thresholds, bands and holds ─────────────────────────────────────

export interface FraudSettings {
  /** An event scoring at least this goes to review, by the partner's trust level */
  thresholds: Record<TrustLevel, number>;
  /** Every sale of a HIGH-risk partner goes to review, whatever its score */
  reviewAllHighRisk: boolean;
  /** Partner score at which the risk level becomes MEDIUM, and HIGH */
  bands: { medium: number; high: number };
  /** Days added to the commission hold (negative takes days off, never below 0) */
  extraHoldDays: { MEDIUM: number; HIGH: number; NEW: number; TRUSTED: number };
  /** Payments to HIGH-risk partners go on hold instead of being approved */
  holdHighRiskPayments: boolean;
}

export const DEFAULT_FRAUD_SETTINGS: FraudSettings = {
  thresholds: { NEW: 40, STANDARD: 50, TRUSTED: 80 },
  reviewAllHighRisk: true,
  bands: { medium: 30, high: 60 },
  extraHoldDays: { MEDIUM: 7, HIGH: 30, NEW: 7, TRUSTED: 0 },
  holdHighRiskPayments: true,
};

/** The stored brand settings over the defaults; bad values fall back. */
export function fraudSettings(raw: unknown): FraudSettings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | unknown>;
  const d = DEFAULT_FRAUD_SETTINGS;
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : fallback;
  const t = obj(s.thresholds);
  const b = obj(s.bands);
  const h = obj(s.extraHoldDays);
  const medium = num(b.medium, d.bands.medium, 1, 100);
  const high = num(b.high, d.bands.high, 1, 100);
  return {
    thresholds: {
      NEW: num(t.NEW, d.thresholds.NEW, 1, 101),
      STANDARD: num(t.STANDARD, d.thresholds.STANDARD, 1, 101),
      TRUSTED: num(t.TRUSTED, d.thresholds.TRUSTED, 1, 101),
    },
    reviewAllHighRisk: typeof s.reviewAllHighRisk === 'boolean' ? s.reviewAllHighRisk : d.reviewAllHighRisk,
    bands: medium < high ? { medium, high } : d.bands,
    extraHoldDays: {
      MEDIUM: num(h.MEDIUM, d.extraHoldDays.MEDIUM, 0, 365),
      HIGH: num(h.HIGH, d.extraHoldDays.HIGH, 0, 365),
      NEW: num(h.NEW, d.extraHoldDays.NEW, -365, 365),
      TRUSTED: num(h.TRUSTED, d.extraHoldDays.TRUSTED, -365, 365),
    },
    holdHighRiskPayments:
      typeof s.holdHighRiskPayments === 'boolean' ? s.holdHighRiskPayments : d.holdHighRiskPayments,
  };
}

export function riskLevelFor(score: number, settings: FraudSettings): RiskLevel {
  if (score >= settings.bands.high) return 'HIGH';
  if (score >= settings.bands.medium) return 'MEDIUM';
  return 'LOW';
}

/** Hold days for a partner: the plan's (or brand's) days, plus their risk and trust days. */
export function holdDaysFor(
  baseDays: number,
  partner: { riskLevel: RiskLevel; trustLevel: TrustLevel },
  settings: FraudSettings,
): number {
  const h = settings.extraHoldDays;
  const risk = partner.riskLevel === 'HIGH' ? h.HIGH : partner.riskLevel === 'MEDIUM' ? h.MEDIUM : 0;
  const trust = partner.trustLevel === 'NEW' ? h.NEW : partner.trustLevel === 'TRUSTED' ? h.TRUSTED : 0;
  return Math.max(0, baseDays + risk + trust);
}

export const RISK_LEVEL_LABELS: Record<RiskLevel, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High' };
export const TRUST_LEVEL_LABELS: Record<TrustLevel, string> = {
  NEW: 'New',
  STANDARD: 'Standard',
  TRUSTED: 'Trusted',
};

/** One fired rule, as stored on events, reviews and partners. */
export interface RiskReason {
  key: string;
  label: string;
  points: number;
  detail: string;
}

// ─── Helpers the rules share ─────────────────────────────────────────

function clampInt(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(Number.isFinite(v) ? v : min)));
}

export function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1) return null;
  const d = normalizeDomain(email.slice(at + 1));
  return d.includes('.') ? d : null;
}

const DOTS_IGNORED = new Set(['gmail.com', 'googlemail.com']);

/**
 * One form for an email and its aliases: lower-cased, "+tag" removed, and for Gmail the dots in
 * the name removed (john.doe+x@gmail.com and johndoe@gmail.com are the same inbox).
 */
export function canonicalEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at).split('+')[0];
  let domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (DOTS_IGNORED.has(domain)) local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** A person's name for comparing: lower case, letters and digits only, words sorted. */
export function canonicalName(name: string): string | null {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .sort();
  return words.length >= 2 ? words.join(' ') : null;
}

/** Payment details for comparing: lower case, no spaces, dashes or dots between groups. */
export function canonicalPaymentDetail(value: string): string | null {
  const v = value.trim().toLowerCase().replace(/[\s-]/g, '');
  return v.length >= 4 ? v : null;
}

/** The payout fields that identify where money goes (wallet, IBAN, account, payout email). */
export const PAYOUT_IDENTITY_FIELDS = ['address', 'iban', 'accountNumber', 'email', 'traderEmail'] as const;

// Crawlers, link previews, monitoring, scripted HTTP clients and automated browsers (TRK-8)
const BOT_UA =
  /(?<!cu)bot\b|bot[/-]|crawl|spider|slurp|facebookexternalhit|facebookcatalog|embedly|link ?preview|whatsapp|skypeuripreview|headless|phantomjs|puppeteer|selenium|webdriver|python-|curl\/|wget|httpclient|okhttp|go-http-client|java\/|libwww|axios|node-fetch|undici|scrapy|ahrefs|semrush|mj12|petalbot|bytespider|gptbot|claudebot|ccbot|lighthouse|pingdom|uptime|monitor/i;

/** Why a user agent is not a person's browser, or null. */
export function botUserAgent(userAgent: string): string | null {
  const ua = userAgent.trim();
  if (!ua) return 'no user agent';
  const m = ua.match(BOT_UA);
  return m ? `bot user agent (${m[0].toLowerCase()})` : null;
}

/**
 * Throwaway email services. Our own list of well-known ones; staff add more on the rule. Checked
 * against the domain and its parent domains.
 */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  '33mail.com',
  'anonbox.net',
  'burnermail.io',
  'byom.de',
  'discard.email',
  'discardmail.com',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'fakeinbox.com',
  'fakemail.net',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'inboxkitten.com',
  'incognitomail.org',
  'jetable.org',
  'mail-temp.com',
  'mailcatch.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mailpoof.com',
  'mintemail.com',
  'mohmal.com',
  'moakt.com',
  'mytemp.email',
  'nada.email',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'spambox.us',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.dev',
  'tempmail.net',
  'tempmailo.com',
  'tempr.email',
  'throwawaymail.com',
  'tmail.ws',
  'tmpmail.net',
  'tmpmail.org',
  'trash-mail.com',
  'trashmail.com',
  'trashmail.de',
  'trashmail.net',
  'wegwerfmail.de',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

export function isDisposableDomain(domain: string, extra: readonly string[] = []): boolean {
  const d = normalizeDomain(domain);
  const parts = d.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join('.');
    if (DISPOSABLE_EMAIL_DOMAINS.has(candidate) || extra.includes(candidate)) return true;
  }
  return false;
}
