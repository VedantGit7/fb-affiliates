'use client';

/**
 * The report screen (SPEC REP-1..3, REP-7, PRT-6), used by the back office and the partner portal.
 * Everything a report shows lives in the address (report, period, grouping, measures, filters,
 * sort, page), so a report can be bookmarked, shared or saved as a view.
 *
 * Anyone can open the rows behind a number ("drill down"; partners only their own) and export
 * as CSV, XLSX or PDF. Staff can also refresh the totals, save views, schedule a report to be
 * emailed (REP-2) and set which columns each role and partners see (REP-5). Partners see their
 * own totals with the measures and groupings meant for them. Cohorts, sub-affiliates and the
 * statement have views of their own (REP-3, REP-4).
 */
import { msg } from '@fb/i18n';
import { countryNameIn } from '@fb/shared/countries';
import {
  COHORT_METRICS,
  type CohortMetricKey,
  DIMENSIONS,
  type DimensionKey,
  drillSource,
  type MeasureKey,
  measure,
  NAMED_REPORTS,
  PARTNER_DIMENSION_KEYS,
  PARTNER_MEASURE_KEYS,
  type Totals,
  VISIBLE_MEASURES,
} from '@fb/shared/reports';
import { ArrowDown, ArrowUp, Columns3, EyeOff, RefreshCw, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CountrySelect } from '@/components/country-select';
import { type PageTranslate, useT } from '@/components/i18n';
import { money, PERIODS } from '@/components/kpi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { since } from './data-as-of';
import {
  CohortControls,
  type CohortData,
  CohortTable,
  ColumnRulesSheet,
  ExportMenu,
  ScheduleButtons,
  ScheduleDialog,
  ScheduledSheet,
} from './report-extras';

export type ReportMode = 'staff' | 'partner';

interface Freshness {
  asOf: string | null;
  lastRunAt?: string | null;
  lastError?: string | null;
}
/** A row's values: built-in measures and formula KPIs (null when a formula is broken). */
type Values = Totals & Record<string, number | null>;
interface Row {
  keys: Partial<Record<DimensionKey, string>>;
  labels: Partial<Record<DimensionKey, string>>;
  values: Values;
}
/** A formula KPI from the KPI dictionary, usable as a column (COM-16) */
interface KpiColumn {
  key: string;
  label: string;
  kind: 'count' | 'money' | 'rate' | 'number';
  help: string;
}
interface ReportData {
  report: string | null;
  groupBy: DimensionKey[];
  measures: string[];
  kpis?: KpiColumn[];
  period: { key: string; label: string; from: string; to: string };
  sort: { by: string; dir: 'asc' | 'desc' };
  rows: Row[];
  totals: Values;
  total: number;
  page: number;
  pageSize: number;
  freshness: Freshness;
}
interface DrillColumn {
  key: string;
  label: string;
  kind: 'text' | 'count' | 'money' | 'date' | 'flag';
}
interface DrillData {
  source: string;
  columns: DrillColumn[];
  rows: Record<string, string | number | boolean | null>[];
  total: number;
  /** More rows than `total` (lists count up to a cap) */
  more?: boolean;
  page: number;
  pageSize: number;
  period: { from: string; to: string; label: string };
  freshness?: Freshness;
  /** Sub-affiliates: totals of the number columns */
  totals?: Record<string, number>;
}
/** Cohorts, sub-affiliates and the statement (each has its own endpoint) */
type Special =
  | ({ kind: 'cohort'; period: DrillData['period']; freshness: Freshness } & CohortData)
  | ({ kind: 'subs'; mode: 'tree' | 'masters'; partner: string | null } & DrillData)
  | ({
      kind: 'statement';
      partner: string;
      openingCents: number;
      closingCents: number;
      creditsCents: number;
      debitsCents: number;
    } & DrillData);
interface Option {
  id: string;
  label: string;
}
interface Options {
  managers?: Option[];
  groups?: Option[];
  products?: Option[];
  campaigns?: Option[];
  tags?: string[];
  /** The named reports the caller may open, and the measures hidden from them (REP-5) */
  reports?: string[];
  hidden?: string[];
}

const NONE = '~';
const FILTER_KEYS = ['affiliate', 'campaign', 's1', 'country', 'product', 'manager', 'group', 'tag'] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
const FILTER_LABELS: Record<FilterKey, string> = {
  affiliate: msg('Partner'),
  campaign: msg('Campaign'),
  s1: msg('Sub-ID'),
  country: msg('Country'),
  product: msg('Product'),
  manager: msg('Manager'),
  group: msg('Group'),
  tag: msg('Tag'),
};
/** Groupings whose value can become a filter of the same name */
/** A campaign's or product's own name stays as it is; "No campaign" and "Deleted" are ours */
const groupLabel = (tr: PageTranslate, key: string, label = key) =>
  !key || label === 'Deleted' ? tr(label) : label;
const DIM_FILTER: Partial<Record<DimensionKey, FilterKey>> = {
  affiliate: 'affiliate',
  campaign: 'campaign',
  s1: 's1',
  country: 'country',
  product: 'product',
  manager: 'manager',
};

