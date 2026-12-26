/**
 * The learned fraud score (BEY-11): a small model of our own, trained on the sales staff
 * confirmed as fraud (rejected) or cleared (approved), running on our server. It adds to the rule
 * score and never replaces it or rejects a sale by itself: when staff switch it on it adds points
 * and can send a sale to review; until then it only watches.
 *
 * The model is logistic regression on the signals staff choose, each scaled to its mean and
 * spread in the training cases, trained by plain gradient descent: deterministic (the same cases
 * give the same model), small enough to store as JSON and explainable (each signal's share of a
 * score is its weight times how far the sale is from the usual case, which becomes a reason in
 * words). This file has no database and no Node-only code.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// ─── Signals ──────────────────────────────────────────────────────────

/** What is known about a sale, before it is turned into the model's inputs; null: not known */
export interface SignalFacts {
  /** The rules of the pack that fired (keys), without the learned score itself */
  rules: string[];
  /** Net amount in the base currency, in cents */
  amountCents: number | null;
  /** Minutes from the click to the sale; null when there was no click */
  clickMinutes: number | null;
  /** Minutes from the trader's sign-up to the sale */
  signupMinutes: number | null;
  firstPurchase: boolean | null;
  /** The click's country and the trader's differ (both known) */
  countryMismatch: boolean | null;
  /** Days since the partner's account was made */
  partnerDays: number | null;
  /** Share (0–1) of the partner's sales decided before this one that staff rejected; null: none */
  partnerRejectedShare: number | null;
  /** The trader's sales before this one */
  traderSales: number | null;
}

export const SIGNALS = {
  rules: { label: 'Which rules fired', help: 'One input per rule of the pack' },
  amount: { label: 'The sale’s amount', help: 'In the base currency' },
  click_to_sale: { label: 'Time from the click to the sale', help: '' },
  no_click: {
    label: 'No click before the sale',
    help: 'Came by a code or was tied to the partner another way',
  },
  signup_to_sale: { label: 'Time from the trader’s sign-up to the sale', help: '' },
  first_purchase: { label: 'The trader’s first purchase', help: '' },
  country_mismatch: { label: 'The click’s country is not the trader’s', help: '' },
  partner_age: { label: 'How long the partner has been with you', help: '' },
  partner_rejected: { label: 'Share of the partner’s earlier sales staff rejected', help: '' },
  trader_sales: { label: 'The trader’s earlier sales', help: '' },
} as const;
export type Signal = keyof typeof SIGNALS;
export const SIGNAL_KEYS = Object.keys(SIGNALS) as Signal[];

const log1 = (n: number) => Math.log1p(Math.max(0, n));

/**
 * The model's inputs for a sale: a number per input, null where the fact is not known (the
 * usual value is used for it, so it neither raises nor lowers the score).
 */
export function inputsOf(f: SignalFacts, signals: readonly string[], ruleKeys: readonly string[]) {
  const x: Record<string, number | null> = {};
  const on = (s: Signal) => signals.includes(s);
  const b = (v: boolean | null) => (v === null ? null : v ? 1 : 0);
  if (on('rules')) for (const k of ruleKeys) x[`rule:${k}`] = f.rules.includes(k) ? 1 : 0;
  if (on('amount')) x.amount = f.amountCents === null ? null : log1(f.amountCents / 100);
  if (on('click_to_sale')) x.click_to_sale = f.clickMinutes === null ? null : log1(f.clickMinutes);
  if (on('no_click')) x.no_click = f.clickMinutes === null ? 1 : 0;
  if (on('signup_to_sale')) x.signup_to_sale = f.signupMinutes === null ? null : log1(f.signupMinutes);
  if (on('first_purchase')) x.first_purchase = b(f.firstPurchase);
  if (on('country_mismatch')) x.country_mismatch = b(f.countryMismatch);
  if (on('partner_age')) x.partner_age = f.partnerDays === null ? null : log1(f.partnerDays);
  if (on('partner_rejected')) x.partner_rejected = f.partnerRejectedShare;
  if (on('trader_sales')) x.trader_sales = f.traderSales === null ? null : log1(f.traderSales);
  return x;
}

// ─── The model ────────────────────────────────────────────────────────

export interface Model {
  inputs: string[];
  means: number[];
  spreads: number[];
  weights: number[];
  bias: number;
}

