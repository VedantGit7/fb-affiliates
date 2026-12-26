/**
 * Lead distribution (LEAD-3): which advertiser a lead goes to, and why. No database here.
 *
 * An offer partners send leads to can route them by a **distribution**: a list of rules, each
 * pointing at an advertiser's lead offer, with the countries it takes, its calling hours, caps a
 * day and a month, a priority and a weight. For each lead the first priority with a rule that
 * may take it now wins; inside one priority the weights share the day's leads. When an advertiser
 * turns a lead down, or it cannot be sent there, the lead goes to the next rule. What happens when
 * nobody takes it is the distribution's setting.
 *
 * `planRoute` is the decision. The worker and the staff simulator both call it with the same
 * facts, so the simulator shows what the real decision does.
 *
 * Server and browser both use this file: nothing here needs Node.
 */
import { normaliseCountry } from './countries';
import { type LeadSchedule, nextOpen, scheduleProblem } from './leads';
import type { Texts } from './offers';

/** Marks a text partners read, so the portal translates it (the same as msg in @fb/i18n) */
const msg = <T extends string>(text: T): T => text;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

// ─── Settings ──────────────────────────────────────────────────────────

/** What happens to a lead no rule can take */
export const WHEN_NOBODY = ['wait', 'keep'] as const;
export type WhenNobody = (typeof WHEN_NOBODY)[number];
export const WHEN_NOBODY_LABELS: Record<WhenNobody, string> = {
  wait: 'Wait for a rule to open again (its hours, or a new day for a full daily cap), then keep it for staff',
  keep: 'Keep it for staff at once',
};
export const WAIT_HOURS = { min: 1, max: 720, default: 24 } as const;

/** Texts partners read about their lead; the brand edits them per distribution */
export const DISTRIBUTION_TEXTS = {
  no_route: msg('No advertiser takes leads from this country'),
  nobody: msg('No advertiser took this lead'),
} as const;
export type DistributionText = keyof typeof DISTRIBUTION_TEXTS;

export function distributionTextsProblem(v: unknown): string | null {
  if (!isObj(v)) return 'Give the texts partners read';
  for (const k of Object.keys(DISTRIBUTION_TEXTS) as DistributionText[]) {
    const t = v[k];
    if (t === undefined) continue;
    if (
      !isObj(t) ||
      Object.entries(t).some(([l, s]) => !/^[a-z]{2}$/.test(l) || typeof s !== 'string' || s.length > 300)
    )
      return 'Each text is at most 300 characters per language';
  }
  return null;
}

/** The brand's text, in the lead's language, else English, else ours */
export function distributionText(texts: unknown, key: DistributionText, language: string | null): string {
  const t = isObj(texts) && isObj(texts[key]) ? (texts[key] as Texts) : null;
  const lang = (language ?? 'en').slice(0, 2);
  return t?.[lang]?.trim() || t?.en?.trim() || DISTRIBUTION_TEXTS[key];
}

// ─── Rules ─────────────────────────────────────────────────────────────

export interface RouteRule {
  id: string;
  /** The advertiser's lead offer the lead is sent with (its address, mapping and retries) */
  targetOfferId: string;
  /** 1 goes first */
  priority: number;
  /** Shares the leads among rules of one priority */
  weight: number;
  /** Empty: every country */
  countries: string[];
  /** Null: the target offer's calling hours */
  schedule: LeadSchedule | null;
  dailyCap: number | null;
  monthlyCap: number | null;
  active: boolean;
  /** The order staff listed them in; breaks ties */
  position: number;
}

export const MAX_ROUTES = 50;
export const MAX_WEIGHT = 1000;

export interface RouteInput {
  targetOfferId: string;
  priority: number;
  weight: number;
  countries: string[];
  schedule: unknown;
  dailyCap: number | null;
  monthlyCap: number | null;
  active: boolean;
}

