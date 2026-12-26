'use client';

/**
 * The IB dashboard (SPEC IB-6): over the last 7, 30 or 90 days, the partner's commission and their
 * clients' trading (lots, volume, profit and loss) with a chart of one measure at a time, their
 * clients, their sub-IBs with what the partner earned on each, the network map, their split with
 * their master (MT-4) and their binary legs (BEY-12). A switch goes back to the regular dashboard.
 */
import { msg } from '@fb/i18n';
import { zoneName } from '@fb/shared/time-zone';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from 'recharts';
import { BinaryMap } from '@/components/admin/network-cards';
import { DashboardSwitch } from '@/components/affiliate/dashboard-switch';
import { type PageTranslate, useT } from '@/components/i18n';
import { LiveMark } from '@/components/reports/data-as-of';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useLive } from '@/hooks/useLive';

type Side = 'LEFT' | 'RIGHT';
interface Day {
  day: string;
  commissionCents: number | null;
  volumeCents: number | null;
  lots: number | null;
  profitCents: number;
}
interface Data {
  days: number;
  currency: string;
  range: { from: string; to: string; timeZone: string };
  totals: {
    commissionCents: number | null;
    ibCents: number | null;
    overrideCents: number | null;
    splitCents: number | null;
    binaryCents: number | null;
    volumeCents: number | null;
    lots: number | null;
    profitCents: number;
    trades: number | null;
    activeClients: number;
    clients: number;
  };
  series: Day[];
  clients:
    | {
        id: string;
        account: string;
        country: string | null;
        trades: number | null;
        lots: number | null;
        volumeCents: number | null;
        profitCents: number;
        lastTradeAt: string;
      }[]
    | null;
  subs:
    | {
        id: string;
        referralCode: string;
        name: string;
        depth: number;
        masterId: string | null;
        status: string;
        clients: number;
        lots: number | null;
        volumeCents: number | null;
        earnedCents: number | null;
        splitPercent: string | null;
      }[]
    | null;
  split: { percent: string; master: { referralCode: string; name: string } | null } | null;
  binary: {
    parent: { referralCode: string; side: Side } | null;
    legs: Record<Side, number>;
    text: string | null;
    current: {
      period: string;
      leftCents: number;
      rightCents: number;
      carryInLeft: number;
      carryInRight: number;
      pairedCents: number;
      bonusCents: number;
      capped: boolean;
    } | null;
    tree: {
      id: string;
      referralCode: string;
      name: string;
      parentId: string | null;
      side: Side | null;
      depth: number;
    }[];
  } | null;
}

const MEASURES = [
  { key: 'commissionCents', label: msg('Commission'), money: true },
  { key: 'volumeCents', label: msg('Volume'), money: true },
  { key: 'lots', label: msg('Lots'), money: false },
  { key: 'profitCents', label: msg('Clients’ P&L'), money: true },
] as const;
type MeasureKey = (typeof MEASURES)[number]['key'];

