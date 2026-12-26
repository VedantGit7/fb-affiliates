'use client';

/** What the competition screens share (SPEC GAM-2): the records as the API sends them, and words. */
import {
  type ChangePart,
  type CompetitionRules,
  type CompetitionTerms,
  fillTitle,
  type Prize,
  type Repeat,
  type TieRule,
} from '@fb/shared/competitions';
import { api, day, kpiValue, moneyIn } from '@/components/admin/loyalty-shared';
import type { KpiOption } from '@/components/admin/plan-rules';
import type { presentCompetition, presentCompetitions } from '@/lib/competitions';
import type { Json } from '@/lib/json';

export type CompetitionSummary = Json<Awaited<ReturnType<typeof presentCompetitions>>[number]>;
export type Competition = Json<Awaited<ReturnType<typeof presentCompetition>>>;

export interface Options {
  groups: { id: string; name: string }[];
  languages: string[];
  secondPerson: boolean;
  /** Those a score may use: partners can see them and they are not commission */
  kpis: KpiOption[];
  currency: string;
}

export async function loadCompetitions(): Promise<{ competitions: CompetitionSummary[]; options: Options }> {
  type Kpi = KpiOption & { partner: boolean };
  const [d, k, p] = await Promise.all([
    api<Omit<Options, 'kpis' | 'currency'> & { competitions: CompetitionSummary[] }>(
      '/api/admin/competitions',
    ),
    api<{ builtin: Kpi[]; formulas: (Kpi & { status: string; problem: string | null })[] }>(
      '/api/admin/kpis',
    ),
    api<{ baseCurrency: string }>('/api/admin/plans'),
  ]);
  const { competitions, ...rest } = d;
  return {
    competitions,
    options: {
      ...rest,
      kpis: [...k.builtin, ...k.formulas.filter((f) => f.status === 'ACTIVE' && !f.problem)].filter(
        (x) => x.partner,
      ),
      currency: p.baseCurrency,
    },
  };
}

export const STATE: Record<CompetitionSummary['state'], { label: string; style: string }> = {
  DRAFT: { label: 'Draft', style: 'bg-gray-100 text-gray-700' },
  UPCOMING: { label: 'Published, starts later', style: 'bg-blue-100 text-blue-800' },
  RUNNING: { label: 'Running', style: 'bg-green-100 text-green-800' },
  REVIEW: { label: 'Ended, prizes to approve', style: 'bg-amber-100 text-amber-900' },
  FINISHED: { label: 'Finished', style: 'bg-gray-100 text-gray-700' },
  CANCELLED: { label: 'Cancelled', style: 'bg-gray-100 text-gray-700' },
};
export const REPEAT: Record<Repeat, string> = {
  NONE: 'Once',
  WEEKLY: 'Every week',
  MONTHLY: 'Every month',
  QUARTERLY: 'Every quarter',
};
export const TIE: Record<TieRule, string> = {
  SHARED: 'Same place, and they share the money of the places they fill',
  FULL: 'Same place, and each gets the whole prize',
  EARLIEST: 'Whoever got there first is ahead',
  KPI: 'Whoever has more of another result is ahead',
};
export const PART: Record<ChangePart, string> = {
  SCORING: 'the scoring',
  PRIZES: 'the prizes',
  TIE: 'the rule for ties',
  END: 'the last day',
  TIME_ZONE: 'the time zone',
};
export const ENTRY: Record<'INVITED' | 'JOINED' | 'DECLINED' | 'LEFT' | 'DISQUALIFIED', string> = {
  INVITED: 'Invited',
  JOINED: 'Takes part',
  DECLINED: 'Declined',
  LEFT: 'Left',
  DISQUALIFIED: 'Disqualified',
};

/** The name as partners read it, with {month} and the like filled in */
export const titleOf = (c: { name: string; startDay: string; number: number }) =>
  fillTitle(c.name, c, 'en-GB');
export const pointsText = (hundredths: number) =>
  (hundredths / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const placesText = (p: { from: number; to: number }) =>
  p.from === p.to ? `Place ${p.from}` : `Places ${p.from} to ${p.to}`;
export const prizeText = (p: Pick<Prize, 'cents' | 'text'>, currency: string) =>
  [p.cents && moneyIn(currency)(p.cents), p.text].filter(Boolean).join(' and ') || 'nothing';

export const scoreText = (o: Options, r: Pick<CompetitionRules, 'score'>): string[] =>
  r.score.map((s) => {
    const label = o.kpis.find((k) => k.key === s.kpi)?.label ?? s.kpi;
    return `${s.points} point${Number(s.points) === 1 ? '' : 's'} for each ${kpiValue(o.kpis, o.currency, s.kpi, s.per)} of ${label}`;
  });
/** A set of rules in lines, for the history of changes */
export function termsText(o: Options, t: CompetitionTerms): Record<ChangePart, string> {
  return {
    SCORING: `${scoreText(o, t.rules).join('; ')}${t.rules.countFrom === 'JOINED' ? '; from the moment a partner joins' : ''}`,
    PRIZES:
      `${t.rules.prizes.map((p) => `${placesText(p)}: ${prizeText(p, o.currency)}`).join('; ') || 'none'}` +
      (t.rules.minPoints ? `; from ${pointsText(t.rules.minPoints)} points` : '') +
      (t.rules.holdDays != null ? `; held ${t.rules.holdDays} days` : ''),
    TIE:
      TIE[t.rules.tie] +
      (t.rules.tie === 'KPI' ? ` (${o.kpis.find((k) => k.key === t.rules.tieKpi)?.label ?? ''})` : ''),
    END: day(t.endDay),
    TIME_ZONE: t.timeZone.replace(/_/g, ' '),
  };
}