export function routesProblem(list: unknown): string | null {
  if (!Array.isArray(list)) return 'Give the rules';
  if (list.length > MAX_ROUTES) return `At most ${MAX_ROUTES} rules`;
  for (const [i, r] of list.entries()) {
    const n = `Rule ${i + 1}`;
    if (!isObj(r) || typeof r.targetOfferId !== 'string' || !r.targetOfferId)
      return `${n}: choose the offer it sends to`;
    if (!Number.isInteger(r.priority) || (r.priority as number) < 1 || (r.priority as number) > 100)
      return `${n}: the priority is 1 to 100`;
    if (!Number.isInteger(r.weight) || (r.weight as number) < 1 || (r.weight as number) > MAX_WEIGHT)
      return `${n}: the weight is 1 to ${MAX_WEIGHT}`;
    if (!Array.isArray(r.countries) || r.countries.some((c) => typeof c !== 'string' || !normaliseCountry(c)))
      return `${n}: a country is not known`;
    if (r.schedule !== null && r.schedule !== undefined) {
      const p = scheduleProblem(r.schedule);
      if (p) return `${n}: ${p}`;
    }
    for (const k of ['dailyCap', 'monthlyCap'] as const) {
      const v = r[k];
      if (
        v !== null &&
        v !== undefined &&
        (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 1_000_000)
      )
        return `${n}: a cap is a whole number, or empty for none`;
    }
    if (typeof r.active !== 'boolean') return `${n}: say whether it is on`;
  }
  return null;
}

// ─── The decision ──────────────────────────────────────────────────────

/** Why a rule took a lead or not (staff read these) */
export const ROUTE_VERDICTS = {
  chosen: 'Chosen',
  paused: 'Turned off',
  target_closed:
    'The offer it sends to does not take leads now (off, paused, no address, or its advertiser may not send results)',
  tried: 'Already tried for this lead (turned down or could not be sent)',
  country: 'Does not take this country',
  cap_day: 'Its cap for today is full',
  cap_month: 'Its cap for this month is full',
  closed: 'Outside its calling hours',
  waits_turn: 'Same priority: another rule is behind on its share of today’s leads',
  lower_priority: 'A rule with a higher priority takes it',
} as const;
export type RouteVerdict = keyof typeof ROUTE_VERDICTS;

/** What is known about a rule at the moment of the decision */
export interface RouteFacts {
  rule: RouteRule;
  /** The target offer is active, takes and forwards leads, has an address, and its advertiser may send results */
  targetReady: boolean;
  targetSchedule: LeadSchedule;
  /** Leads this rule was chosen for today, any outcome: shares the weights */
  chosenToday: number;
  /** Leads it holds today and this month (being sent, sent, or being checked): the caps */
  heldToday: number;
  heldMonth: number;
}

export interface PlanInput {
  routes: RouteFacts[];
  country: string | null;
  now: Date;
  /** Rules this lead was already sent to and that did not take it */
  tried: ReadonlySet<string>;
  /** When the brand's day and month end (caps open again) */
  dayEndsAt: Date;
  monthEndsAt: Date;
}

export interface Verdict {
  routeId: string;
  targetOfferId: string;
  verdict: RouteVerdict;
  /** For closed rules and full caps: when it may take leads again */
  opensAt?: Date;
}

export interface Plan {
  chosen: Verdict | null;
  /** Every rule, in the order they are looked at */
  verdicts: Verdict[];
  /** The first moment a rule now closed or full may take this lead; null if none ever will */
  nextOpening: Date | null;
}

export const ruleOrder = (a: RouteRule, b: RouteRule) => a.priority - b.priority || a.position - b.position;