const whole = (n: number) => new Intl.NumberFormat('en-US').format(n);
const pct = (r: number) => `${(r * 100).toFixed(r && r < 0.1 ? 2 : 1)}%`;
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function formatMeasure(
  key: string,
  v: number | null | undefined,
  kpis: readonly KpiColumn[] = [],
): string {
  const m = measure(key) ?? kpis.find((k) => k.key === key);
  if (v === null) return '—';
  const x = v ?? 0;
  if (m?.kind === 'money') return money(x);
  if (m?.kind === 'rate') return pct(x);
  if (m?.kind === 'number') return Number.isInteger(x) ? whole(x) : x.toFixed(2);
  return whole(x);
}

export function ReportView({
  mode,
  title,
  canExport = true,
  columns = 'none',
}: {
  mode: ReportMode;
  title: string;
  /** Staff need reports.export to download and schedule reports */
  canExport?: boolean;
  /** Column permissions: staff with settings.view see them, settings.manage change them */
  columns?: 'none' | 'view' | 'edit';
}) {
  const tr = useT();
  const staff = mode === 'staff';
  const api = staff ? '/api/admin/reports' : '/api/affiliate/reports';
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const query = sp.toString();
  const [options, setOptions] = useState<Options>({});
  const allowed = NAMED_REPORTS.filter((r) => staff || r.partner);
  // Until the options arrive every report the mode allows is offered; then only those the caller may open
  const reports = options.reports ? allowed.filter((r) => options.reports?.includes(r.key)) : allowed;
  const reportKey = sp.get('report') ?? (sp.get('groupBy') ? null : 'daily');
  const named = allowed.find((r) => r.key === reportKey) ?? null;
  const dims = DIMENSIONS.filter((d) => staff || PARTNER_DIMENSION_KEYS.includes(d.key));
  const hiddenSet = new Set(options.hidden ?? []);
  const measures = VISIBLE_MEASURES.filter(
    (m) => (staff || PARTNER_MEASURE_KEYS.includes(m.key)) && !hiddenSet.has(m.key),
  );

  const [data, setData] = useState<ReportData | null>(null);
  const [list, setList] = useState<DrillData | null>(null);
  const [special, setSpecial] = useState<Special | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<'schedule' | 'scheduled' | 'columns' | null>(null);
  const special_kind = named && named.kind !== 'list' && named.kind !== 'grouped' ? named.kind : null;
  // A staff statement is for one partner, chosen with the Partner filter
  const needsPartner =
    staff && named?.onePartner && (sp.get('affiliate') ?? '').split(',').filter(Boolean).length !== 1;
  const [drill, setDrill] = useState<{ measure: MeasureKey; row: Row | null } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /** Changes some parameters; anything but the page goes back to page 1. */
  const set = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(sp.toString());
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      if (!('page' in changes)) next.delete('page');
      router.replace(`${pathname}${next.size ? `?${next}` : ''}`, { scroll: false });
    },
    [sp, router, pathname],
  );

  const effective = useMemo(() => {
    const p = new URLSearchParams(query);
    if (!p.get('report') && !p.get('groupBy')) p.set('report', 'daily');
    return p;
  }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (special_kind) {
        setData(null);
        setList(null);
        if (needsPartner) {
          setSpecial(null);
          return;
        }
        const r = await fetch(`${api}/${special_kind}?${effective}`);
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? tr('Could not load the report'));
        setSpecial({ ...body, kind: special_kind });
      } else if (named?.kind === 'list') {
        const r = await fetch(`${api}/drill?${effective}&list=${named.list}`);
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? tr('Could not load the report'));
        setList(body);
        setData(null);
        setSpecial(null);
      } else {
        const r = await fetch(`${api}?${effective}`);
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? tr('Could not load the report'));
        setData(body);
        setList(null);
        setSpecial(null);
      }
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setLoading(false);
    }
  }, [api, effective, named, special_kind, needsPartner]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    fetch(`${api}/options`)
      .then((r) => (r.ok ? r.json() : {}))
      .then(setOptions)
      .catch(() => {});
  }, [api]);

  async function refresh() {
    setRefreshing(true);
    try {
      const r = await fetch('/api/admin/reports/refresh', { method: 'POST' });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? tr('Could not refresh'));
      toast.success(
        body.refreshed ? tr('Totals brought up to date') : tr('Totals were refreshed moments ago'),
      );
      await load();
    } catch (e) {
      toast.error(tr((e as Error).message));
    } finally {
      setRefreshing(false);
    }
  }

  const freshness = data?.freshness ?? list?.freshness ?? special?.freshness;
  const period = data?.period ?? list?.period ?? special?.period;
  const shownMeasures = data?.measures ?? [];
  // Built-in measures, then the formula KPIs from the KPI dictionary
  const kpis = data?.kpis ?? [];
  const pickable: { key: string; label: string; help: string }[] = [...measures, ...kpis];
  const info = (k: string) => measure(k) ?? kpis.find((x) => x.key === k);
  const canDrill = (k: string) => !!drillSource(k as MeasureKey) && !hiddenSet.has(k);
  const groupBy = data?.groupBy ?? [];
  const exportHref = (format: string) =>
    special_kind
      ? `${api}/${special_kind}?${effective}&format=${format}`
      : named?.kind === 'list'
        ? `${api}/drill?${effective}&list=${named.list}&format=${format}`
        : `${api}?${effective}&format=${format}`;
  const cohortMetrics = special?.kind === 'cohort' ? special.metrics : COHORT_METRICS.map((m) => m.key);
  const metric: CohortMetricKey = cohortMetrics.includes(sp.get('metric') as CohortMetricKey)
    ? (sp.get('metric') as CohortMetricKey)
    : cohortMetrics.includes('netRevenueCents')
      ? 'netRevenueCents'
      : (cohortMetrics[0] ?? 'buyers');
  const cumulative = sp.get('cumulative') === '1';

  function pickReport(key: string) {
    // A named report starts from its own grouping and measures; the period and filters stay
    const next = new URLSearchParams(sp.toString());
    for (const k of ['report', 'groupBy', 'measures', 'sort', 'dir', 'page', 'metric', 'cumulative'])
      next.delete(k);
    next.set('report', key);
    router.replace(`${pathname}?${next}`, { scroll: false });
  }

  function setGrouping(first: string, second: string) {
    const g = [first, second].filter(Boolean);
    set({
      groupBy: g.join(','),
      report: null,
      sort: null,
      dir: null,
      measures: shownMeasures.join(',') || null,
    });
  }

  function toggleMeasure(key: string, on: boolean) {
    const now = shownMeasures.filter((m) => m !== key);
    const next = on ? [...shownMeasures, key] : now;
    if (!next.length) return;
    // Keep catalogue order
    const ordered = pickable.map((m) => m.key).filter((k) => next.includes(k));
    set({ measures: ordered.join(','), report: null, groupBy: groupBy.join(',') });
  }

  function sortBy(key: string) {
    const same = data?.sort.by === key;
    set({ sort: key, dir: same && data?.sort.dir === 'desc' ? 'asc' : 'desc' });
  }

  /** Filters to a row's value (and, for a time grouping, narrows the period to that day, week or month). */
  function focus(dim: DimensionKey, key: string) {
    const f = DIM_FILTER[dim];
    if (f) return set({ [f]: key || NONE });
    const bucket = timeBucket(dim, key);
    if (bucket) set({ period: 'custom', from: bucket.from, to: bucket.to });
  }

  /** Inclusive first and last day of a time grouping's value, within the report period. */
  function timeBucket(dim: DimensionKey, key: string): { from: string; to: string } | null {
    if (!period) return null;
    let from: string;
    let to: string;
    if (dim === 'day') [from, to] = [key, key];
    else if (dim === 'week') [from, to] = [key, addDays(key, 6)];
    else if (dim === 'month') {
      from = `${key}-01`;
      const [y, m] = key.split('-').map(Number);
      to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    } else return null;
    const lastDay = addDays(period.to, -1);
    return { from: from < period.from ? period.from : from, to: to > lastDay ? lastDay : to };
  }

  const activeFilters = FILTER_KEYS.filter((k) => sp.get(k));

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          <p className="text-sm text-muted-foreground">
            {freshness?.asOf ? (
              <>
                {tr('Data as of {time} ({ago})', {
                  time: new Date(freshness.asOf).toLocaleString(tr.dates),
                  ago: since(tr, freshness.asOf),
                })}
                {staff && freshness.lastError ? ' · the last refresh failed' : ''}
              </>
            ) : freshness ? (
              tr('The totals have not been built yet.')
            ) : named?.kind === 'statement' ? (
              tr('Balances from the ledger, as they are now.')
            ) : (
              tr('Loading…')
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {staff && (
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
              <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? tr('Refreshing…') : tr('Refresh now')}
            </Button>
          )}
          {canExport && !needsPartner && <ExportMenu href={exportHref} />}
          {staff && canExport && (
            <ScheduleButtons onSchedule={() => setDialog('schedule')} onList={() => setDialog('scheduled')} />
          )}
          {staff && columns !== 'none' && (
            <Button variant="ghost" size="sm" onClick={() => setDialog('columns')}>
              <EyeOff className="mr-2 h-4 w-4" /> {tr('Columns')}
            </Button>
          )}
        </div>
      </div>

      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">{tr('Report')}</legend>
        {reports.map((r) => (
          <Button
            key={r.key}
            size="sm"
            variant={named?.key === r.key ? 'default' : 'outline'}
            aria-pressed={named?.key === r.key}
            title={tr(r.description)}
            onClick={() => pickReport(r.key)}
          >
            {tr(r.label)}
          </Button>
        ))}
        {!named && (
          <Badge variant="secondary" className="self-center">
            {tr('Custom')}
          </Badge>
        )}
      </fieldset>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-4">
          <div className="grid gap-1">
            <Label htmlFor="r-period">{tr('Period')}</Label>
            <select
              id="r-period"
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={sp.get('period') ?? '30d'}
              onChange={(e) =>
                e.target.value === 'custom'
                  ? set({
                      period: 'custom',
                      from: period?.from ?? null,
                      to: period ? addDays(period.to, -1) : null,
                    })
                  : set({ period: e.target.value === '30d' ? null : e.target.value, from: null, to: null })
              }
            >
              {PERIODS.map(([k, l]) => (
                <option key={k} value={k}>
                  {tr(l)}
                </option>
              ))}
              <option value="custom">{tr('Custom dates')}</option>
            </select>
          </div>
          {sp.get('period') === 'custom' && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="r-from">{tr('From')}</Label>
                <Input
                  id="r-from"
                  type="date"
                  className="h-9 w-40"
                  value={sp.get('from') ?? ''}
                  onChange={(e) => set({ from: e.target.value })}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="r-to">{tr('To')}</Label>
                <Input
                  id="r-to"
                  type="date"
                  className="h-9 w-40"
                  value={sp.get('to') ?? ''}
                  onChange={(e) => set({ to: e.target.value })}
                />
              </div>
            </>
          )}
          {special?.kind === 'cohort' && (
            <CohortControls metrics={cohortMetrics} metric={metric} cumulative={cumulative} onChange={set} />
          )}
          {(!named || named.kind === 'grouped') && (
            <>
              <div className="grid gap-1">
                <Label htmlFor="r-group">{tr('Group by')}</Label>
                <select
                  id="r-group"
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={groupBy[0] ?? ''}
                  onChange={(e) =>
                    setGrouping(e.target.value, groupBy[1] === e.target.value ? '' : (groupBy[1] ?? ''))
                  }
                >
                  {dims.map((d) => (
                    <option key={d.key} value={d.key}>
                      {tr(d.label)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="r-then">{tr('Then by')}</Label>
                <select
                  id="r-then"
                  className="h-9 rounded-md border bg-background px-3 text-sm"
                  value={groupBy[1] ?? ''}
                  onChange={(e) => setGrouping(groupBy[0] ?? 'day', e.target.value)}
                >
                  <option value="">—</option>
                  {dims
                    .filter((d) => d.key !== groupBy[0])
                    .map((d) => (
                      <option key={d.key} value={d.key}>
                        {tr(d.label)}
                      </option>
                    ))}
                </select>
              </div>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="h-9">
                    <Columns3 className="mr-2 h-4 w-4" />{' '}
                    {tr('Measures ({shownMeasures})', { shownMeasures: shownMeasures.length })}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="max-h-96 w-72 overflow-y-auto">
                  <fieldset className="grid gap-2">
                    <legend className="mb-1 text-sm font-medium">{tr('Measures')}</legend>
                    {pickable.map((m) => (
                      <label key={m.key} className="flex items-start gap-2 text-sm" title={tr(m.help)}>
                        <Checkbox
                          checked={shownMeasures.includes(m.key)}
                          onCheckedChange={(v) => toggleMeasure(m.key, v === true)}
                          className="mt-0.5"
                        />
                        <span>
                          {tr(m.label)}
                          <span className="block text-xs text-muted-foreground">{tr(m.help)}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                </PopoverContent>
              </Popover>
            </>
          )}
          <Filters staff={staff} options={options} sp={sp} set={set} />
          {staff && (
            <SavedViews query={query} onPick={(q) => router.replace(`${pathname}?${q}`, { scroll: false })} />
          )}
        </CardContent>
      </Card>

      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">{tr('Filtered to')}</span>
          {activeFilters.map((k) => (
            <Badge key={k} variant="secondary" className="gap-1 pr-1">
              {tr(FILTER_LABELS[k])}: <FilterValue k={k} value={sp.get(k) ?? ''} options={options} />
              <button
                type="button"
                aria-label={tr('Remove the {FILTER_LABELS} filter', {
                  FILTER_LABELS: FILTER_LABELS[k].toLowerCase(),
                })}
                className="rounded p-0.5 hover:bg-muted"
                onClick={() => set({ [k]: null })}
              >
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => set(Object.fromEntries(activeFilters.map((k) => [k, null])))}
          >
            {tr('Clear filters')}
          </Button>
        </div>
      )}

      {period && (
        <p className="text-sm text-muted-foreground">
          {tr(period.label)}
          {named ? ` · ${tr(named.description)}` : ''}
        </p>
      )}

      {needsPartner ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            {tr('Choose one partner with the Partner filter to see their statement.')}
          </CardContent>
        </Card>
      ) : loading && !data && !list && !special ? (
        <Skeleton className="h-72 w-full" />
      ) : special_kind && special?.kind === special_kind ? (
        special.kind === 'cohort' ? (
          <CohortTable data={special} metric={metric} cumulative={cumulative} />
        ) : special.kind === 'statement' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {(
                [
                  [tr('Opening balance'), special.openingCents],
                  [tr('Added'), special.creditsCents],
                  [tr('Taken off'), special.debitsCents ? -special.debitsCents : 0],
                  [tr('Closing balance'), special.closingCents],
                ] as const
              ).map(([l, v]) => (
                <Card key={l}>
                  <CardContent className="p-4">
                    <div className="text-xs text-muted-foreground">{l}</div>
                    <div className="mt-1 text-lg font-bold tabular-nums">{money(v)}</div>
                  </CardContent>
                </Card>
              ))}
            </div>
            {staff && <p className="text-sm text-muted-foreground">{special.partner}</p>}
            <DrillTable data={special} staff={staff} onPage={(p) => set({ page: String(p) })} />
          </div>
        ) : (
          <div className="space-y-2">
            {special.partner && (
              <p className="text-sm text-muted-foreground">
                {tr('Sub-affiliates of {partner}{staff}', {
                  partner: special.partner,
                  staff: staff
                    ? tr(' · clear the Partner filter to see every partner with sub-affiliates')
                    : '',
                })}
              </p>
            )}
            {staff && special.mode === 'masters' && (
              <p className="text-sm text-muted-foreground">
                {tr('Every partner with sub-affiliates. Filter to one partner to see each of their subs.')}
              </p>
            )}
            <DrillTable
              data={{ ...special, total: special.rows.length, page: 1, pageSize: special.rows.length || 1 }}
              staff={staff}
              onPage={() => {}}
            />
          </div>
        )
      ) : named?.kind === 'list' && list ? (
        <DrillTable data={list} staff={staff} onPage={(p) => set({ page: String(p) })} />
      ) : data ? (
        <Card className={loading ? 'opacity-60' : ''}>
          <CardContent className="overflow-x-auto p-0">
            {data.rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">
                {tr('Nothing in this period{activeFilters}.', {
                  activeFilters: activeFilters.length ? tr(' with these filters') : '',
                })}
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    {data.groupBy.map((g) => (
                      <SortHead key={g} k={g} data={data} onSort={sortBy}>
                        {tr(DIMENSIONS.find((d) => d.key === g)?.label)}
                      </SortHead>
                    ))}
                    {data.measures.map((m) => (
                      <SortHead key={m} k={m} data={data} onSort={sortBy} numeric>
                        <span title={tr(info(m)?.help)}>{tr(info(m)?.label) || m}</span>
                      </SortHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <TableRow key={data.groupBy.map((g) => row.keys[g] ?? '').join('|')}>
                      {data.groupBy.map((g) => (
                        <TableCell
                          key={g}
                          className={
                            g === 'day' || g === 'week' || g === 'month'
                              ? 'whitespace-nowrap'
                              : 'min-w-[8rem] max-w-[18rem] whitespace-normal break-words'
                          }
                        >
                          <DimCell dim={g} row={row} staff={staff} onFocus={focus} />
                        </TableCell>
                      ))}
                      {data.measures.map((m) => (
                        <TableCell key={m} className="text-right tabular-nums">
                          {canDrill(m) && row.values[m] !== 0 ? (
                            <button
                              type="button"
                              className="underline decoration-dotted underline-offset-4 hover:decoration-solid"
                              aria-label={tr('Show the rows behind {label} {m}', {
                                label: tr(info(m)?.label),
                                m: formatMeasure(m, row.values[m]),
                              })}
                              onClick={() => setDrill({ measure: m as MeasureKey, row })}
                            >
                              {formatMeasure(m, row.values[m])}
                            </button>
                          ) : (
                            formatMeasure(m, row.values[m], kpis)
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow>
                    {data.groupBy.map((g, i) => (
                      <TableCell key={g} className="whitespace-nowrap font-medium">
                        {i === 0
                          ? tr('{n, plural, one {Total ({total} row)} other {Total ({total} rows)}}', {
                              n: data.total,
                              total: whole(data.total),
                            })
                          : ''}
                      </TableCell>
                    ))}
                    {data.measures.map((m) => (
                      <TableCell key={m} className="text-right font-medium tabular-nums">
                        {canDrill(m) && data.totals[m] !== 0 ? (
                          <button
                            type="button"
                            className="underline decoration-dotted underline-offset-4 hover:decoration-solid"
                            aria-label={tr('Show the rows behind the total {label}', {
                              label: tr(info(m)?.label),
                            })}
                            onClick={() => setDrill({ measure: m as MeasureKey, row: null })}
                          >
                            {formatMeasure(m, data.totals[m])}
                          </button>
                        ) : (
                          formatMeasure(m, data.totals[m], kpis)
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                </TableFooter>
              </Table>
            )}
          </CardContent>
          {data.total > data.pageSize && (
            <Pager
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onPage={(p) => set({ page: String(p) })}
            />
          )}
        </Card>
      ) : null}

      <DrillSheet
        api={api}
        staff={staff}
        drill={drill}
        base={effective}
        bucket={timeBucket}
        canExport={canExport}
        onClose={() => setDrill(null)}
      />
      {staff && canExport && (
        <>
          <ScheduleDialog
            open={dialog === 'schedule'}
            onOpenChange={(o) => setDialog(o ? 'schedule' : null)}
            query={effective.toString()}
            defaultName={named?.label ?? 'Custom report'}
          />
          <ScheduledSheet
            open={dialog === 'scheduled'}
            onOpenChange={(o) => setDialog(o ? 'scheduled' : null)}
            onOpenReport={(q) => {
              setDialog(null);
              router.replace(`${pathname}?${q}`, { scroll: false });
            }}
          />
        </>
      )}
      {staff && columns !== 'none' && (
        <ColumnRulesSheet
          open={dialog === 'columns'}
          onOpenChange={(o) => setDialog(o ? 'columns' : null)}
          canEdit={columns === 'edit'}
        />
      )}
    </div>
  );
}

function SortHead({
  k,
  data,
  onSort,
  numeric,
  children,
}: {
  k: string;
  data: ReportData;
  onSort: (k: string) => void;
  numeric?: boolean;
  children: ReactNode;
}) {
  const active = data.sort.by === k;
  return (
    <TableHead
      className={numeric ? 'text-right' : ''}
      aria-sort={active ? (data.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className={`inline-flex items-center gap-1 whitespace-nowrap hover:underline ${numeric ? 'flex-row-reverse' : ''}`}
        onClick={() => onSort(k)}
      >
        {children}
        {active &&
          (data.sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </TableHead>
  );
}

function DimCell({
  dim,
  row,
  staff,
  onFocus,
}: {
  dim: DimensionKey;
  row: Row;
  staff: boolean;
  onFocus: (dim: DimensionKey, key: string) => void;
}) {
  const tr = useT();
  const key = row.keys[dim] ?? '';
  const label =
    dim === 'country' && key ? countryNameIn(key, tr.locale) : groupLabel(tr, key, row.labels[dim]);
  const muted = !key;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <button
        type="button"
        className={`text-left hover:underline ${muted ? 'text-muted-foreground' : ''}`}
        title={DIM_FILTER[dim] ? tr('Filter to this') : tr('Show only this period')}
        onClick={() => onFocus(dim, key)}
      >
        {label}
      </button>
      {staff && dim === 'affiliate' && key && (
        <Link href={`/admin/partners/${key}`} className="text-xs text-muted-foreground underline">
          {tr('profile')}
        </Link>
      )}
    </span>
  );
}

function FilterValue({ k, value, options }: { k: FilterKey; value: string; options: Options }) {
  const tr = useT();
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (k !== 'affiliate' || value === NONE) return;
    fetch(`/api/admin/reports/options?q=&ids=${encodeURIComponent(value)}`)
      .then((r) => (r.ok ? r.json() : { partners: [] }))
      .then((b) => setLabel(b.partners?.map((p: Option) => p.label).join(', ') || null))
      .catch(() => {});
  }, [k, value]);
  if (value === NONE) return <>{tr('none')}</>;
  const from = (list?: Option[]) => list?.find((o) => o.id === value)?.label;
  const text =
    k === 'affiliate'
      ? label
      : k === 'country'
        ? countryNameIn(value, tr.locale)
        : k === 'product'
          ? from(options.products)
          : k === 'manager'
            ? from(options.managers)
            : k === 'group'
              ? from(options.groups)
              : k === 'campaign'
                ? from(options.campaigns)
                : null;
  return <>{text ?? value}</>;
}

function Filters({
  staff,
  options,
  sp,
  set,
}: {
  staff: boolean;
  options: Options;
  sp: URLSearchParams;
  set: (c: Record<string, string | null>) => void;
}) {
  const tr = useT();
  const [s1, setS1] = useState(sp.get('s1') === NONE ? '' : (sp.get('s1') ?? ''));
  const country = sp.get('country') === NONE ? '' : (sp.get('country') ?? '');
  useEffect(() => setS1(sp.get('s1') === NONE ? '' : (sp.get('s1') ?? '')), [sp]);
  const select = (id: string, label: string, key: FilterKey, list: Option[] | undefined) =>
    list && list.length > 0 ? (
      <div className="grid gap-1">
        <Label htmlFor={id}>{tr(label)}</Label>
        <select
          id={id}
          className="h-9 max-w-[12rem] rounded-md border bg-background px-3 text-sm"
          value={sp.get(key) ?? ''}
          onChange={(e) => set({ [key]: e.target.value || null })}
        >
          <option value="">{tr('All')}</option>
          {list.map((o) => (
            <option key={o.id} value={o.id}>
              {tr(o.label)}
            </option>
          ))}
          {key !== 'group' && <option value={NONE}>{tr('None')}</option>}
        </select>
      </div>
    ) : null;
  return (
    <>
      {staff && <PartnerPicker value={sp.get('affiliate')} onPick={(id) => set({ affiliate: id })} />}
      {!staff && select('r-campaign', msg('Campaign'), 'campaign', options.campaigns)}
      {select('r-product', msg('Product'), 'product', options.products)}
      <form
        className="grid gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          set({ s1: s1.trim() || null });
        }}
      >
        <Label htmlFor="r-s1">{tr('Sub-ID s1')}</Label>
        <Input
          id="r-s1"
          className="h-9 w-36"
          value={s1}
          placeholder={tr('Any')}
          onChange={(e) => setS1(e.target.value)}
          onBlur={() => s1.trim() !== (sp.get('s1') ?? '') && set({ s1: s1.trim() || null })}
        />
      </form>
      <div className="grid gap-1">
        <Label htmlFor="r-country">{tr('Country')}</Label>
        <CountrySelect
          id="r-country"
          className="w-48"
          value={country}
          clearLabel={tr('Any')}
          onChange={(c) => set({ country: c })}
        />
      </div>
      {staff && select('r-manager', 'Manager', 'manager', options.managers)}
      {staff && select('r-group', 'Group', 'group', options.groups)}
      {staff && options.tags && options.tags.length > 0 && (
        <div className="grid gap-1">
          <Label htmlFor="r-tag">{tr('Tag')}</Label>
          <select
            id="r-tag"
            className="h-9 max-w-[10rem] rounded-md border bg-background px-3 text-sm"
            value={sp.get('tag') ?? ''}
            onChange={(e) => set({ tag: e.target.value || null })}
          >
            <option value="">{tr('All')}</option>
            {options.tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

function PartnerPicker({ value, onPick }: { value: string | null; onPick: (id: string | null) => void }) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Option[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) {
      setFound([]);
      return;
    }
    const t = setTimeout(() => {
      fetch(`/api/admin/reports/options?q=${encodeURIComponent(q.trim())}`)
        .then((r) => (r.ok ? r.json() : { partners: [] }))
        .then((b) => setFound(b.partners ?? []))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="relative grid gap-1">
      <Label htmlFor="r-partner">{tr('Partner')}</Label>
      <Input
        id="r-partner"
        className="h-9 w-48"
        placeholder={value ? tr('Change partner…') : tr('Name, email or code')}
        value={q}
        autoComplete="off"
        onChange={(e) => setQ(e.target.value)}
      />
      {found.length > 0 && (
        <ul className="absolute top-full z-20 mt-1 w-72 rounded-md border bg-popover p-1 text-sm shadow-md">
          {found.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="w-full rounded px-2 py-1 text-left hover:bg-muted"
                onClick={() => {
                  onPick(p.id);
                  setQ('');
                  setFound([]);
                }}
              >
                {tr(p.label)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface SavedView {
  id: string;
  name: string;
  config: { query?: string };
}

function SavedViews({ query, onPick }: { query: string; onPick: (q: string) => void }) {
  const tr = useT();
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState('');
  const load = useCallback(() => {
    fetch('/api/admin/saved-views?scope=reports')
      .then((r) => (r.ok ? r.json() : { views: [] }))
      .then((b) => setViews(b.views ?? []))
      .catch(() => {});
  }, []);
  useEffect(load, []);
  async function save() {
    const r = await fetch('/api/admin/saved-views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'reports', name, config: { query: query.replace(/(^|&)page=\d+/, '') } }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return toast.error(tr(body.error) || tr('Could not save the view'));
    toast.success(tr('Saved "{name}"', { name }));
    setName('');
    load();
  }
  async function remove(v: SavedView) {
    const r = await fetch(`/api/admin/saved-views?id=${v.id}`, { method: 'DELETE' });
    if (r.ok) setViews((all) => all.filter((x) => x.id !== v.id));
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9">
          {tr('Saved views{views}', { views: views.length ? ` (${views.length})` : '' })}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-3">
        {views.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tr('No saved views yet.')}</p>
        ) : (
          <ul className="space-y-1">
            {views.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className="truncate text-left text-sm hover:underline"
                  onClick={() => onPick(v.config.query ?? '')}
                >
                  {v.name}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={tr('Delete the view {name}', { name: v.name })}
                  onClick={() => remove(v)}
                >
                  <X className="h-3 w-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void save();
          }}
        >
          <Input
            aria-label={tr('View name')}
            placeholder={tr('Name this view')}
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!name.trim()}>
            {tr('Save')}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function Pager({
  page,
  pageSize,
  total,
  more,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  more?: boolean;
  onPage: (p: number) => void;
}) {
  const tr = useT();
  const last = Math.max(1, Math.ceil(total / pageSize));
  const shown = {
    page: whole((page - 1) * pageSize + 1),
    min: whole(Math.min(page * pageSize, total)),
    total: whole(total),
  };
  return (
    <div className="flex items-center justify-between gap-2 border-t p-3 text-sm">
      <span className="text-muted-foreground">
        {more ? tr('{page}–{min} of more than {total}', shown) : tr('{page}–{min} of {total}', shown)}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {tr('Previous')}
        </Button>
        <Button variant="outline" size="sm" disabled={page >= last} onClick={() => onPage(page + 1)}>
          {tr('Next')}
        </Button>
      </div>
    </div>
  );
}

function cellValue(
  tr: PageTranslate,
  c: DrillColumn,
  v: string | number | boolean | null | undefined,
): string {
  if (v === null || v === undefined || v === '') return '';
  if (c.kind === 'money') return money(Number(v));
  if (c.kind === 'count') return whole(Number(v));
  if (c.kind === 'date') return new Date(String(v)).toLocaleString(tr.dates);
  if (c.kind === 'flag') return v ? tr('Yes') : '';
  return String(v);
}

function DrillTable({
  data,
  staff,
  onPage,
}: {
  data: Pick<DrillData, 'source' | 'columns' | 'rows' | 'total' | 'more' | 'page' | 'pageSize' | 'totals'>;
  staff: boolean;
  onPage: (p: number) => void;
}) {
  const tr = useT();
  if (data.rows.length === 0)
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          {tr('Nothing in this period.')}
        </CardContent>
      </Card>
    );
  const traderLink = (row: DrillData['rows'][number]) => {
    const id = (data.source === 'signups' ? row.id : row.traderId) as string | null | undefined;
    return staff && id ? `/admin/traders/${id}` : null;
  };
  return (
    <Card>
      <CardContent className="overflow-x-auto p-0">
        <Table>
          <TableHeader>
            <TableRow>
              {data.columns.map((c) => (
                <TableHead
                  key={c.key}
                  className={`whitespace-nowrap ${c.kind === 'money' || c.kind === 'count' ? 'text-right' : ''}`}
                >
                  {tr(c.label)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((row) => (
              <TableRow key={String(row.id)}>
                {data.columns.map((c) => {
                  const text = cellValue(tr, c, row[c.key]);
                  const link = c.key === 'trader' ? traderLink(row) : null;
                  return (
                    <TableCell
                      key={c.key}
                      className={
                        c.kind === 'money' || c.kind === 'count'
                          ? 'whitespace-nowrap text-right tabular-nums'
                          : c.kind === 'text'
                            ? 'min-w-[7rem] max-w-[20rem] whitespace-normal break-words'
                            : 'whitespace-nowrap'
                      }
                    >
                      {link && text ? (
                        <Link href={link} className="underline">
                          {text}
                        </Link>
                      ) : (
                        text
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
          {data.totals && (
            <TableFooter>
              <TableRow>
                {data.columns.map((c, i) => (
                  <TableCell
                    key={c.key}
                    className={`font-medium ${c.kind === 'money' || c.kind === 'count' ? 'whitespace-nowrap text-right tabular-nums' : ''}`}
                  >
                    {i === 0
                      ? tr('Total')
                      : c.key in (data.totals ?? {})
                        ? cellValue(tr, c, data.totals?.[c.key])
                        : ''}
                  </TableCell>
                ))}
              </TableRow>
            </TableFooter>
          )}
        </Table>
      </CardContent>
      {data.total > data.pageSize && (
        <Pager
          page={data.page}
          pageSize={data.pageSize}
          total={data.total}
          more={data.more}
          onPage={onPage}
        />
      )}
    </Card>
  );
}

function DrillSheet({
  api,
  staff,
  drill,
  base,
  bucket,
  canExport,
  onClose,
}: {
  api: string;
  staff: boolean;
  drill: { measure: MeasureKey; row: Row | null } | null;
  base: URLSearchParams;
  bucket: (dim: DimensionKey, key: string) => { from: string; to: string } | null;
  canExport: boolean;
  onClose: () => void;
}) {
  const tr = useT();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<DrillData | null>(null);
  const params = useMemo(() => {
    if (!drill) return null;
    const p = new URLSearchParams(base);
    for (const k of ['sort', 'dir', 'page', 'pageSize', 'measures', 'groupBy']) p.delete(k);
    p.set('measure', drill.measure);
    for (const [dim, key] of Object.entries(drill.row?.keys ?? {}) as [DimensionKey, string][]) {
      const f = DIM_FILTER[dim];
      if (f) p.set(f, key || NONE);
      const b = bucket(dim, key);
      if (b) {
        p.set('period', 'custom');
        p.set('from', b.from);
        p.set('to', b.to);
      }
    }
    return p;
  }, [drill, base, bucket]);
  useEffect(() => setPage(1), [params]);
  useEffect(() => {
    if (!params) return;
    setData(null);
    fetch(`${api}/drill?${params}&page=${page}`)
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? tr('Could not load the rows'));
        setData(body);
      })
      .catch((e) => toast.error(tr((e as Error).message)));
  }, [api, params, page]);
  const m = drill ? measure(drill.measure) : null;
  const what = drill?.row
    ? Object.entries(drill.row.labels)
        .map(([d, l]) =>
          d === 'country' && drill.row?.keys.country
            ? countryNameIn(drill.row.keys.country, tr.locale)
            : groupLabel(tr, drill.row?.keys[d as DimensionKey] ?? '', l),
        )
        .join(' · ')
    : tr('All rows');
  return (
    <Sheet open={!!drill} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-4xl">
        <SheetHeader>
          <SheetTitle>
            {tr(m?.label)}: {what}
          </SheetTitle>
          <SheetDescription>
            {data
              ? `${
                  data.more
                    ? tr('More than {total} rows', { total: whole(data.total) })
                    : tr('{total, plural, one {# row} other {# rows}}', { total: data.total })
                } · ${tr(data.period.label)}`
              : tr('Loading the rows…')}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {canExport && params && (
            <ExportMenu label={tr('Export these rows')} href={(f) => `${api}/drill?${params}&format=${f}`} />
          )}
          {data ? (
            <DrillTable data={data} staff={staff} onPage={setPage} />
          ) : (
            <Skeleton className="h-48 w-full" />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