export interface Case {
  id: string;
  x: Record<string, number | null>;
  /** 1: staff confirmed it as fraud (rejected); 0: cleared (approved) */
  y: 0 | 1;
}

/** Every fifth case by its ID is kept out of training, to measure the model on cases it never saw */
export function heldOut(id: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 5 === 0;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

/**
 * Trains on the cases: inputs scaled to mean 0 and spread 1 (unknown values count as the mean),
 * both kinds weighted equally however many there are of each, a little shrinkage so a rare input
 * cannot take over, and a fixed number of steps.
 */
export function train(cases: Case[], opts: { steps?: number; rate?: number; shrink?: number } = {}): Model {
  const steps = opts.steps ?? 600;
  const rate = opts.rate ?? 0.3;
  const shrink = opts.shrink ?? 0.01;
  const inputs = [...new Set(cases.flatMap((c) => Object.keys(c.x)))].sort();
  const means = inputs.map((k) => {
    const v = cases.map((c) => c.x[k]).filter((n): n is number => typeof n === 'number');
    return v.length ? v.reduce((s, n) => s + n, 0) / v.length : 0;
  });
  const spreads = inputs.map((k, i) => {
    const v = cases.map((c) => c.x[k]).filter((n): n is number => typeof n === 'number');
    const m = means[i] as number;
    const sd = v.length ? Math.sqrt(v.reduce((s, n) => s + (n - m) ** 2, 0) / v.length) : 0;
    return sd > 1e-9 ? sd : 1;
  });
  const rows = cases.map((c) =>
    inputs.map((k, i) => scaled(c.x[k], means[i] as number, spreads[i] as number)),
  );
  const ys = cases.map((c) => c.y);
  const pos = ys.filter((y) => y === 1).length;
  const neg = ys.length - pos;
  const weightOf = (y: number) =>
    y === 1 ? ys.length / (2 * Math.max(1, pos)) : ys.length / (2 * Math.max(1, neg));
  const w = inputs.map(() => 0);
  let bias = 0;
  const n = Math.max(1, rows.length);
  for (let step = 0; step < steps; step++) {
    const grad = inputs.map(() => 0);
    let gb = 0;
    rows.forEach((r, j) => {
      const y = ys[j] as number;
      const p = sigmoid(bias + r.reduce((s, v, i) => s + v * (w[i] as number), 0));
      const e = (p - y) * weightOf(y);
      gb += e;
      r.forEach((v, i) => {
        grad[i] = (grad[i] as number) + e * v;
      });
    });
    bias -= (rate * gb) / n;
    for (let i = 0; i < w.length; i++)
      w[i] = (w[i] as number) - rate * ((grad[i] as number) / n + shrink * (w[i] as number));
  }
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  return {
    inputs,
    means: means.map(round),
    spreads: spreads.map(round),
    weights: w.map(round),
    bias: round(bias),
  };
}

const scaled = (v: number | null | undefined, mean: number, spread: number) =>
  typeof v === 'number' && Number.isFinite(v) ? (v - mean) / spread : 0;

/** Each input's share of the score: its weight times how far the sale is from the usual case */
function shares(m: Model, x: Record<string, number | null>) {
  return m.inputs.map((k, i) => ({
    input: k,
    share: (m.weights[i] as number) * scaled(x[k], m.means[i] as number, m.spreads[i] as number),
  }));
}

/** The score, 0–100: how likely staff would confirm the sale as fraud, as the model sees it */
export function scoreOf(m: Model, x: Record<string, number | null>): number {
  const z = m.bias + shares(m, x).reduce((s, c) => s + c.share, 0);
  return Math.round(sigmoid(z) * 100);
}

export function readModel(raw: unknown): Model | null {
  if (!isObj(raw)) return null;
  const { inputs, means, spreads, weights, bias } = raw as Record<string, unknown>;
  const nums = (a: unknown) => Array.isArray(a) && a.every((n) => typeof n === 'number');
  if (!Array.isArray(inputs) || !nums(means) || !nums(spreads) || !nums(weights) || typeof bias !== 'number')
    return null;
  const len = inputs.length;
  if ([means, spreads, weights].some((a) => (a as number[]).length !== len)) return null;
  return raw as unknown as Model;
}

// ─── Reasons in words ─────────────────────────────────────────────────

export interface LearnedReason {
  input: string;
  /** Raises or lowers the score */
  raises: boolean;
  text: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function duration(minutes: number): string {
  if (minutes < 120) return plural(Math.round(minutes), 'minute');
  if (minutes < 2 * 1440) return plural(Math.round(minutes / 60), 'hour');
  return plural(Math.round(minutes / 1440), 'day');
}

/** What an input says about this sale, in words */
export function factText(input: string, f: SignalFacts, ruleLabel: (key: string) => string): string {
  if (input.startsWith('rule:')) {
    const key = input.slice(5);
    return f.rules.includes(key)
      ? `The rule “${ruleLabel(key)}” fired`
      : `The rule “${ruleLabel(key)}” did not fire`;
  }
  switch (input) {
    case 'amount':
      return f.amountCents === null
        ? 'The amount is not known'
        : `A sale of ${(f.amountCents / 100).toFixed(2)} in the base currency`;
    case 'click_to_sale':
      return f.clickMinutes === null ? 'No click' : `Bought ${duration(f.clickMinutes)} after the click`;
    case 'no_click':
      return f.clickMinutes === null ? 'No click before the sale' : 'Came through a click';
    case 'signup_to_sale':
      return f.signupMinutes === null
        ? 'The sign-up time is not known'
        : `Bought ${duration(f.signupMinutes)} after signing up`;
    case 'first_purchase':
      return f.firstPurchase ? 'The trader’s first purchase' : 'Not the trader’s first purchase';
    case 'country_mismatch':
      return f.countryMismatch
        ? 'The click came from another country than the trader’s'
        : 'The click and the trader are in the same country';
    case 'partner_age':
      return f.partnerDays === null
        ? 'The partner’s age is not known'
        : `The partner joined ${plural(Math.round(f.partnerDays), 'day')} before`;
    case 'partner_rejected':
      return f.partnerRejectedShare === null
        ? 'No earlier sale of this partner was decided'
        : `${Math.round(f.partnerRejectedShare * 100)}% of this partner’s earlier decided sales were rejected`;
    case 'trader_sales':
      return f.traderSales === null
        ? 'The trader’s earlier sales are not known'
        : `The trader had ${plural(f.traderSales, 'earlier sale')}`;
    default:
      return input;
  }
}

/** The inputs that moved this score most, in words, largest first */
export function reasonsFor(
  m: Model,
  x: Record<string, number | null>,
  f: SignalFacts,
  ruleLabel: (key: string) => string,
  most = 3,
): LearnedReason[] {
  return shares(m, x)
    .filter((c) => Math.abs(c.share) >= 0.05)
    .sort((a, b) => Math.abs(b.share) - Math.abs(a.share))
    .slice(0, most)
    .map((c) => ({ input: c.input, raises: c.share > 0, text: factText(c.input, f, ruleLabel) }));
}

export const reasonsLine = (rs: LearnedReason[]) =>
  rs.length
    ? rs.map((r) => `${r.text} (${r.raises ? 'raises' : 'lowers'} it)`).join('; ')
    : 'Nothing stood out';

// ─── How good it is ───────────────────────────────────────────────────

/**
 * The share of (confirmed, cleared) pairs the scores put in the right order, ties counting half:
 * 1 is perfect, 0.5 is no better than chance. Null without cases of both kinds.
 */
export function rankScore(items: { score: number; y: 0 | 1 }[]): number | null {
  const pos = items.filter((i) => i.y === 1);
  const neg = items.filter((i) => i.y === 0);
  if (!pos.length || !neg.length) return null;
  let good = 0;
  for (const p of pos) for (const n of neg) good += p.score > n.score ? 1 : p.score === n.score ? 0.5 : 0;
  return Math.round((good / (pos.length * neg.length)) * 1000) / 1000;
}

// ─── Settings ─────────────────────────────────────────────────────────

export const LEARNED_MODES = ['off', 'watch', 'on'] as const;
export type LearnedMode = (typeof LEARNED_MODES)[number];

export interface LearnedSettings {
  mode: LearnedMode;
  /** Points a score of 100 adds to the rule score; less in proportion */
  maxPoints: number;
  /** From this learned score a sale goes to review (only when on) */
  reviewScore: number;
  /** Confirmed and cleared sales needed before it can be switched on */
  minConfirmed: number;
  minCleared: number;
  /** Trains on its own every so many days (0: only when staff ask) */
  trainEveryDays: number;
  signals: Signal[];
}

/** Our values are examples; staff change every one */
export const DEFAULT_LEARNED_SETTINGS: LearnedSettings = {
  mode: 'off',
  maxPoints: 20,
  reviewScore: 85,
  minConfirmed: 200,
  minCleared: 200,
  trainEveryDays: 7,
  signals: [...SIGNAL_KEYS],
};

/** Too few cases of a kind to train at all, whatever staff set for switching on */
export const MIN_TO_TRAIN = 10;

export const LEARNED_LIMITS = {
  maxPoints: [0, 100],
  reviewScore: [1, 100],
  minConfirmed: [MIN_TO_TRAIN, 100_000],
  minCleared: [MIN_TO_TRAIN, 100_000],
  trainEveryDays: [0, 365],
} as const;

const LABELS: Record<keyof typeof LEARNED_LIMITS, string> = {
  maxPoints: 'Points it adds at most',
  reviewScore: 'Review from learned score',
  minConfirmed: 'Confirmed sales needed',
  minCleared: 'Cleared sales needed',
  trainEveryDays: 'Train every (days)',
};

/** What is wrong with staff's settings (the mode is changed on its own), or null */
export function learnedSettingsProblem(v: unknown): string | null {
  if (!isObj(v)) return 'Give the settings';
  for (const [k, [min, max]] of Object.entries(LEARNED_LIMITS)) {
    const n = v[k];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max)
      return `${LABELS[k as keyof typeof LEARNED_LIMITS]}: a whole number from ${min} to ${max}`;
  }
  if (!Array.isArray(v.signals) || !v.signals.length) return 'Choose at least one signal';
  const bad = v.signals.find((s) => !(SIGNAL_KEYS as unknown[]).includes(s));
  if (bad !== undefined) return `There is no signal ${String(bad)}`;
  return null;
}

/** Stored settings, with the examples for whatever is missing */
export function learnedSettings(
  raw: Partial<Record<keyof LearnedSettings, unknown>> | null | undefined,
): LearnedSettings {
  const d = DEFAULT_LEARNED_SETTINGS;
  const int = (k: keyof typeof LEARNED_LIMITS) => {
    const n = raw?.[k];
    const [min, max] = LEARNED_LIMITS[k];
    return typeof n === 'number' && Number.isFinite(n) ? clamp(Math.round(n), min, max) : d[k];
  };
  const mode = (LEARNED_MODES as readonly unknown[]).includes(raw?.mode)
    ? (raw?.mode as LearnedMode)
    : d.mode;
  const signals = Array.isArray(raw?.signals)
    ? (raw.signals as unknown[]).filter((s): s is Signal => (SIGNAL_KEYS as unknown[]).includes(s))
    : d.signals;
  return {
    mode,
    maxPoints: int('maxPoints'),
    reviewScore: int('reviewScore'),
    minConfirmed: int('minConfirmed'),
    minCleared: int('minCleared'),
    trainEveryDays: int('trainEveryDays'),
    signals: signals.length ? signals : d.signals,
  };
}

/** Points the learned score adds to the rule score, when on */
export const pointsFor = (score: number, s: Pick<LearnedSettings, 'maxPoints'>) =>
  Math.round((clamp(score, 0, 100) / 100) * s.maxPoints);

export interface TrainedFacts {
  confirmed: number;
  cleared: number;
  /** On the cases kept out of training */
  modelRank: number | null;
  rulesRank: number | null;
}

/**
 * Why a model cannot be switched on, or an empty list: enough confirmed and cleared sales, and
 * on the cases it never saw it must put them in a better order than the rules alone.
 */
export function cannotSwitchOn(
  m: TrainedFacts,
  s: Pick<LearnedSettings, 'minConfirmed' | 'minCleared'>,
): string[] {
  const out: string[] = [];
  if (m.confirmed < s.minConfirmed)
    out.push(`It was trained on ${m.confirmed} confirmed sales; ${s.minConfirmed} are needed`);
  if (m.cleared < s.minCleared)
    out.push(`It was trained on ${m.cleared} cleared sales; ${s.minCleared} are needed`);
  if (m.modelRank === null || m.rulesRank === null)
    out.push('There were not enough held-back sales of both kinds to compare it with the rules');
  else if (m.modelRank <= m.rulesRank)
    out.push(
      `On sales it never saw it scored ${m.modelRank} against the rules’ ${m.rulesRank}; it must do better`,
    );
  return out;
}
