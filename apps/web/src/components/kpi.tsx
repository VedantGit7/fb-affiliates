'use client';

/**
 * KPI pieces shared by the admin dashboard (ADM-9) and the partner dashboard (PRT-1): the period
 * picker, KPI cards with the change against the period before, and the daily chart (one measure
 * at a time, on one axis).
 */
import { msg } from '@fb/i18n';
import { zoneName } from '@fb/shared/time-zone';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { useT } from '@/components/i18n';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';

export interface Kpis {
  clicks: number;
  uniqueClicks: number;
  signups: number;
  firstPurchases: number;
  purchases: number;
  revenueCents: number;
  refundsCents: number;
  netRevenueCents: number;
  commissionCents: number;
  conversionRate: number;
  epcCents: number;
}
export interface DayPoint {
  day: string;
  clicks: number;
  signups: number;
  netRevenueCents: number;
  commissionCents: number;
}
export interface PeriodInfo {
  key: string;
  label: string;
  from: string;
  to: string;
  /** The zone the days are counted in (SET-1) */
  timeZone?: string;
}

export const PERIODS: [string, string][] = [
  ['yesterday', msg('Yesterday')],
  ['7d', msg('Last 7 days')],
  ['lastWeek', msg('Last week')],
  ['30d', msg('Last 30 days')],
  ['90d', msg('Last 90 days')],
  ['mtd', msg('This month')],
  ['lastMonth', msg('Last month')],
  ['12m', msg('Last 12 months')],
  ['ytd', msg('This year')],
];

export const money = (cents: number | null | undefined, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 2 }).format(
    (cents ?? 0) / 100,
  );
const whole = (n: number) => new Intl.NumberFormat('en-US').format(n);
const pct = (r: number) => `${(r * 100).toFixed(r < 0.1 ? 2 : 1)}%`;

