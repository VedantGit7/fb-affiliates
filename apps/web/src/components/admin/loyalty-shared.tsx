'use client';

/** What the loyalty screens share (SPEC GAM-1): the plan as the API sends it, and its wording. */
import type { LoyaltyCondition, LoyaltyConditions, LoyaltyRewards, LoyaltyRules } from '@fb/shared/loyalty';
import { useEffect, useState } from 'react';
import { type KpiOption, valueIn } from '@/components/admin/plan-rules';
import { Input } from '@/components/ui/input';

export interface Person {
  name: string | null;
  email?: string;
}
export interface PartnerRef {
  id: string;
  referralCode: string;
  name: string | null;
}
export interface PlanLevel {
  id: string;
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  colour: string;
  icon: string;
  archivedAt: string | null;
  partners: number;
}
export interface PlanVersion {
  id: string;
  version: number;
  effectiveFrom: string;
  note: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdBy: (Person & { id: string }) | null;
  createdAt: string;
  decidedBy: Person | null;
  decidedAt: string | null;
  rules: LoyaltyRules;
}
export interface LoyaltyPlan {
  id: string;
  name: string;
  names: Record<string, string>;
  description: string | null;
  descriptions: Record<string, string>;
  state: 'DRAFT' | 'WAITING' | 'SCHEDULED' | 'RUNNING' | 'ENDED';
  priority: number;
  notify: boolean;
  startsAt: string | null;
  endsAt: string | null;
  affiliates: PartnerRef[];
  excluded: PartnerRef[];
  partnerGroupIds: string[];
  countries: string[];
  levels: PlanLevel[];
  partners: number;
  rateCents: number;
  bonusCents: number;
  editing: PlanVersion | null;
  inForce: PlanVersion | null;
  planned: PlanVersion | null;
  waiting: PlanVersion | null;
  versions: Omit<PlanVersion, 'rules'>[];
}
export interface Options {
  groups: { id: string; name: string }[];
  commissionPlans: { id: string; name: string; type: string }[];
  languages: string[];
  secondPerson: boolean;
  kpis: KpiOption[];
  currency: string;
}

export async function api<T>(url: string, init?: { method?: string; json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method,
    ...(init?.json !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(init.json),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

/** The lists and settings the form needs, with the plans */
export async function loadLoyalty(): Promise<{ plans: LoyaltyPlan[]; options: Options }> {
  const [d, k, p] = await Promise.all([
    api<Omit<Options, 'kpis' | 'currency'> & { plans: LoyaltyPlan[] }>('/api/admin/loyalty'),
    api<{ builtin: KpiOption[]; formulas: (KpiOption & { status: string; problem: string | null })[] }>(
      '/api/admin/kpis',
    ),
    api<{ baseCurrency: string }>('/api/admin/plans'),
  ]);
  const { plans, ...rest } = d;
  return {
    plans,
    options: {
      ...rest,
      kpis: [...k.builtin, ...k.formulas.filter((f) => f.status === 'ACTIVE' && !f.problem)],
      currency: p.baseCurrency,
    },
  };
}

// ─── Words ────────────────────────────────────────────────────────

export const STATE: Record<LoyaltyPlan['state'], { label: string; style: string }> = {
  DRAFT: { label: 'Draft, not started', style: 'bg-gray-100 text-gray-700' },
  WAITING: { label: 'Waiting for approval', style: 'bg-amber-100 text-amber-900' },
  SCHEDULED: { label: 'Starts later', style: 'bg-blue-100 text-blue-800' },
  RUNNING: { label: 'Running', style: 'bg-green-100 text-green-800' },
  ENDED: { label: 'Ended', style: 'bg-gray-100 text-gray-700' },
};

/** Days count in UTC, like the periods */
export const day = (s: string | Date | null | undefined) =>
  s
    ? new Date(s).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';
export const when = (s: string | Date) =>
  new Date(s).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
/** "2026-10", "2026-Q4", "start:2026-12-01" and "staff:2026-12-17" in words */
export function periodName(key: string | null): string {
  if (!key) return '';
  if (key.startsWith('start:')) return 'Start of the plan';
  if (key.startsWith('staff:')) return `Given by staff, ${day(key.slice(6))}`;
  if (key.includes('Q')) return `${key.slice(5)} ${key.slice(0, 4)}`;
  return new Date(`${key}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const moneyIn = (currency: string) => (cents: number) =>
  new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    ...(cents % 100 === 0 && { maximumFractionDigits: 0 }),
  }).format(cents / 100);

const OP = { gte: 'at least', gt: 'more than', lte: 'at most', lt: 'less than' } as const;
export function kpiValue(kpis: KpiOption[], currency: string, key: string, v: number | null | undefined) {
  const kind = kpis.find((k) => k.key === key)?.kind;
  if (v == null) return '—';
  return kind === 'money' ? moneyIn(currency)(v) : `${valueIn(kind, v)}${kind === 'rate' ? '%' : ''}`;
}
export const conditionText = (o: Options, c: LoyaltyCondition) =>
  `${o.kpis.find((k) => k.key === c.kpi)?.label ?? c.kpi} ${OP[c.op]} ${kpiValue(o.kpis, o.currency, c.kpi, c.value)}`;
export const conditionsText = (o: Options, c: LoyaltyConditions): string =>
  c.rules.length
    ? c.rules.map((r) => conditionText(o, r)).join(c.match === 'ANY' ? ' or ' : ' and ')
    : 'no conditions: everybody has it';

const BONUS_WHEN = {
  FIRST_TIME: 'the first time',
  EACH_TIME: 'each time it is reached',
  EACH_PERIOD: 'every period at the level',
} as const;
export function rewardsText(o: Options, r: LoyaltyRewards): string[] {
  const money = moneyIn(o.currency);
  return [
    r.revSharePercent && `+${r.revSharePercent} RevShare points`,
    r.cpaCents && `+${money(r.cpaCents)} per CPA`,
    r.commissionPercent && `+${r.commissionPercent}% on commission`,
    r.bonusCents && `${money(r.bonusCents)} bonus ${BONUS_WHEN[r.bonusWhen]}`,
    r.planId && `plan “${o.commissionPlans.find((p) => p.id === r.planId)?.name ?? 'archived plan'}”`,
  ].filter((x): x is string => !!x);
}

export const OUTCOME: Record<string, string> = {
  START: 'Placed at the start',
  UP: 'Moved up',
  KEPT: 'Kept',
  GRACE: 'Below, kept for now',
  DOWN: 'Moved down',
  NONE: 'No level',
  FIXED: 'Fixed by staff',
};

// ─── Fields ───────────────────────────────────────────────────────

/** A number staff type. Keeps what was typed ("1.", "") while the value follows it. */
export function NumberField({
  value,
  kind,
  onChange,
  ...rest
}: {
  value: number | null;
  kind?: KpiOption['kind'];
  onChange: (v: number | null) => void;
} & Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'>) {
  const out = (t: string): number | null => {
    const n = Number(t);
    if (t.trim() === '' || !Number.isFinite(n)) return null;
    return kind === 'money' ? Math.round(n * 100) : kind === 'rate' ? n / 100 : n;
  };
  const [text, setText] = useState(valueIn(kind, value));
  useEffect(() => {
    setText((t) => {
      const n = Number(t);
      const now =
        t.trim() === '' ? null : kind === 'money' ? Math.round(n * 100) : kind === 'rate' ? n / 100 : n;
      return now === value ? t : valueIn(kind, value);
    });
  }, [value, kind]);
  return (
    <Input
      {...rest}
      type="number"
      step="any"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(out(e.target.value));
      }}
    />
  );
}