/** The decision: the same for the worker and the simulator */
export function planRoute(input: PlanInput): Plan {
  const now = input.now;
  const country = input.country ? input.country.toUpperCase() : null;
  const sorted = [...input.routes].sort((a, b) => ruleOrder(a.rule, b.rule));
  const verdicts: Verdict[] = [];
  const open: RouteFacts[] = [];
  let nextOpening: Date | null = null;
  const later = (d: Date) => {
    if (!nextOpening || d < nextOpening) nextOpening = d;
  };
  for (const f of sorted) {
    const r = f.rule;
    const base = { routeId: r.id, targetOfferId: r.targetOfferId };
    if (!r.active) verdicts.push({ ...base, verdict: 'paused' });
    else if (!f.targetReady) verdicts.push({ ...base, verdict: 'target_closed' });
    else if (input.tried.has(r.id)) verdicts.push({ ...base, verdict: 'tried' });
    else if (r.countries.length && (!country || !r.countries.includes(country)))
      verdicts.push({ ...base, verdict: 'country' });
    else if (r.monthlyCap != null && f.heldMonth >= r.monthlyCap) {
      verdicts.push({ ...base, verdict: 'cap_month', opensAt: input.monthEndsAt });
      later(input.monthEndsAt);
    } else if (r.dailyCap != null && f.heldToday >= r.dailyCap) {
      verdicts.push({ ...base, verdict: 'cap_day', opensAt: input.dayEndsAt });
      later(input.dayEndsAt);
    } else {
      const at = nextOpen(r.schedule ?? f.targetSchedule, now);
      if (at.getTime() > now.getTime()) {
        verdicts.push({ ...base, verdict: 'closed', opensAt: at });
        later(at);
      } else {
        verdicts.push({ ...base, verdict: 'chosen' }); // settled below
        open.push(f);
      }
    }
  }
  if (!open.length) return { chosen: null, verdicts, nextOpening };
  const top = Math.min(...open.map((f) => f.rule.priority));
  // Inside the top priority: the rule furthest behind its share of today's leads, by weight
  let pick: RouteFacts | null = null;
  for (const f of open) {
    if (f.rule.priority !== top) continue;
    if (!pick) {
      pick = f;
      continue;
    }
    const mine = (f.chosenToday + 1) * pick.rule.weight;
    const theirs = (pick.chosenToday + 1) * f.rule.weight;
    if (mine < theirs) pick = f;
  }
  const chosenId = pick?.rule.id;
  for (const v of verdicts) {
    if (v.verdict !== 'chosen' || v.routeId === chosenId) continue;
    const f = open.find((x) => x.rule.id === v.routeId);
    v.verdict = f && f.rule.priority === top ? 'waits_turn' : 'lower_priority';
  }
  return { chosen: verdicts.find((v) => v.routeId === chosenId) ?? null, verdicts, nextOpening };
}

/** Does any rule take leads from this country at all (on, sending to an offer that takes leads)? */
export function anyRouteFor(routes: RouteFacts[], country: string | null): boolean {
  const c = country?.toUpperCase() ?? null;
  return routes.some(
    (f) =>
      f.rule.active && f.targetReady && (!f.rule.countries.length || (!!c && f.rule.countries.includes(c))),
  );
}

/** Dates in a plan travel as ISO strings to the browser and into the routing log */
export function planToJson(p: Plan) {
  const v = (x: Verdict) => ({ ...x, ...(x.opensAt && { opensAt: x.opensAt.toISOString() }) });
  return {
    chosen: p.chosen ? v(p.chosen) : null,
    verdicts: p.verdicts.map(v),
    nextOpening: p.nextOpening?.toISOString() ?? null,
  };
}
export type PlanJson = ReturnType<typeof planToJson>;

// ─── Reports ───────────────────────────────────────────────────────────

export const LEAD_REPORT_GROUPS = ['partner', 'offer', 'advertiser'] as const;
export type LeadReportGroup = (typeof LEAD_REPORT_GROUPS)[number];

export interface LeadReportRow {
  key: string;
  name: string;
  received: number;
  accepted: number;
  refused: number;
  duplicates: number;
  sent: number;
  turnedDown: number;
  /** Turned down or not sendable at one advertiser, then sent on to the next */
  movedOn: number;
  unplaced: number;
  problems: number;
  sales: number;
}

/** Sales per lead sent there, in per cent with one decimal; null without leads sent */
export const conversion = (r: Pick<LeadReportRow, 'sales' | 'sent'>) =>
  r.sent ? Math.round((r.sales / r.sent) * 1000) / 10 : null;