export function PeriodPicker({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  const tr = useT();
  return (
    <select
      aria-label={tr('Period')}
      className="h-9 rounded-md border bg-background px-3 text-sm"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {PERIODS.map(([k, l]) => (
        <option key={k} value={k}>
          {tr(l)}
        </option>
      ))}
    </select>
  );
}

type KpiKey = keyof Kpis;
const KPI_FORMAT: Record<KpiKey, { label: string; fmt: (v: number) => string; help?: string }> = {
  clicks: { label: msg('Clicks'), fmt: whole },
  uniqueClicks: { label: msg('Unique clicks'), fmt: whole },
  signups: { label: msg('Sign-ups'), fmt: whole },
  firstPurchases: { label: msg('First purchases'), fmt: whole },
  purchases: { label: msg('Purchases'), fmt: whole, help: msg('Challenges and resets bought') },
  revenueCents: { label: msg('Revenue'), fmt: (v) => money(v) },
  refundsCents: { label: msg('Refunds'), fmt: (v) => money(v) },
  netRevenueCents: {
    label: msg('Net sales'),
    fmt: (v) => money(v),
    help: msg('Purchases less refunds and chargebacks'),
  },
  commissionCents: { label: msg('Commission'), fmt: (v) => money(v), help: msg('Earned less reversals') },
  conversionRate: { label: msg('Conversion'), fmt: pct, help: msg('Sign-ups per unique click') },
  epcCents: { label: 'EPC', fmt: (v) => money(v), help: msg('Commission per click') },
};

function change(now: number, before: number): { text: string; up: boolean } | null {
  if (!before && !now) return null;
  if (!before) return { text: msg('new'), up: true };
  const r = (now - before) / Math.abs(before);
  return { text: `${r >= 0 ? '+' : ''}${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`, up: r >= 0 };
}

/**
 * KPI cards; `previous` adds the change against the period before. Measures hidden from the
 * viewer (SPEC REP-5) are missing from `kpis` and get no card.
 */
export function KpiCards({ kpis, previous, keys }: { kpis: Kpis; previous?: Kpis; keys: KpiKey[] }) {
  const tr = useT();
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {keys
        .filter((k) => kpis[k] != null)
        .map((k) => {
          const f = KPI_FORMAT[k];
          const c = previous ? change(kpis[k], previous[k]) : null;
          return (
            <Card key={k}>
              <CardContent className="p-4">
                <div className="text-xs text-muted-foreground" title={tr(f.help)}>
                  {tr(f.label)}
                </div>
                <div className="mt-1 truncate text-base font-bold sm:text-xl tabular-nums">
                  {f.fmt(kpis[k])}
                </div>
                {c && previous && (
                  <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    {c.text === 'new' ? null : c.up ? (
                      <ArrowUpRight className="h-3 w-3" aria-hidden />
                    ) : (
                      <ArrowDownRight className="h-3 w-3" aria-hidden />
                    )}
                    <span>
                      {c.text === 'new'
                        ? tr('None the period before')
                        : tr('{text} on {fmt}', { text: tr(c.text), fmt: f.fmt(previous[k]) })}
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
    </div>
  );
}

const MEASURES: { key: keyof Omit<DayPoint, 'day'>; label: string; money: boolean }[] = [
  { key: 'netRevenueCents', label: msg('Net sales'), money: true },
  { key: 'commissionCents', label: msg('Commission'), money: true },
  { key: 'signups', label: msg('Sign-ups'), money: false },
  { key: 'clicks', label: msg('Clicks'), money: false },
];

/** Daily bars for one measure at a time (picked above the chart); hidden measures are not offered. */
export function SeriesChart({ series, timeZone = 'UTC' }: { series: DayPoint[]; timeZone?: string }) {
  const tr = useT();
  const shown = MEASURES.filter((m) => !series.length || series[0]?.[m.key] != null);
  const [picked, setMeasure] = useState(shown[0] ?? MEASURES[0]);
  const measure = shown.find((m) => m.key === picked.key) ?? shown[0];
  if (!measure) return null;
  const config = { value: { label: measure.label, color: 'var(--chart-1)' } } satisfies ChartConfig;
  const data = series.map((p) => ({
    day: p.day,
    value: measure.money ? p[measure.key] / 100 : p[measure.key],
  }));
  const total = series.reduce((s, p) => s + p[measure.key], 0);
  const fmt = (v: number) => (measure.money ? money(v * 100) : whole(v));
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">{tr('{label} by day', { label: tr(measure.label) })}</CardTitle>
          <CardDescription>
            {tr('Total {money} · {zone} days', {
              money: measure.money ? money(total) : whole(total),
              zone: zoneName(timeZone),
            })}
          </CardDescription>
        </div>
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">{tr('Measure')}</legend>
          {shown.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-pressed={m.key === measure.key}
              className={`rounded-md border px-2 py-1 text-xs ${m.key === measure.key ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              onClick={() => setMeasure(m)}
            >
              {tr(m.label)}
            </button>
          ))}
        </fieldset>
      </CardHeader>
      <CardContent>
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <BarChart data={data} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} strokeOpacity={0.4} />
            <XAxis
              dataKey="day"
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickFormatter={(d: string) =>
                new Date(`${d}T00:00:00Z`).toLocaleDateString(tr.datesOr('en-US'), {
                  month: 'short',
                  day: 'numeric',
                  timeZone: 'UTC',
                })
              }
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(v: number) =>
                measure.money
                  ? new Intl.NumberFormat('en-US', {
                      notation: 'compact',
                      style: 'currency',
                      currency: 'USD',
                    }).format(v)
                  : new Intl.NumberFormat('en-US', { notation: 'compact' }).format(v)
              }
            />
            <ChartTooltip
              cursor={{ fillOpacity: 0.15 }}
              content={
                <ChartTooltipContent
                  labelFormatter={(d) =>
                    new Date(`${d}T00:00:00Z`).toLocaleDateString(tr.datesOr('en-US'), {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    })
                  }
                  formatter={(v) => (
                    <span className="font-medium tabular-nums">
                      {tr(measure.label)}: {fmt(Number(v))}
                    </span>
                  )}
                />
              }
            />
            <Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