export default function IbDashboardPage() {
  const tr = useT();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Data | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [measure, setMeasure] = useState<MeasureKey>('commissionCents');

  const current = useRef(days);
  current.current = days;
  const load = useCallback(async () => {
    const r = await fetch(`/api/affiliate/ib-dashboard?days=${days}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? tr('Request failed ({status})', { status: r.status }));
    if (days === current.current) setData(body);
  }, [days]);
  useEffect(() => {
    setData(undefined);
    load().catch((e) => {
      setError(tr((e as Error).message));
      setData(null);
    });
  }, [load]);
  const live = useLive('/api/affiliate/live', load);

  const cur = data?.currency ?? 'USD';
  const money = (c: number | null | undefined) =>
    c == null ? '—' : new Intl.NumberFormat('en', { style: 'currency', currency: cur }).format(c / 100);
  const whole = (c: number | null | undefined) =>
    c == null
      ? '—'
      : new Intl.NumberFormat('en', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(
          c / 100,
        );
  const num = (n: number | null | undefined) =>
    n == null ? '—' : n.toLocaleString('en', { maximumFractionDigits: 2 });

  return (
    <div className="space-y-6 p-6">
      <DashboardSwitch current="ib" />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{tr('IB dashboard')}</h1>
          <p className="text-sm text-muted-foreground">
            {data
              ? tr('{from} to {to} ({zone} days)', {
                  from: data.range.from,
                  to: data.range.to,
                  zone: zoneName(data.range.timeZone),
                })
              : tr('Your clients’ trading and your network.')}
            {data && <LiveMark state={live} />}
          </p>
        </div>
        <fieldset className="inline-flex gap-1">
          <legend className="sr-only">{tr('Days')}</legend>
          {[7, 30, 90].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={days === n}
              className={`rounded-md border px-3 py-1 text-sm ${days === n ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              onClick={() => setDays(n)}
            >
              {tr('{n} days', { n })}
            </button>
          ))}
        </fieldset>
      </div>

      {data === undefined && <Skeleton className="h-64 w-full" />}
      {data === null && <p className="text-sm text-destructive">{error}</p>}
      {data && (
        <>
          <section aria-label={tr('Totals')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi
              label={tr('Commission')}
              value={money(data.totals.commissionCents)}
              hint={tr('Everything you earned, less reversals')}
            />
            <Kpi
              label={tr('Clients’ volume')}
              value={whole(data.totals.volumeCents)}
              hint={tr('{trades} trades', { trades: num(data.totals.trades) })}
            />
            <Kpi
              label={tr('Lots')}
              value={num(data.totals.lots)}
              hint={tr('{activeClients} of {clients} traded', {
                activeClients: data.totals.activeClients,
                clients: clients(tr, data.totals.clients),
              })}
            />
            <Kpi
              label={tr('Clients’ P&L')}
              value={money(data.totals.profitCents)}
              hint={tr('Their closed trades’ profit less losses')}
            />
          </section>
          <section aria-label={tr('Earnings')} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi small label={tr('IB commissions')} value={money(data.totals.ibCents)} />
            <Kpi small label={tr('From your sub-IBs')} value={money(data.totals.overrideCents)} />
            {data.totals.splitCents != null && data.totals.splitCents !== 0 && (
              <Kpi
                small
                label={tr('Splits')}
                value={money(data.totals.splitCents)}
                hint={
                  data.totals.splitCents < 0 ? tr('Given to your master') : tr('From subs who split with you')
                }
              />
            )}
            {data.totals.binaryCents != null && data.totals.binaryCents !== 0 && (
              <Kpi small label={tr('Binary bonus')} value={money(data.totals.binaryCents)} />
            )}
          </section>

          <Chart
            data={data.series}
            zone={data.range.timeZone}
            measure={measure}
            onMeasure={setMeasure}
            money={money}
            num={num}
          />

          {data.split && (
            <p className="text-sm text-muted-foreground" data-testid="split-note">
              {tr.rich('You share <span>{percent}%</span> of your commission with your master{master}.', {
                span: (c) => <span className="font-medium text-foreground">{c}</span>,
                percent: data.split.percent,
                master: data.split.master
                  ? ` ${data.split.master.name} (${data.split.master.referralCode})`
                  : '',
              })}
            </p>
          )}

          {data.clients && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('Clients')}</CardTitle>
                <CardDescription>
                  {tr(
                    'Traders you brought who closed trades in these days, by their ID on the trading platform.',
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                {data.clients.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{tr('No closed trades in these days.')}</p>
                ) : (
                  <Table aria-label={tr('Clients')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{tr('Client')}</TableHead>
                        <TableHead className="text-right">{tr('Trades')}</TableHead>
                        <TableHead className="text-right">{tr('Lots')}</TableHead>
                        <TableHead className="text-right">{tr('Volume')}</TableHead>
                        <TableHead className="text-right">{tr('P&L')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.clients.map((c) => (
                        <TableRow key={c.id}>
                          <TableCell>
                            <div className="font-mono text-xs">{c.account}</div>
                            <div className="text-xs text-muted-foreground">
                              {[
                                c.country,
                                tr('last {lastTradeAt}', {
                                  lastTradeAt: new Date(c.lastTradeAt).toLocaleDateString(
                                    tr.datesOr('en-GB'),
                                    {
                                      day: 'numeric',
                                      month: 'short',
                                      year: 'numeric',
                                      timeZone: 'UTC',
                                    },
                                  ),
                                }),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">{num(c.trades)}</TableCell>
                          <TableCell className="text-right">{num(c.lots)}</TableCell>
                          <TableCell className="text-right">{whole(c.volumeCents)}</TableCell>
                          <TableCell className={`text-right ${c.profitCents < 0 ? 'text-destructive' : ''}`}>
                            {money(c.profitCents)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}

          {data.subs && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('Sub-IBs')}</CardTitle>
                <CardDescription>
                  {tr(
                    'Everyone below you, at any depth: their clients’ trading in these days and what you earned on them.',
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {data.subs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {tr('No sub-IBs yet. Share your sub link from Sub-affiliates.')}
                  </p>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <Table aria-label={tr('Sub-IBs')}>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{tr('Sub-IB')}</TableHead>
                            <TableHead className="text-right">{tr('Clients')}</TableHead>
                            <TableHead className="text-right">{tr('Lots')}</TableHead>
                            <TableHead className="text-right">{tr('Volume')}</TableHead>
                            <TableHead className="text-right">{tr('You earned')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.subs.map((s) => (
                            <TableRow key={s.id}>
                              <TableCell>
                                <div>
                                  {s.name}{' '}
                                  <span className="font-mono text-xs text-muted-foreground">
                                    {s.referralCode}
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                                  {tr('level {depth}', { depth: s.depth })}
                                  {s.splitPercent && (
                                    <Badge variant="outline">
                                      {tr('splits {splitPercent}% with you', {
                                        splitPercent: s.splitPercent,
                                      })}
                                    </Badge>
                                  )}
                                  {s.status !== 'ACTIVE' && (
                                    <Badge variant="secondary">{s.status.toLowerCase()}</Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-right">{s.clients}</TableCell>
                              <TableCell className="text-right">{num(s.lots)}</TableCell>
                              <TableCell className="text-right">{whole(s.volumeCents)}</TableCell>
                              <TableCell className="text-right font-medium">{money(s.earnedCents)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                    <NetworkMap subs={data.subs} num={num} />
                  </>
                )}
              </CardContent>
            </Card>
          )}

          {data.binary && (data.binary.text || data.binary.legs.LEFT + data.binary.legs.RIGHT > 0) && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{tr('Binary legs')}</CardTitle>
                <CardDescription>
                  {tr(data.binary.text) || tr('Your plan pays no binary bonus.')}
                  {data.binary.parent &&
                    tr(' You are on the {side} of {referralCode}.', {
                      side: data.binary.parent.side.toLowerCase(),
                      referralCode: data.binary.parent.referralCode,
                    })}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="binary-legs">
                  <Kpi
                    small
                    label={tr('Left leg')}
                    value={partners(tr, data.binary.legs.LEFT)}
                    hint={
                      data.binary.current
                        ? tr('{amount} in {period}', {
                            amount: money(data.binary.current.leftCents),
                            period: data.binary.current.period,
                          })
                        : undefined
                    }
                  />
                  <Kpi
                    small
                    label={tr('Right leg')}
                    value={partners(tr, data.binary.legs.RIGHT)}
                    hint={
                      data.binary.current
                        ? tr('{amount} in {period}', {
                            amount: money(data.binary.current.rightCents),
                            period: data.binary.current.period,
                          })
                        : undefined
                    }
                  />
                  {data.binary.current && (
                    <>
                      <Kpi
                        small
                        label={tr('Paired so far')}
                        value={money(data.binary.current.pairedCents)}
                        hint={tr('carried in {carryInLeft} / {carryInRight}', {
                          carryInLeft: money(data.binary.current.carryInLeft),
                          carryInRight: money(data.binary.current.carryInRight),
                        })}
                      />
                      <Kpi
                        small
                        label={tr('Bonus so far')}
                        value={money(data.binary.current.bonusCents)}
                        hint={data.binary.current.capped ? tr('capped') : tr('paid once the period ends')}
                      />
                    </>
                  )}
                </div>
                {data.binary.tree.length > 0 && <BinaryMap rootId="me" tree={rootAt(data.binary.tree)} />}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

const clients = (tr: PageTranslate, n: number) => tr('{n, plural, one {# client} other {# clients}}', { n });
const partners = (tr: PageTranslate, n: number) =>
  tr('{n, plural, one {# partner} other {# partners}}', { n });

/** The binary map starts at the partner: their own children hang from "me". */
function rootAt(tree: NonNullable<Data['binary']>['tree']) {
  const ids = new Set(tree.map((n) => n.id));
  return tree.map((n) => (n.depth === 1 || !ids.has(n.parentId ?? '') ? { ...n, parentId: 'me' } : n));
}

function Kpi({
  label,
  value,
  hint,
  small,
}: {
  label: string;
  value: string;
  hint?: string;
  small?: boolean;
}) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={small ? 'text-lg font-semibold' : 'text-2xl font-bold'}>{value}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  );
}

function Chart({
  data,
  zone,
  measure,
  onMeasure,
  money,
  num,
}: {
  data: Day[];
  zone: string;
  measure: MeasureKey;
  onMeasure: (m: MeasureKey) => void;
  money: (c: number | null) => string;
  num: (n: number | null) => string;
}) {
  const tr = useT();
  // Measures staff hide from partners come back empty: not offered
  const shown = MEASURES.filter((m) => data.some((d) => d[m.key] != null));
  const m = shown.find((x) => x.key === measure) ?? shown[0];
  if (!m) return null;
  const rows = data.map((d) => ({ day: d.day, value: m.money ? (d[m.key] ?? 0) / 100 : (d[m.key] ?? 0) }));
  const total = data.reduce((s, d) => s + (d[m.key] ?? 0), 0);
  const fmt = (v: number) => (m.money ? money(Math.round(v * 100)) : num(v));
  const config = { value: { label: m.label, color: 'var(--chart-1)' } } satisfies ChartConfig;
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">{tr('{label} by day', { label: tr(m.label) })}</CardTitle>
          <CardDescription>
            {tr('Total {money} · {zone} days', {
              money: m.money ? money(total) : num(total),
              zone: zoneName(zone),
            })}
          </CardDescription>
        </div>
        <fieldset className="flex flex-wrap gap-1">
          <legend className="sr-only">{tr('Measure')}</legend>
          {shown.map((x) => (
            <button
              key={x.key}
              type="button"
              aria-pressed={x.key === m.key}
              className={`rounded-md border px-2 py-1 text-xs ${x.key === m.key ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              onClick={() => onMeasure(x.key)}
            >
              {tr(x.label)}
            </button>
          ))}
        </fieldset>
      </CardHeader>
      <CardContent>
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <BarChart data={rows} margin={{ left: 4, right: 4, top: 8 }} barCategoryGap={2}>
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
              tickFormatter={(v: number) => new Intl.NumberFormat('en-US', { notation: 'compact' }).format(v)}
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
                      {tr(m.label)}: {fmt(Number(v))}
                    </span>
                  )}
                />
              }
            />
            <Bar dataKey="value" fill="var(--color-value)" radius={[4, 4, 0, 0]} maxBarSize={28}>
              {rows.map((r) => (
                <Cell key={r.day} fillOpacity={r.value < 0 ? 0.55 : 1} />
              ))}
            </Bar>
          </BarChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

/** Sub-IBs as a tree under the partner: each one's own subs indented below them. */
function NetworkMap({ subs, num }: { subs: NonNullable<Data['subs']>; num: (n: number | null) => string }) {
  const tr = useT();
  const ids = new Set(subs.map((s) => s.id));
  const childrenOf = (pid: string | null) =>
    subs.filter((s) => (pid === null ? s.depth === 1 || !ids.has(s.masterId ?? '') : s.masterId === pid));
  const render = (pid: string | null): React.ReactNode => {
    const kids = childrenOf(pid);
    if (!kids.length) return null;
    return (
      <ul className={pid === null ? 'space-y-1' : 'ml-4 space-y-1 border-l pl-3'}>
        {kids.map((s) => (
          <li key={s.id}>
            <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-mono text-xs">{s.referralCode}</span>
              <span>{s.name}</span>
              <span className="text-xs text-muted-foreground">
                {tr('{clients} · {lots} lots', { clients: clients(tr, s.clients), lots: num(s.lots) })}
              </span>
            </div>
            {render(s.id)}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <div data-testid="network-map">
      <div className="mb-1 text-xs font-medium text-muted-foreground">{tr('Network map')}</div>
      <div className="rounded-md border p-3">
        <div className="text-sm font-medium">{tr('You')}</div>
        <div className="ml-1 mt-1">{render(null)}</div>
      </div>
    </div>
  );
}
