'use client';

/**
 * The admin dashboard (SPEC ADM-9), from the platform data: programme KPIs for a period against
 * the period before, a daily chart, countries, the top partners, and what is waiting for staff.
 */
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CountryMapCard, type CountryRow } from '@/components/admin/country-map';
import { SetupGuideCard } from '@/components/admin/setup-guide-card';
import {
  type DayPoint,
  KpiCards,
  type Kpis,
  money,
  type PeriodInfo,
  PeriodPicker,
  SeriesChart,
} from '@/components/kpi';
import { DataAsOf } from '@/components/reports/data-as-of';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { useLive } from '@/hooks/useLive';

interface Dashboard {
  freshness?: { asOf: string | null };
  period: PeriodInfo & { previousFrom: string; previousTo: string };
  kpis: Kpis;
  previous: Kpis;
  newPartners: number;
  activePartners: number;
  series: DayPoint[];
  countries: CountryRow[];
  topPartners: {
    id: string;
    name: string;
    code: string;
    netRevenueCents: number;
    signups: number;
    commissionCents: number;
  }[];
  queues: {
    pendingApprovals: number;
    paymentsInApproval: number;
    paymentsInApprovalCents: number;
    eventsFailed: number;
    eventsWaiting: number;
    eventsUnattributed: number;
    postbacksFailed24h: number;
    fraudReviews: number | null;
    documentsToReview: number | null;
    tasksDue?: number;
  };
}

/** A calendar day (sent as 00:00 UTC of it), or the day before it. */
const day = (iso: string, add = 0) =>
  new Date(Date.parse(iso) + add * 86_400_000).toLocaleDateString(undefined, { timeZone: 'UTC' });

export default function AdminDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <AdminDashboard />
    </Suspense>
  );
}

function AdminDashboard() {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const period = sp.get('period') ?? '30d';
  const [d, setD] = useState<Dashboard | null>(null);

  const current = useRef(period);
  current.current = period;
  const load = useCallback(async () => {
    const r = await fetch(`/api/admin/dashboard?period=${encodeURIComponent(period)}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? 'Could not load the dashboard');
    // The period may have been changed while this was on its way
    if (period === current.current) setD(body);
  }, [period]);
  useEffect(() => {
    setD(null);
    load().catch((e) => toast.error((e as Error).message));
  }, [load]);
  // New numbers replace the old ones in place; the page is not cleared
  const live = useLive('/api/admin/live', load);

  const can = (p: string) => !!user?.permissions?.includes(p);
  const queues = d
    ? [
        {
          label: 'Your tasks due today or overdue',
          n: d.queues.tasksDue ?? 0,
          href: '/admin/tasks?due=today',
          show: can('affiliates.view'),
        },
        {
          label: 'Sales held for review',
          n: d.queues.fraudReviews ?? 0,
          href: '/admin/fraud',
          show: can('fraud.review'),
        },
        {
          label: 'Documents to review',
          n: d.queues.documentsToReview ?? 0,
          href: '/admin/compliance',
          show: can('compliance.review'),
        },
        {
          label: 'Partners to approve',
          n: d.queues.pendingApprovals,
          href: '/admin/partners?tab=queue',
          show: can('affiliates.view'),
        },
        {
          label: `Payments in review${d.queues.paymentsInApproval ? ` (${money(d.queues.paymentsInApprovalCents)})` : ''}`,
          n: d.queues.paymentsInApproval,
          href: '/admin/payouts',
          show: can('payouts.view'),
        },
        {
          label: 'Events that failed',
          n: d.queues.eventsFailed,
          href: '/admin/integrations',
          show: can('integrations.view'),
        },
        {
          label: 'Events waiting to be processed',
          n: d.queues.eventsWaiting,
          href: '/admin/integrations',
          show: can('integrations.view'),
        },
        {
          label: 'Purchases with no partner',
          n: d.queues.eventsUnattributed,
          href: '/admin/traders?attributed=none',
          show: can('referrals.view'),
        },
        {
          label: 'Postbacks failed (24 h)',
          n: d.queues.postbacksFailed24h,
          href: '/admin/postbacks',
          show: can('integrations.view'),
        },
      ].filter((q) => q.show)
    : [];
  // Measures hidden from this role (SPEC REP-5) are missing from the KPIs
  const shows = (k: string) => !d || (d.kpis as unknown as Record<string, unknown>)[k] != null;

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Dashboard</h1>
          <p className="text-sm text-muted-foreground">
            {d
              ? `${d.period.label}, compared with ${day(d.period.previousFrom)} – ${day(d.period.previousTo, -1)}`
              : 'Loading…'}
          </p>
          {d && <DataAsOf asOf={d.freshness?.asOf} live={live} />}
        </div>
        <PeriodPicker
          value={period}
          onChange={(k) =>
            router.replace(`${pathname}${k === '30d' ? '' : `?period=${k}`}`, { scroll: false })
          }
        />
      </div>

      {can('settings.view') && <SetupGuideCard />}

      {!d ? (
        <div className="space-y-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <KpiCards
            kpis={d.kpis}
            previous={d.previous}
            keys={[
              'netRevenueCents',
              'commissionCents',
              'signups',
              'firstPurchases',
              'purchases',
              'clicks',
              'conversionRate',
              'epcCents',
            ]}
          />

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <SeriesChart series={d.series} timeZone={d.period.timeZone} />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Waiting for staff</CardTitle>
                <CardDescription>
                  {d.activePartners} active partners · {d.newPartners} approved in the period
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y text-sm">
                  {queues.map((q) => (
                    <li key={q.label}>
                      <Link
                        href={q.href}
                        className="flex items-center justify-between gap-2 py-2 hover:underline"
                      >
                        <span>{q.label}</span>
                        <span className="flex items-center gap-1">
                          <Badge variant={q.n ? 'default' : 'secondary'} className="tabular-nums">
                            {q.n}
                          </Badge>
                          <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>

          <CountryMapCard rows={d.countries} shows={shows} />

          <div>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Top partners</CardTitle>
                <CardDescription>By net revenue in the period.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                {d.topPartners.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No partner activity in the period.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Partner</TableHead>
                        {shows('signups') && (
                          <TableHead className="text-right max-sm:hidden">Sign-ups</TableHead>
                        )}
                        {shows('netRevenueCents') && <TableHead className="text-right">Net sales</TableHead>}
                        {shows('commissionCents') && <TableHead className="text-right">Commission</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {d.topPartners.map((p) => (
                        <TableRow key={p.id}>
                          <TableCell>
                            <Link href={`/admin/partners/${p.id}`} className="hover:underline">
                              {p.name}
                            </Link>
                            <span className="ml-1 font-mono text-xs text-muted-foreground">{p.code}</span>
                          </TableCell>
                          {shows('signups') && (
                            <TableCell className="text-right tabular-nums max-sm:hidden">
                              {p.signups}
                            </TableCell>
                          )}
                          {shows('netRevenueCents') && (
                            <TableCell className="text-right tabular-nums">
                              {money(p.netRevenueCents)}
                            </TableCell>
                          )}
                          {shows('commissionCents') && (
                            <TableCell className="text-right tabular-nums">
                              {money(p.commissionCents)}
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
          <p className="text-xs text-muted-foreground">
            From the platform’s events, in the base currency. Traders and sales with no partner are left out.
          </p>
        </>
      )}
    </div>
  );
}
